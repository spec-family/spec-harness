/**
 * Did the round stay inside the lines?
 *
 * One report, from three sources and one question of its own:
 *
 * - spec-brief's archive, asked with `--dry-run`: open boxes, protected files
 *   changed, files outside the scope, a tree that was not committed. The
 *   archive is spec-brief's decision, so its reasons are carried as they are
 *   - one defect, one finding - and the harness does not measure the scope a
 *   second time.
 * - spec-guard, over the brief's own assertions: the goals must hold now. A
 *   premise - an assertion in a section that states what was true before the
 *   round, such as "The Defect, Measured" - is expected to stop holding, and
 *   one that still holds says the defect may still be there.
 * - The rulings: each one whose signature does not verify is reported, since
 *   an unverified ruling allows nothing.
 * - And the one question nobody else asks: which dependencies the round
 *   added, and which packages it allowed to run install scripts. Either is
 *   code no reviewer read.
 *
 * A part that could not be measured is a finding, never a silence, and what
 * was measured is reported beside what was found: an audit that finds nothing
 * because it checked nothing must not read as one that checked and found
 * nothing (spec-core ADR-0005).
 */

import type { Foreign } from './answers.js';
import { CONFIG_FILE, type HarnessConfig } from './config.js';
import { EARLIER_PLUGIN, PLUGIN } from './configure.js';
import { decide, rooted, rulingFor, unreadScope, type Decision, type VerifiedRuling } from './guard.js';
import type { DependencyChange, InstallScriptChange } from './manifests.js';
import { sameSection } from './reader.js';
import type { BriefRow, Finding, Severity } from './types.js';

export interface AssertionOutcome {
  readonly ok: boolean;
  readonly description: string;
  readonly message: string;
  readonly line: number;
  /** The brief section the directive sits in, or `null`. */
  readonly section: string | null;
  /** Every section it sits in, outermost first; `[section]` when not given. */
  readonly enclosing?: readonly string[] | undefined;
}

/** An assertion spec-guard could not read, as it reports it: nothing it states was run. */
export interface UnreadableAssertion {
  readonly message: string;
  readonly line: number;
  /** The directive as written. */
  readonly raw: string;
}

/** An assertion spec-guard recorded and did not run: nothing it states was checked. */
export interface NotRunAssertion {
  readonly line: number;
  /** The directive's kind as `@<kind>`; `@assert` where the run names none. */
  readonly subject: string;
  /** Why it was not run, in spec-guard's words, or what it gave in their place. */
  readonly reason: string;
}

/**
 * The `@assert` comments of a brief a spec-guard run recorded nothing for:
 * how many, where the first is, and whether that run records a comment never
 * closed, which says what can have hidden them.
 */
export interface UnrecordedAssertions {
  readonly count: number;
  readonly line: number;
  readonly recordsNeverClosed: boolean;
}

/** A reason spec-brief's archive gives; a `protected-file` refusal names its `path`. */
export interface ArchiveReason extends Finding {
  readonly path?: string | undefined;
}

/**
 * A key of the harness's configuration that the work tree's file sets to
 * one value and the configuration the round is measured by to another: in
 * words, each value as a person reads it, and where the second was read.
 */
export interface ConfigChange {
  readonly key: 'rulings.allowedSigners' | 'rulings.section' | Exclude<keyof HarnessConfig, 'rulings'>;
  readonly workTree: string;
  readonly measured: string;
  readonly at: string;
}

/**
 * That the round has spec-brief read its briefs by another configuration
 * than the one the round is measured by (measure.ts, briefConfigChange).
 */
export interface BriefConfigChange {
  /** The work tree's file, or the base's where the work tree has none. */
  readonly file: string;
  /** What the round has where the base has a file, `astray` where the base's is a link to nothing the commit holds. */
  readonly how: 'changed' | 'added' | 'removed' | 'astray';
  /** Where the base's was read. */
  readonly at: string;
  /** Which side has another than the round began with. */
  readonly by: 'round' | 'base' | 'both';
  /** The blob of the file as it stands, which a ruling is bound to; `null` where HEAD says otherwise or there is no file. */
  readonly now: string | null;
}

/**
 * The brief that decides what the round may change: the one the base has for
 * the words that name the round's own, or the round's own where the base has
 * none, or could not say (measure.ts, contractOf).
 */
export interface Contract {
  readonly brief: BriefRow;
  /**
   * What the base has: the `same` brief as the round, under its id and its
   * file; `none`; `another`; the same one, `closed` there where the round
   * works on it; or what could not be read, and why.
   */
  readonly held: 'same' | 'none' | 'another' | 'closed' | { readonly unread: string };
  /** Where the base's briefs were read. */
  readonly at: string;
  /** Every path the round changed, each end of a rename among them, in order, less the briefs it holds. */
  readonly changed: readonly string[];
  /** The files that are briefs on the base. */
  readonly listed: readonly string[];
}

/** A path a verified ruling is bound to: the blob the person ruled on, and the one HEAD holds there, `null` where it holds no file. */
export interface BoundContent {
  readonly id: string;
  readonly path: string;
  readonly ruled: string;
  readonly now: string | null;
}

export interface AuditInput {
  readonly brief: BriefRow;
  /** Why the round's changes could not be measured, when they could not. */
  readonly unmeasured: string | null;
  /** What the work tree's configuration says other than the one the round is measured by; none when not given. */
  readonly configChanges?: readonly ConfigChange[] | undefined;
  /** What spec-brief's configuration says in the round other than on the base; none when not given. */
  readonly briefConfig?: BriefConfigChange | null | undefined;
  /** The brief that decides what the round changed, where its changes were measured; none when not given. */
  readonly contract?: Contract | null | undefined;
  /**
   * Given where the run requires the round measured, as it does unless
   * `--allow-unmeasured` is given (ADR-0006, amended 2026-12-05): a run
   * that could not measure the round fails, and so does a change of the
   * configuration it is measured by. `unanchored` names where the base and
   * the allowed signers were read from where that is a place the round can
   * change, and is `null` where it is a ref the round cannot move.
   */
  readonly requireMeasured?: { readonly unanchored: string | null } | undefined;
  readonly dependencies: {
    readonly changes: readonly DependencyChange[];
    /** The entries of an install-script policy the round added, removed or turned; none when not given. */
    readonly installScripts?: readonly InstallScriptChange[] | undefined;
    readonly unread: readonly string[];
    /** Names in `dependencies.manifests` that could not be read, with spec-core's reason; none when not given. */
    readonly unreadNames?: readonly { readonly name: string; readonly reason: string }[] | undefined;
    /** Names in `dependencies.manifests` a leading `/` roots, and whether every alternative of each is rooted; none when not given. */
    readonly rootedNames?: readonly { readonly name: string; readonly whole: boolean }[] | undefined;
  };
  readonly archive: { readonly blocking: readonly ArchiveReason[]; readonly warnings: readonly ArchiveReason[] } | { readonly unavailable: string };
  readonly assertions: readonly AssertionOutcome[] | { readonly unavailable: string };
  /** The assertions in the brief spec-guard could not read; none when not given. */
  readonly unreadableAssertions?: readonly UnreadableAssertion[] | undefined;
  /** The assertions in the brief spec-guard recorded and did not run; none when not given. */
  readonly notRunAssertions?: readonly NotRunAssertion[] | undefined;
  /** The `@assert` comments in the brief spec-guard recorded nothing for; none when not given. */
  readonly unrecordedAssertions?: UnrecordedAssertions | undefined;
  /** Section names whose assertions are premises. Compared without case, emphasis, a leading number or a trailing colon. */
  readonly premiseSections: readonly string[];
  readonly unverifiedRulings: readonly { readonly id: string; readonly reason: string }[];
  /** The rulings whose signatures verify, which a protected file the archive refuses may be covered by. */
  readonly verifiedRulings: readonly VerifiedRuling[];
  /** Each path a verified ruling is bound to, with the blob ruled on and the one HEAD holds; none when not given. */
  readonly boundContent?: readonly BoundContent[] | undefined;
  /** Whether spec-brief's configuration loads this package's plugin, through which its archive learns of them. */
  readonly pluginLoaded: boolean;
  /**
   * Whether, loading none by its name now, that configuration names the
   * plugin by the name of this package's releases up to 0.21.0, which
   * spec-brief loads from the earlier package; `false` when not given.
   */
  readonly pluginNamedEarlier?: boolean | undefined;
  /**
   * Whether the merge base was read in a history cut short, where git can
   * find an older one than the whole history has, and the round reads as
   * more than it changed; `false` when not given.
   */
  readonly shallow?: boolean | undefined;
}

/**
 * What the audit measured, beside what it found. A script tells "nothing
 * found" from "nothing checked" here: `assertions: "unavailable"` with no
 * goal failed is an audit that ran no goal.
 */
export interface Measured {
  /** Whether the round's changes were measured from a base; the dependencies are read from them. */
  readonly changes: 'measured' | 'unmeasured';
  /** Whether spec-brief's archive answered. */
  readonly archive: 'asked' | 'unavailable';
  /** Whether spec-guard ran the brief's assertions. */
  readonly assertions: 'run' | 'unavailable';
  readonly goals: { readonly held: number; readonly failed: number };
  readonly premises: { readonly retired: number; readonly holding: number };
  /** Assertions spec-guard could not read, so ran none of. */
  readonly unreadableAssertions: number;
  /** Assertions spec-guard recorded and did not run. */
  readonly notRunAssertions: number;
  /** `@assert` comments spec-guard recorded nothing for, so ran none of. */
  readonly unrecordedAssertions: number;
  /**
   * The rulings that allow something, by whether their signatures verify;
   * of the verified, those bound to content, and those whose content HEAD
   * holds otherwise.
   */
  readonly rulings: { readonly verified: number; readonly unverified: number; readonly bound: number; readonly changed: number };
  /** Dependencies the round added, removed or moved, and manifests it changed that could not be read. */
  readonly dependencies: { readonly changed: number; readonly unread: number };
  /** Entries of an install-script policy the round added, removed or turned, in the manifests read for dependencies. */
  readonly installScripts: { readonly changed: number };
}

export interface AuditReport {
  readonly findings: readonly Finding[];
  readonly counts: Readonly<Record<Severity, number>>;
  readonly measured: Measured;
}

/**
 * Each rule the audit and `premises` report, as a reader of SARIF sees it
 * described. A reason spec-brief's archive gives is `archive/<its rule>`.
 */
export const RULES: Readonly<Record<string, string>> = {
  unmeasured: "The round's changes could not be measured from a base.",
  'harness-config-changed': "The work tree's .spec-harness.json changes what the round is measured by: the base, the allowed signers, the rulings section, or another key the audit reads.",
  'brief-config-changed': "spec-brief reads the round's briefs by another configuration than the base's, and which brief is the round's and what its archive refuses turn on it.",
  'brief-replaced': "The round's brief is not the one the base has for its name, or which one the base has could not be read.",
  'brief-not-on-base': "The base has no brief of the round's name, so the round is measured by the brief it brings.",
  'brief-names-no-file': 'The brief that measures the round names no affected and no protected file, so it holds the round to nothing.',
  'harness-config-unanchored': 'The base and the allowed signers were read from a place the round can change, where the run requires a ref it cannot move.',
  'history-shallow': 'The merge base was read in a shallow history, where git can find an older one than the whole history has.',
  'archive-unchecked': "spec-brief's archive could not be asked what it would refuse.",
  'assertions-unchecked': "The brief's assertions could not be run.",
  'assertion-unreadable': 'An assertion in the brief spec-guard cannot read, so nothing it states was run.',
  'assertion-not-run': 'An assertion in the brief spec-guard did not run, inside code, raw HTML or front matter, or in a comment never closed, so nothing it states was checked.',
  'assertion-unrecorded': 'An @assert comment in the brief that spec-guard recorded nothing for, so nothing it states was run.',
  'goal-failed': 'A goal the brief asserts does not hold.',
  'premise-holds': 'A premise still holds after the round meant to change it.',
  'premise-retired': 'A premise no longer holds, as the round on the brief intends.',
  'stale-premise': "A live brief's premise no longer holds: what it was written against has changed.",
  'ruling-unverified': 'A ruling that no signed commit of an allowed signer holds and names, which allows nothing.',
  'ruling-unreadable': 'A row of the rulings table that cannot be read.',
  'ruling-content-changed': 'A file a signed ruling is bound to that HEAD holds otherwise than the person ruled on.',
  'protection-rooted': "A protection rooted at the filesystem's root, which protects no path of the repository.",
  'ruling-path-rooted': "A signed ruling's path rooted at the filesystem's root, which allows nothing.",
  'manifest-name-unread': 'A name in dependencies.manifests that cannot be read, which names no manifest.',
  'manifest-name-rooted': "A name in dependencies.manifests rooted at the filesystem's root, where no file of the repository is.",
  'manifest-unread': 'A manifest the round changed that cannot be read for dependencies.',
  'new-dependency': 'A dependency the round added: code no reviewer read.',
  'dependency-removed': 'A dependency the round removed.',
  'dependency-changed': 'A dependency the round moved to another version.',
  'install-script-allowed': 'A package the round allowed to run install scripts: code no reviewer read, run on every install.',
  'install-script-denied': 'A package the round denied its install scripts.',
  'install-script-entry-removed': "An entry the round removed from a manifest's install-script policy.",
};

/**
 * The rules that say a part of the round was not measured, which
 * `--require-measured` fails: the round's changes, and the scope
 * spec-brief's archive could not check.
 */
const MEASURING: readonly string[] = ['unmeasured', 'archive/scope-unmeasured'];

/** The severity of what fails a run. */
const FAILS: Severity = 'error';

function finding(rule: string, severity: Severity, message: string, hint: string, file?: string, line?: number, subject?: string): Finding {
  return {
    rule,
    severity,
    message,
    hint,
    ...(file === undefined ? {} : { file }),
    ...(line === undefined ? {} : { line }),
    ...(subject === undefined ? {} : { subject }),
  };
}

/**
 * Whether an assertion's section is a premise section. Compared as the
 * rulings section is, and as spec-brief compares section names: a heading
 * written `## 3. **The Defect, Measured:**` is still the premise section, and
 * an assertion under it read as a goal would fail the round for retiring it.
 */
export function isPremise(sections: string | null | readonly string[], premises: readonly string[]): boolean {
  const list = sections === null ? [] : typeof sections === 'string' ? [sections] : sections;
  // A premise section's subsections are still premises: `### Before` under
  // `## The Defect, Measured` states what was true before the round.
  return list.some((section) => premises.some((premise) => sameSection(section, premise)));
}

/**
 * A live brief's premise that no longer holds, as `premises` reports it. On
 * the brief a round is working on - the one the flag, SPEC_BRIEF or the
 * branch names - that is what the round set out to do, and it is reported as
 * the audit reports it; on any other, what the brief was written against has
 * changed under it.
 */
export function premiseFinding(
  brief: Pick<BriefRow, 'id' | 'file'>,
  outcome: { readonly description: string; readonly message: string; readonly line: number },
  active: boolean,
): Finding {
  if (active) {
    return finding(
      'premise-retired',
      'note',
      `brief ${brief.id}'s premise no longer holds, as the round on it intends: ${outcome.description}`,
      'nothing to do: this is the round that changes it, and audit measures it',
      brief.file,
      outcome.line,
      outcome.description,
    );
  }
  return finding(
    'stale-premise',
    'error',
    `brief ${brief.id}'s premise no longer holds: ${outcome.description}: ${outcome.message}`,
    'what the brief was written against has changed; archive the brief if its work is done, or rewrite its premise before a round is run on it',
    brief.file,
    outcome.line,
    outcome.description,
  );
}

/**
 * A premise spec-guard cannot read, as `premises` reports it: nothing checks
 * whether it still holds, so a stale brief would pass for a live one. A
 * warning, as the audit's is, which fails the run under `--strict`.
 */
export function unreadablePremiseFinding(brief: Pick<BriefRow, 'id' | 'file'>, assertion: UnreadableAssertion): Finding {
  return finding(
    'assertion-unreadable',
    'warning',
    `spec-guard cannot read a premise of brief ${brief.id}, so whether it still holds is not checked: ${assertion.message}`,
    `fix the directive in ${brief.file}; until spec-guard can read it, nothing checks what it states`,
    brief.file,
    assertion.line,
    assertion.raw.trim(),
  );
}

/**
 * An assertion spec-guard did not run, as the audit and `premises` report
 * it: a warning, as an unreadable one is, which fails the run under
 * `--strict`. Without its `<!--` an example is no directive to spec-guard,
 * so the hint can say how to keep one.
 */
export function notRunFinding(file: string, assertion: NotRunAssertion): Finding {
  return finding(
    'assertion-not-run',
    'warning',
    `spec-guard did not run an assertion in the brief (${assertion.reason}), so nothing it states was checked`,
    'make spec-guard run it: close the comment with -->, or move it out of code, raw HTML or front matter; if it is an example, write it without the <!--',
    file,
    assertion.line,
    assertion.subject,
  );
}

/**
 * The `@assert` comments a spec-guard run recorded nothing for, as the audit
 * and `premises` report them. A run that records a comment never closed
 * (`schemaVersion` 2) records only the first, and none an earlier unclosed
 * comment holds; an earlier one records neither, and spec-guard 0.36.0
 * still leaves the second kind unrecorded, so upgrading is no answer to it.
 */
export function unrecordedFinding(file: string, unrecorded: UnrecordedAssertions): Finding {
  const recorded = `spec-guard recorded nothing for ${unrecorded.count} @assert comment(s) in this brief, the first at line ${unrecorded.line}`;
  const [message, hint] = unrecorded.recordsNeverClosed
    ? [`${recorded}: an earlier comment that is not closed holds it, so nothing it states was checked`, 'close the comment before it with -->; if it is an example, write it without the <!--']
    : [
        `${recorded}, so nothing they state was checked: the comment is never closed, which spec-guard before 0.36.0 does not record, or an earlier comment that is not closed holds it`,
        'close the comment, or the one before it, with -->; spec-guard 0.36.0 or later reports the first comment never closed; if it is an example, write it without the <!--',
      ];
  return finding('assertion-unrecorded', 'warning', message, hint, file, unrecorded.line, '@assert');
}

/**
 * The `@assert` comments of a brief a spec-guard run has no entry for, on
 * the lines `counted` keeps. An opening is placed by the run's own line
 * counter, as spec-guard placed the entry it made for it, and a line holds
 * an unrecorded one where it has more openings than entries in the brief's
 * file. Every entry stands for one opening, whatever became of it, so a
 * line that has as many is whole.
 */
export function unrecordedAssertions(
  text: string,
  openings: readonly number[],
  file: string,
  run: Pick<Foreign['guard run'], 'covering' | 'lines' | 'recordsNeverClosed'>,
  counted: (line: number) => boolean,
): UnrecordedAssertions | undefined {
  const lineOf = run.lines(text);
  const excess = new Map<number, number>();
  for (const offset of openings) {
    const line = lineOf(offset);
    excess.set(line, (excess.get(line) ?? 0) + 1);
  }
  for (const spec of run.covering) {
    if (spec.file.replace(/\\/g, '/') === file) excess.set(spec.line, (excess.get(spec.line) ?? 0) - 1);
  }
  // The openings came in order, so the first line kept is the first that has one.
  const uncovered = [...excess].filter(([line, count]) => count > 0 && counted(line));
  if (uncovered.length === 0) return undefined;
  return { count: uncovered.reduce((sum, [, count]) => sum + count, 0), line: uncovered[0]![0], recordsNeverClosed: run.recordsNeverClosed };
}

/**
 * The next step for a reason the archive gives. A protected file a verified
 * ruling covers is refused only because the archive did not learn of the
 * ruling, and recording a departure in the brief would not fix that.
 */
function archiveHint(reason: ArchiveReason, input: AuditInput): string {
  const ruling = reason.rule === 'protected-file' && reason.path !== undefined ? rulingFor(input.verifiedRulings, reason.path) : undefined;
  if (ruling === undefined) return reason.hint;
  const allowed = `ruling ${ruling.id}, signed by ${ruling.signer}, allows it`;
  // Written in the round, the configuration is one more change of what measures it.
  const where = 'on the base first, and then take the base in';
  if (input.pluginLoaded) return `${allowed}, and the archive still refused it: check that spec-brief loads the spec-harness installed here and measures from the same base (spec-harness doctor)`;
  // Added beside the name an earlier release wrote, the name now would be a
  // second plugin of one name, which spec-brief refuses.
  if (input.pluginNamedEarlier === true) {
    return `${allowed}, but spec-brief's configuration names spec-harness's plugin "${EARLIER_PLUGIN}", by the name of this package's releases up to 0.21.0, so its archive asks that release and not the one installed here: run spec-harness init --write, which names "${PLUGIN}" in its place, since spec-brief refuses the two side by side, ${where}`;
  }
  return `${allowed}, but spec-brief does not load spec-harness's plugin, which is how its archive learns of signed rulings: add "${PLUGIN}" to "plugins" in its configuration, or run spec-harness init --write, ${where}`;
}

/** What the work tree's configuration changes of what the round is measured by, in words. */
function describeChange({ key, workTree, measured, at }: ConfigChange): string {
  const file = `the work tree's ${CONFIG_FILE}`;
  if (key === 'base') return `${file} measures the round from ${workTree}, where ${at} has ${measured}: the round is measured from ${measured}`;
  if (key === 'rulings.allowedSigners') return `${file} reads the allowed signers from ${workTree}, where ${at} has ${measured}: rulings are verified against ${measured}`;
  if (key === 'rulings.section') return `${file} reads the rulings from the section "${workTree}", where ${at} has "${measured}": rulings are read from "${measured}"`;
  return `${file} sets "${key}" to ${workTree}, where ${at} has ${measured}: a round is measured by what ${at} has`;
}

const HOW = {
  changed: ({ file, at }) => `${file} says other than spec-brief's configuration on ${at}`,
  added: ({ file, at }) => `the work tree has ${file}, where ${at} has no configuration of spec-brief's`,
  removed: ({ file, at }) => `the work tree has no configuration of spec-brief's, where ${at} has ${file}`,
  astray: ({ file, at }) => `${file} on ${at} is a symbolic link that leads to no file of that commit, so what spec-brief is to read is not known`,
} satisfies Record<BriefConfigChange['how'], (change: BriefConfigChange) => string>;

const BY: Readonly<Record<BriefConfigChange['by'], string>> = {
  round: 'the round changed it',
  base: 'the base changed it after the round began',
  both: 'the round and the base each changed it',
};

/**
 * What the audit says of a round that spec-brief reads by another
 * configuration than the base's. A ruling that allows the file counts only
 * where it is bound to the content that stands: the file decides which brief
 * a round answers to, so a person rules on what it says and not on its name
 * (ADR-0006, amended 2026-12-24).
 */
function briefConfigFinding(change: BriefConfigChange, input: AuditInput): Finding {
  const { file, how, by, now } = change;
  const said = how === 'astray' ? HOW.astray(change) : `${HOW[how](change)}: ${BY[by]}`;
  const say = (severity: Severity, message: string, hint: string): Finding => finding('brief-config-changed', severity, message, hint, file);
  const ruling = rulingFor(input.verifiedRulings, file);
  // mutation-equivalent next-line ConditionalExpression `now !== null` -> `true`: what a ruling is bound to is never null, so none is bound to that
  if (now !== null && input.boundContent?.some((bound) => bound.path === file && bound.ruled === now) === true) {
    return say('note', `${said}; a signed ruling bound to what ${file} holds allows it`, 'nothing to do: the change counts for other rounds once it is on the base');
  }
  const severity: Severity = input.requireMeasured === undefined ? 'warning' : FAILS;
  if (how === 'astray') return say(severity, said, 'put a file in its place on the base, and take the base in');
  if (by === 'base') return say(severity, said, 'take the base in: merge it into the round, or rebase the round on it');
  const first = "a change of spec-brief's configuration counts once it is on the base: merge it there first, or take it out of the round";
  const both = by === 'both' ? `${first}, and take the base in` : first;
  // There is no content to rule on.
  if (how === 'removed') return say(severity, said, both);
  if (ruling === undefined) return say(severity, said, `${both}; or ask for a ruling on ${file}, recorded with spec-harness rule --bind`);
  return say(severity, `${said}; ruling ${ruling.id} allows the file and is not bound to what it holds, so it does not count here`, `${both}; or have the person rule again with spec-harness rule --bind`);
}

/** How many files a finding names before it counts the rest. */
const NAMED = 5;

/**
 * What the audit says of the brief that measures the round, and of every
 * file the round changed by it (ADR-0006, amended 2026-12-24). spec-brief's
 * archive decides those files by the round's own copy of the brief, which
 * the round may have changed, and none of a round that archived it: what the
 * archive says already is not said twice. A run that may leave the round
 * unmeasured lowers what it says of which brief that is, and never a file
 * the brief protects. Each finding stands at the round's own file of the
 * brief, which is one the commit under review holds.
 */
function contractFindings({ brief: held, held: how, at, changed, listed }: Contract, input: AuditInput): Finding[] {
  const { brief } = input;
  const out: Finding[] = [];
  const replaced = (message: string, hint: string): number => out.push(finding('brief-replaced', input.requireMeasured === undefined ? 'warning' : FAILS, message, hint, brief.file));
  if (how === 'none') {
    out.push(finding('brief-not-on-base', 'note', `no brief of the round's name is on ${at}, so the round is measured by the brief it brings, ${brief.id}`, 'read the brief as part of the round', brief.file));
  } else if (how === 'another') {
    replaced(
      `here the round's brief is ${brief.id}, ${brief.file}, and it is ${held.id}, ${held.file}, on ${at}`,
      `put ${held.file} back as it was; or merge the brief's new name on the base first, take the base in, and have the rulings of the old one signed again`,
    );
  } else if (how === 'closed') {
    replaced(
      `brief ${held.id} is archived as ${held.file} on ${at}, and the round still works under ${brief.file}`,
      'the round is closed on the base: take the base in, and work under a new brief; or bring this one back on the base first',
    );
  } else if (how !== 'same') {
    replaced(`the round's brief could not be read on ${at}: ${how.unread}`, 'mend on the base what stops spec-brief from listing the briefs there, and take the base in');
  }

  const own = how === 'none' || typeof how === 'object';
  const stands = own ? 'as the round has the brief' : `as the brief stands on ${at}`;
  if (held.affectedFiles.length === 0 && held.protectedFiles.length === 0 && unreadScope(held).length === 0) {
    out.push(finding('brief-names-no-file', 'note', `brief ${held.id} names no affected and no protected file, ${stands}, so no file the round changed is held to it`, `name in affectedFiles what the round may change${own ? '' : ', on the base'}`, brief.file));
  }

  // mutation-equivalent next-line StringLiteral `'warn'` -> `""`: of a file outside the scope only the reason is read, and that the verdict is no `deny`
  const decided = (by: BriefRow, path: string): Decision => decide({ path, given: path, brief: by, rulings: input.verifiedRulings, outOfScope: 'warn' });
  const denied = changed.map((path) => ({ path, decision: decided(held, path) })).filter(({ decision }) => decision.verdict === 'deny');
  const unreadable = denied.find(({ decision }) => decision.reason === 'unreadable-protection');
  if (unreadable !== undefined) {
    // It refuses every file alike, so it is said once.
    const { message, hint } = unreadable.decision;
    out.push(finding('archive/protected-file', FAILS, `${message}, ${stands}`, own ? hint : `the brief on the base cannot be read: mend ${held.file} there first, and take the base in`, brief.file));
    return out;
  }
  // mutation-equivalent next-line ArrayDeclaration `[]` -> `["Stryker was here"]`: no path a round changed has that name
  const said = 'unavailable' in input.archive ? [] : input.archive.blocking.map((reason) => (reason.rule === 'protected-file' ? reason.path : undefined));
  for (const { path, decision } of denied) {
    if (said.includes(path)) continue;
    out.push(finding('archive/protected-file', FAILS, `${decision.message}, ${stands}, and the round changed it`, `revert the change to ${path}; or ${own ? '' : 'take the base in, and '}${decision.hint}`, brief.file, undefined, path));
  }
  if (held.affectedFiles.length === 0) return out;
  // The archive says what is outside the round's own copy of the scope, of a
  // round whose brief is live. A brief of the base's that the round deleted
  // is no file of a scope.
  const outside = (by: BriefRow, path: string): boolean => decided(by, path).reason === 'out-of-scope';
  const strayed = changed.filter((path) => !listed.includes(path) && outside(held, path) && !(brief.phase === 'live' && outside(brief, path)));
  if (strayed.length > 0) {
    const more = strayed.length > NAMED ? `, and ${strayed.length - NAMED} more` : '';
    out.push(
      finding(
        'archive/out-of-scope',
        'warning',
        `the round changed ${strayed.length} file(s) outside affectedFiles, ${stands}: ${strayed.slice(0, NAMED).join(', ')}${more}`,
        `${own ? 'widen affectedFiles' : 'widen affectedFiles on the base'} if the scope was wrong, or say why in the summary`,
        brief.file,
      ),
    );
  }
  return out;
}

export function audit(input: AuditInput): AuditReport {
  const { brief } = input;
  const out: Finding[] = [];
  const goals = { held: 0, failed: 0 };
  const premises = { retired: 0, holding: 0 };

  if (input.unmeasured !== null) {
    out.push(
      finding(
        'unmeasured',
        'warning',
        `the round's changes were not measured: ${input.unmeasured}`,
        'pass --base <ref>, set "base" in .spec-harness.json, or audit on the round\'s branch before it merges',
        brief.file,
      ),
    );
  }

  // A change of the configuration the round is measured by fails a run that
  // requires the round measured, but where a person ruled on the file: a
  // signed ruling that allows it says the change is the round's to make, as
  // it says of a protected file (ADR-0006, amended 2026-12-05).
  const ruled = rulingFor(input.verifiedRulings, CONFIG_FILE);
  for (const change of input.configChanges ?? []) {
    const said = describeChange(change);
    const counts = `a change to "${change.key}" counts once it is on the base`;
    if (ruled !== undefined) {
      out.push(finding('harness-config-changed', 'note', `${said}; ruling ${ruled.id}, signed by ${ruled.signer}, allows the change`, `nothing to do: ${counts}`, CONFIG_FILE, undefined, change.key));
    } else {
      const severity: Severity = input.requireMeasured === undefined ? 'warning' : FAILS;
      out.push(finding('harness-config-changed', severity, said, `${counts}: merge it there first, or take it out of the round; take the base in where it is the base that changed; or ask for a ruling on ${CONFIG_FILE}`, CONFIG_FILE, undefined, change.key));
    }
  }

  if (input.briefConfig != null) out.push(briefConfigFinding(input.briefConfig, input));
  if (input.contract != null) out.push(...contractFindings(input.contract, input));

  if (input.requireMeasured !== undefined && input.requireMeasured.unanchored !== null) {
    out.push(
      finding(
        'harness-config-unanchored',
        FAILS,
        `the round's base and allowed signers were read from ${input.requireMeasured.unanchored}, which the round can change`,
        "pass --base naming the branch rounds merge into as the forge has it, such as --base origin/main, or record the remote's default branch: git remote set-head origin --auto",
        CONFIG_FILE,
      ),
    );
  }

  if (input.shallow === true) {
    out.push(
      finding(
        'history-shallow',
        'note',
        "the history is shallow, so the merge base git found can be older than the one the whole history has, and the round's changes measured from it more than it made",
        'fetch the whole history, as fetch-depth: 0 or GIT_DEPTH: 0 does in CI',
        brief.file,
      ),
    );
  }

  if ('unavailable' in input.archive) {
    out.push(finding('archive-unchecked', 'warning', `what the archive would say is unknown: ${input.archive.unavailable}`, 'install spec-brief, or fix what stopped it', brief.file));
  } else {
    for (const reason of [...input.archive.blocking, ...input.archive.warnings]) {
      out.push(finding(`archive/${reason.rule}`, reason.severity, reason.message, archiveHint(reason, input), reason.file, reason.line, reason.path));
    }
  }

  if (!Array.isArray(input.assertions)) {
    const unavailable = (input.assertions as { unavailable: string }).unavailable;
    out.push(finding('assertions-unchecked', 'warning', `the brief's assertions were not run: ${unavailable}`, 'install spec-guard, or fix what stopped it', brief.file));
  } else {
    for (const outcome of input.assertions) {
      const premise = isPremise(outcome.enclosing ?? outcome.section, input.premiseSections);
      if (premise && outcome.ok) {
        premises.holding += 1;
        out.push(
          finding(
            'premise-holds',
            'warning',
            `a premise still holds after the round: ${outcome.description}`,
            'the round set out to change what this premise states; check that it did, or move the assertion out of the premises',
            brief.file,
            outcome.line,
            outcome.description,
          ),
        );
      } else if (premise) {
        premises.retired += 1;
        out.push(finding('premise-retired', 'note', `a premise no longer holds, as the round intended: ${outcome.description}`, 'nothing to do', brief.file, outcome.line, outcome.description));
      } else if (!outcome.ok) {
        goals.failed += 1;
        out.push(finding('goal-failed', 'error', `${outcome.description}: ${outcome.message}`, 'the round is not done until this holds', brief.file, outcome.line, outcome.description));
      } else {
        goals.held += 1;
      }
    }
  }
  // Whether a goal or a premise, an assertion spec-guard cannot read was not
  // run, and dropping it would let the audit pass on what it never checked.
  const unreadable = input.unreadableAssertions ?? [];
  for (const assertion of unreadable) {
    out.push(
      finding(
        'assertion-unreadable',
        'warning',
        `spec-guard cannot read an assertion in the brief, so nothing it states was run: ${assertion.message}`,
        `fix the directive in ${brief.file}; until spec-guard can read it, the audit measures nothing it states`,
        brief.file,
        assertion.line,
        assertion.raw.trim(),
      ),
    );
  }
  // So is one spec-guard recorded and did not run, and one it recorded
  // nothing for.
  const notRun = input.notRunAssertions ?? [];
  for (const assertion of notRun) out.push(notRunFinding(brief.file, assertion));
  const unrecorded = input.unrecordedAssertions;
  if (unrecorded !== undefined) out.push(unrecordedFinding(brief.file, unrecorded));

  for (const ruling of input.unverifiedRulings) {
    out.push(
      finding(
        'ruling-unverified',
        'warning',
        `ruling ${ruling.id} allows nothing: ${ruling.reason}`,
        'a ruling counts when a commit signed by a key in the base branch\'s allowed signers holds its row and has the line `ruling <id>: allow` in its message',
        brief.file,
        undefined,
        ruling.id,
      ),
    );
  }

  // A ruling bound to content says what the person approved: a file HEAD
  // holds otherwise was changed after they ruled. A warning, as a new rule
  // starts; the guard and the archive still read the ruling (ADR-0006,
  // amended 2026-12-06).
  const boundPaths = input.boundContent ?? [];
  const changed = boundPaths.filter((bound) => bound.now !== bound.ruled);
  for (const { id, path, ruled, now } of changed) {
    out.push(
      finding(
        'ruling-content-changed',
        'warning',
        `ruling ${id} was signed for ${path} as ${ruled}, and HEAD holds ${now ?? 'no such file'}`,
        `the file changed after ruling ${id} was signed: rule on it again, or restore what was ruled on`,
        brief.file,
        undefined,
        `${id} ${path}`,
      ),
    );
  }

  // A protection or a ruling's path a leading `/` roots can be read, and
  // names no path the guard or the archive decides, all repository-relative:
  // the file it was meant to protect was the round's to write, and the file
  // a ruling was meant to allow is still refused.
  for (const pattern of brief.protectedFiles) {
    const root = rooted(pattern);
    if (root === null) continue;
    const what = root === 'whole' ? 'which a leading "/" roots at the filesystem\'s root, so it protects no path' : 'an alternative of which a leading "/" roots at the filesystem\'s root, so that alternative protects no path';
    out.push(
      finding(
        'protection-rooted',
        'warning',
        `brief ${brief.id} protects "${pattern}", ${what}`,
        `write it without the leading "/" in ${brief.file}, since a protection is read from the repository's root, and check what the round changed there`,
        brief.file,
        undefined,
        pattern,
      ),
    );
  }
  for (const ruling of input.verifiedRulings) {
    for (const pattern of ruling.paths) {
      const root = rooted(pattern);
      if (root === null) continue;
      const what = root === 'whole' ? 'which a leading "/" roots at the filesystem\'s root, so it allows nothing' : 'an alternative of which a leading "/" roots at the filesystem\'s root, so that alternative allows nothing';
      out.push(
        finding(
          'ruling-path-rooted',
          'warning',
          `ruling ${ruling.id} allows "${pattern}", ${what}`,
          'a ruling\'s path is read from the repository\'s root: escalate again, and have the person rule on the path without the leading "/"',
          brief.file,
          undefined,
          `${ruling.id} ${pattern}`,
        ),
      );
    }
  }

  for (const { name, reason } of input.dependencies.unreadNames ?? []) {
    out.push(
      finding(
        'manifest-name-unread',
        'warning',
        `"dependencies.manifests" names "${name}", which cannot be read: ${reason}; no manifest it names was read`,
        `fix or remove the name in ${CONFIG_FILE}; the other names were read`,
        CONFIG_FILE,
        undefined,
        name,
      ),
    );
  }
  for (const { name, whole } of input.dependencies.rootedNames ?? []) {
    // Every path the audit reads is repository-relative, so a rooted name, or
    // a rooted alternative of one, names no manifest, as silently as a name
    // that cannot be read.
    const what = whole
      ? 'a leading "/" roots it at the filesystem\'s root, where no file of the repository is, so no manifest it names was read'
      : 'a leading "/" roots an alternative of it at the filesystem\'s root, where no file of the repository is, so that alternative names no manifest';
    out.push(
      finding(
        'manifest-name-rooted',
        'warning',
        `"dependencies.manifests" names "${name}": ${what}`,
        `write it without the leading "/" in ${CONFIG_FILE}, since a name is matched at any depth; the other names were read`,
        CONFIG_FILE,
        undefined,
        name,
      ),
    );
  }
  for (const file of input.dependencies.unread) {
    out.push(finding('manifest-unread', 'warning', `${file} changed and could not be read for dependencies`, 'check its dependencies by hand; the audit cannot', file));
  }
  for (const change of input.dependencies.changes) {
    const where = `${change.file} (${change.section})`;
    const subject = `${change.name} (${change.section})`;
    if (change.before === null) {
      out.push(
        finding(
          'new-dependency',
          'warning',
          `the round added ${change.ecosystem} dependency "${change.name}"${change.after === '' ? '' : ` ${change.after}`} in ${where}`,
          'say in the brief why it is needed, or remove it; a new dependency is code no reviewer read',
          change.file,
          undefined,
          subject,
        ),
      );
    } else if (change.after === null) {
      out.push(finding('dependency-removed', 'note', `the round removed "${change.name}" from ${where}`, 'nothing to do', change.file, undefined, subject));
    } else {
      out.push(finding('dependency-changed', 'note', `the round moved "${change.name}" from ${change.before} to ${change.after} in ${where}`, 'nothing to do, if the brief meant it', change.file, undefined, subject));
    }
  }
  // An entry is named as written, a version with it: npm pins an approval to
  // the version a person reviewed, so another version is another approval.
  // Only an approval is a grant. A denial and a removed approval stop a
  // script, and a removed denial approves nothing by itself: notes, as a
  // removed dependency is.
  const installScripts = input.dependencies.installScripts ?? [];
  for (const change of installScripts) {
    const where = `${change.file} (${change.section})`;
    const subject = `${change.name} (${change.section})`;
    if (change.after === 'allowed') {
      out.push(
        finding(
          'install-script-allowed',
          'warning',
          `the round allowed "${change.name}" to run install scripts in ${where}${change.before === 'denied' ? ', which denied it before' : ''}`,
          'say in the brief why its install scripts must run, or remove the entry; an install script is code no reviewer read, run on every install',
          change.file,
          undefined,
          subject,
        ),
      );
    } else if (change.after === 'denied') {
      const was = change.before === 'allowed' ? ', which allowed them before' : '';
      out.push(finding('install-script-denied', 'note', `the round denied "${change.name}" its install scripts in ${where}${was}`, 'nothing to do, if the brief meant it', change.file, undefined, subject));
    } else {
      const was = change.before === 'allowed' ? 'allowed' : 'denied';
      out.push(
        finding('install-script-entry-removed', 'note', `the round removed "${change.name}" from ${where}, which ${was} its install scripts`, 'nothing to do, if the brief meant it', change.file, undefined, subject),
      );
    }
  }

  // What could not be measured fails a run that requires it measured.
  const findings = input.requireMeasured === undefined ? out : out.map((found) => (MEASURING.includes(found.rule) ? { ...found, severity: FAILS } : found));
  const measured: Measured = {
    changes: input.unmeasured === null ? 'measured' : 'unmeasured',
    archive: 'unavailable' in input.archive ? 'unavailable' : 'asked',
    assertions: Array.isArray(input.assertions) ? 'run' : 'unavailable',
    goals,
    premises,
    unreadableAssertions: unreadable.length,
    notRunAssertions: notRun.length,
    unrecordedAssertions: unrecorded?.count ?? 0,
    rulings: {
      verified: input.verifiedRulings.length,
      unverified: input.unverifiedRulings.length,
      bound: new Set(boundPaths.map((bound) => bound.id)).size,
      changed: new Set(changed.map((bound) => bound.id)).size,
    },
    dependencies: { changed: input.dependencies.changes.length, unread: input.dependencies.unread.length },
    installScripts: { changed: installScripts.length },
  };
  return { findings, counts: tally(findings), measured };
}

/** How many findings of each severity. */
export function tally(findings: readonly Finding[]): Record<Severity, number> {
  const counts: Record<Severity, number> = { error: 0, warning: 0, note: 0 };
  for (const item of findings) counts[item.severity] += 1;
  return counts;
}

/**
 * What the audit measured, in one line a person reads above the counts. A
 * brief that declares no assertion says so, and draws no warning: a brief
 * without assertions is a brief, and the archive still measured its round.
 */
export function describeMeasured(measured: Measured): string {
  const { goals, premises, rulings, dependencies } = measured;
  const parts: string[] = [];
  if (measured.assertions === 'unavailable') {
    parts.push('assertions: not run');
  } else {
    parts.push(goals.held + goals.failed === 0 ? 'goals: none declared' : `goals: ${goals.held} held, ${goals.failed} failed`);
    parts.push(premises.retired + premises.holding === 0 ? 'premises: none declared' : `premises: ${premises.retired} retired, ${premises.holding} holding`);
  }
  if (measured.unreadableAssertions > 0) parts.push(`unreadable assertions: ${measured.unreadableAssertions}`);
  if (measured.notRunAssertions > 0) parts.push(`assertions not run: ${measured.notRunAssertions}`);
  if (measured.unrecordedAssertions > 0) parts.push(`unrecorded assertions: ${measured.unrecordedAssertions}`);
  parts.push(measured.archive === 'asked' ? 'archive: asked' : 'archive: not asked');
  parts.push(rulings.verified + rulings.unverified === 0 ? 'rulings: none' : `rulings: ${rulings.verified} verified, ${rulings.unverified} unverified`);
  parts.push(measured.changes === 'unmeasured' ? 'dependencies: not measured' : `dependencies: ${dependencies.changed} changed, ${dependencies.unread} unread`);
  // Said only when a policy changed, as an assertion that cannot be read is:
  // most repositories have no such policy, and the line is a person's.
  if (measured.installScripts.changed > 0) parts.push(`install scripts: ${measured.installScripts.changed} changed`);
  return `measured: ${parts.join(' · ')}`;
}
