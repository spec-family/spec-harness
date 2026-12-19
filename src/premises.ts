/**
 * `spec-harness premises`: is every live brief still about something true?
 *
 * A brief written against a defect states the defect as a premise - an
 * assertion under a section such as "The Defect, Measured" that holds while
 * the defect does. When the premise stops holding before the round has run,
 * the brief is stale: someone fixed the defect another way, or the code it
 * describes is gone. A repository that keeps its premises executable can say
 * so on every build, and ask for the brief to be archived or rewritten before
 * an agent is sent to fix what is already fixed.
 *
 * Goals are the audit's (`audit`), not this: a goal fails until its round is
 * done, and a build that failed for that would fail for every brief in flight.
 * For the same reason the premise of the brief a round is working on - the
 * one the flag, SPEC_BRIEF or the branch names - is reported as the audit
 * reports it, retired as the round intends, and fails nothing: on the round's
 * branch, a premise that no longer holds is the work being done.
 *
 * A premise spec-guard cannot read is checked by nothing, and is a warning,
 * as it is in the audit: `--strict` fails the run on it. So is one it did
 * not run, and an `@assert` comment in a premise section it recorded
 * nothing for.
 */

import type { Spec } from './answers.js';
import { isPremise, notRunFinding, premiseFinding, unreadablePremiseFinding, unrecordedAssertions, unrecordedFinding } from './audit.js';
import { findActive } from './briefs.js';
import { CONFIG_FILE } from './config.js';
import { formatFindings } from './formats.js';
import { createReader } from './reader.js';
import { briefText } from './round.js';
import type { Finding } from './types.js';
import { EXIT_ERROR, EXIT_FAILED, EXIT_OK, describeActive, json, openWorkspace, UsageError, version, type CliIO, type Options } from './workspace.js';

export async function premisesCommand(options: Options, io: CliIO): Promise<number> {
  const workspace = await openWorkspace(options, io);
  const reader = createReader();
  const briefs = await workspace.siblings.briefs();
  const live = briefs.filter((brief) => brief.phase === 'live');
  const active = findActive(briefs, { flag: options.brief, environment: io.env['SPEC_BRIEF'], branch: { templates: workspace.config.branches, name: workspace.branch } });
  // A name given to this run that names no brief is not read as no round:
  // the run would hold the round's own premise against it, and answer for a
  // round other than the one its caller named (ADR-0004). The branch is not
  // given to the run. CI runs this on every branch, and one whose name only
  // reads as a brief's, `fix/brief-list-order`, is no round's: it is read
  // as no round, which holds every premise to account, as it was. So is an
  // archived brief, whose round is closed and retires nothing: what the
  // round's own branch reads once it has archived its brief. And so is a
  // branch that names more than one brief: neither round's premise is
  // retired by a run that cannot say which round it is. A name given to the
  // run that names two briefs, a number two of them share, is refused as one
  // that names none is.
  if ((active.kind === 'unknown' || active.kind === 'ambiguous') && active.source !== 'branch') throw new UsageError(describeActive(active).problem!);
  const round = active.kind === 'found' ? active.brief.file : null;
  if (live.length === 0) {
    if (options.format === 'json') io.stdout.write(json('premises', { ok: true, checked: 0, findings: [] }));
    else if (options.format === 'pretty') io.stdout.write('no live brief\n');
    else io.stdout.write(formatFindings(options.format, [], { file: CONFIG_FILE, version: version(), summary: 'no live brief' }));
    return EXIT_OK;
  }
  const answer = await workspace.siblings.ask('guard run', [...live.map((brief) => brief.file), '--ignore-status', '--json']);
  if ('absent' in answer) {
    io.stderr.write(`spec-harness: premises cannot be checked: ${answer.absent}\n`);
    return EXIT_ERROR;
  }
  if (answer.code === 2) {
    io.stderr.write('spec-harness: spec-guard could not run the briefs\' assertions\n');
    return EXIT_ERROR;
  }
  // A directive spec-guard cannot read or did not run is no result, and the
  // gate finds it where the run's version lists it; one in a premise section
  // is a premise nothing checks.
  const run = answer.read();
  const { results, errors, notRun } = run;
  // A directive is a brief's when spec-guard places it in the brief's file;
  // one it places nowhere is no brief's.
  const inBrief = <T extends { readonly spec?: Spec | undefined }>(item: T, file: string): item is T & { readonly spec: Spec } =>
    item.spec?.file.replace(/\\/g, '/') === file;
  const findings: Finding[] = [];
  let premises = 0;
  for (const brief of live) {
    const own = results.filter((result) => inBrief(result, brief.file));
    const unread = errors.filter((error) => inBrief(error, brief.file));
    const skipped = notRun.filter((entry) => inBrief(entry, brief.file));
    // Every live brief is read, whatever the run says of it: an @assert
    // comment it recorded nothing for can be the brief's only one.
    const text = await briefText(workspace, brief);
    const premise = (line: number): boolean => isPremise(reader.sectionsAt(text, line), workspace.config.assertions.premises);
    for (const result of own) {
      const { line } = result.spec;
      if (!premise(line)) continue;
      premises += 1;
      if (result.ok) continue;
      findings.push(premiseFinding(brief, { description: result.description, message: result.message, line }, brief.file === round));
    }
    for (const error of unread) {
      const { line } = error.spec;
      if (premise(line)) findings.push(unreadablePremiseFinding(brief, { message: error.message, line, raw: error.raw }));
    }
    for (const entry of skipped) {
      const { line } = entry.spec;
      if (premise(line)) findings.push(notRunFinding(brief.file, { line, subject: entry.subject, reason: entry.reason }));
    }
    const unrecorded = unrecordedAssertions(text, reader.assertOpenings(text), brief.file, run, premise);
    if (unrecorded !== undefined) findings.push(unrecordedFinding(brief.file, unrecorded));
  }
  const counted = (rule: string): number => findings.filter((finding) => finding.rule === rule).length;
  const stale = counted('stale-premise');
  const retired = counted('premise-retired');
  const unreadable = counted('assertion-unreadable');
  const unrun = counted('assertion-not-run');
  const unrecorded = counted('assertion-unrecorded');
  // Only the round on the active brief retires a premise, so with one retired
  // there is an active brief, and dropping the second test is equivalent.
  const intended = retired === 0 || active.kind !== 'found' ? '' : `, and ${retired} retired by the round on brief ${active.brief.id}, as it intends`;
  const unchecked = unreadable === 0 ? '' : `; ${unreadable} premise(s) spec-guard cannot read, so not checked`;
  const skippedSaid = unrun === 0 ? '' : `; ${unrun} premise(s) spec-guard did not run`;
  const unrecordedSaid = unrecorded === 0 ? '' : `; ${unrecorded} brief(s) with an @assert comment in a premise section spec-guard recorded nothing for`;
  const summary = `${premises} premise(s) in ${live.length} live brief(s), ${stale} no longer hold${intended}${unchecked}${skippedSaid}${unrecordedSaid}`;
  // As the audit does: a warning fails the run under --strict.
  const failed = stale > 0 || (options.strict && unreadable + unrun + unrecorded > 0);
  if (options.format === 'json') {
    io.stdout.write(json('premises', { ok: !failed, briefs: live.length, premises, unreadable, notRun: unrun, unrecorded, findings }));
  } else if (options.format === 'pretty') {
    for (const finding of findings) io.stdout.write(`${finding.severity.padEnd(8)} ${finding.file}:${finding.line}  ${finding.message}\n         ${finding.hint}\n`);
    io.stdout.write(`${summary}\n`);
  } else {
    io.stdout.write(formatFindings(options.format, findings, { file: CONFIG_FILE, version: version(), summary }));
  }
  return failed ? EXIT_FAILED : EXIT_OK;
}
