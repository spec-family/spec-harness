/**
 * May this round write this file?
 *
 * The answer is read from the brief the round runs under: `protectedFiles`
 * are refused unless a person has ruled otherwise, `affectedFiles` are the
 * round's to write, and anything else is outside the scope the person
 * approved. A guard is a guardrail, not a boundary - an agent that writes
 * through a shell passes it - so the audit and spec-brief's archive are the
 * gates, and this is what keeps an honest agent from needing them (ADR-0005).
 */

import { globAlternatives, parseGlob, type Glob, type GlobAlternative } from './vendor/spec-core/pattern/index.js';
import type { OutOfScope, ProtectHarness } from './config.js';
import type { BriefProblem, BriefRow } from './types.js';

export type Verdict = 'allow' | 'warn' | 'ask' | 'deny';

export type Reason =
  | 'outside-repository'
  | 'no-brief'
  | 'brief-file'
  | 'protected'
  | 'ruled'
  | 'unreadable-protection'
  | 'in-scope'
  | 'out-of-scope'
  | 'harness-file'
  | 'held';

export interface Decision {
  /** Repository-relative, or the path as given when it lies outside. */
  readonly path: string;
  readonly verdict: Verdict;
  readonly reason: Reason;
  /** The patterns or ruling that decided it. */
  readonly because: readonly string[];
  readonly message: string;
  readonly hint: string;
}

/** A ruling whose signature has been verified: a person allowed these paths. */
export interface VerifiedRuling {
  readonly id: string;
  readonly paths: readonly string[];
  readonly signer: string;
}

export interface GuardInput {
  /** Repository-relative POSIX path, or `null` for a path outside the repository. */
  readonly path: string | null;
  /** The path as the caller gave it, for messages. */
  readonly given: string;
  readonly brief: BriefRow | null;
  /** Why there is no brief, when there is none. */
  readonly noBrief?: string | undefined;
  readonly rulings: readonly VerifiedRuling[];
  readonly outOfScope: OutOfScope;
  /** What a write to a file the guard runs on gets; nothing more than the brief gives it where not given. */
  readonly protectHarness?: ProtectHarness | null | undefined;
  /** The allowed-signers file the configuration names, which rulings take their trust from; the default where not given. */
  readonly signers?: string | undefined;
}

// mutation-equivalent next-line BooleanLiteral `true` -> `false`: where it is left out, only whether the pattern can be read is asked, which case does not change
function compile(pattern: string, caseSensitive = true): Glob | string {
  const parsed = parseGlob(pattern, { dialect: 'path', caseSensitive, literal: 'either' });
  return parsed.ok ? parsed.glob : parsed.error;
}

/**
 * Why the guard cannot read a pattern, in spec-core's words; `null` when it
 * can. The guard matches no path by a pattern it cannot read.
 */
export function whyUnreadable(pattern: string): string | null {
  const glob = compile(pattern);
  return typeof glob === 'string' ? glob : null;
}

/**
 * Whether a leading `/` roots a pattern the guard can read at the
 * filesystem's root: `whole` when every alternative is rooted, `part` when
 * some brace alternative is, `null` when none is or the pattern cannot be
 * read. The guard decides repository-relative paths, so a rooted
 * alternative matches none of them.
 */
export function rooted(pattern: string): 'whole' | 'part' | null {
  if (typeof compile(pattern) === 'string') return null;
  // spec-core refuses here only what its compile refuses, so a pattern the
  // guard reads always has its alternatives read.
  const { alternatives } = globAlternatives(pattern) as { readonly alternatives: readonly GlobAlternative[] };
  const roots = alternatives.filter((alternative) => alternative.rooted).length;
  if (roots === 0) return null;
  return roots === alternatives.length ? 'whole' : 'part';
}

function matching(patterns: readonly string[], path: string, caseSensitive = true): { matched: string[]; unreadable: string[] } {
  const matched: string[] = [];
  const unreadable: string[] = [];
  for (const pattern of patterns) {
    const glob = compile(pattern, caseSensitive);
    if (typeof glob === 'string') unreadable.push(`${pattern} (${glob})`);
    else if (glob.match(path)) matched.push(pattern);
  }
  return { matched, unreadable };
}

/** The first verified ruling whose paths cover `path`, read as the guard reads a scope. */
export function rulingFor(rulings: readonly VerifiedRuling[], path: string): VerifiedRuling | undefined {
  return rulings.find((candidate) => matching(candidate.paths, path).matched.length > 0);
}

/**
 * The files the guard runs on or takes its trust from, which a round has
 * no reason to write and an agent that wrote one could turn the guard off
 * by: git's hooks and the harness's state under git's directory, the
 * configuration of the harness and of spec-brief, whose plugins tell its
 * archive which rulings count, Claude Code's project settings, which start
 * the hook or turn every hook off, and the installed tools themselves, at
 * any depth: the line of an agent that names no project's directory runs the
 * nearest install above the session's (configure.ts).
 * The allowed-signers file is the configuration's, and is added to them.
 * Each was a warning that the write is outside the brief's scope, where
 * one is, and the hint said the archive reports it, which it does not for
 * what is under `.git` or ignored (round 29's evaluation; ADR-0005).
 */
export const HARNESS_FILES: readonly string[] = [
  '.git/**',
  '.spec-harness.json',
  '.spec-brief.json',
  'spec-brief.json',
  '.claude/settings.json',
  '.claude/settings.local.json',
  '**/node_modules/@spec-family/**',
];

const SIGNERS = '.github/allowed_signers';

/**
 * The pattern of {@link HARNESS_FILES}, or the allowed-signers file, that
 * names `path`; `null` for none. Letter case is no difference: a file system
 * that ignores it opens each of these under any spelling, and a file not
 * there yet has none on disk for the write's path to be read by.
 */
export function harnessFile(path: string, signers: string = SIGNERS): string | null {
  return matching([...HARNESS_FILES, signers], path, false).matched[0] ?? null;
}

/**
 * The fields the guard decides a write by. One spec-brief could not read,
 * or a brief it could not read whole, is a scope the guard cannot tell:
 * spec-brief lists such a field as empty, and a brief that protected files
 * read as one that protects none (round 29's evaluation; ADR-0005).
 */
const GUARDED_FIELDS: readonly string[] = ['protectedFiles', 'affectedFiles'];

/** What spec-brief could not read of a brief that the guard decides a write by: none where it read all of it, or does not say. */
export function unreadScope(brief: Pick<BriefRow, 'problems'>): BriefProblem[] {
  return brief.problems?.filter((problem) => problem.field === null || GUARDED_FIELDS.includes(problem.field)) ?? [];
}

/** Why a brief's scope cannot be told, in one clause: the first thing spec-brief could not read of it, with its line, and how many more. */
export function describeUnread(brief: Pick<BriefRow, 'id'>, unread: readonly BriefProblem[]): string {
  const first = unread[0]!;
  const more = unread.length > 1 ? `, and ${unread.length - 1} more` : '';
  return `spec-brief cannot read brief ${brief.id} whole, so what it protects cannot be told: ${first.message} (line ${first.line})${more}`;
}

const ESCALATE =
  'if the round cannot be done without it, stop and ask for a ruling: spec-harness escalate --path <file> --reason <why>, or the request_escalation tool';

/** Decides one path. Pure: the caller resolved the path, the brief and the rulings. */
export function decide(input: GuardInput): Decision {
  const { path, given, brief } = input;
  if (path === null) {
    return {
      path: given,
      verdict: 'allow',
      reason: 'outside-repository',
      because: [],
      message: `${given} is outside the repository; no brief governs it`,
      hint: 'nothing to do',
    };
  }
  if (brief === null) {
    return {
      path,
      verdict: 'allow',
      reason: 'no-brief',
      because: [],
      message: `no brief governs ${path}: ${input.noBrief ?? 'no active brief'}`,
      hint: 'name the brief this work belongs to, so its scope can be checked',
    };
  }
  if (path === brief.file) {
    return {
      path,
      verdict: 'allow',
      reason: 'brief-file',
      because: [],
      message: `${path} is brief ${brief.id} itself`,
      hint: 'tick or disposition its boxes as the work lands',
    };
  }

  const unread = unreadScope(brief);
  if (unread.length > 0) {
    // As a protection that cannot be read: refused until the brief is
    // fixed, and the brief itself, above, is the write that fixes it.
    return {
      path,
      verdict: 'deny',
      reason: 'unreadable-protection',
      because: unread.map((problem) => `line ${problem.line}: ${problem.message}`),
      message: describeUnread(brief, unread),
      hint: `fix ${brief.file}, which a write may still reach (spec-brief lint names the problem)`,
    };
  }

  const owned = harnessFile(path, input.signers);
  if (owned !== null && input.protectHarness != null) {
    const ruling = rulingFor(input.rulings, path);
    if (ruling !== undefined) {
      return {
        path,
        verdict: 'allow',
        reason: 'ruled',
        because: [ruling.id],
        message: `${path} is a file spec-harness's guard runs on, and ruling ${ruling.id}, signed by ${ruling.signer}, allows it`,
        hint: 'keep the change to what the ruling allows',
      };
    }
    return {
      path,
      verdict: input.protectHarness,
      reason: 'harness-file',
      because: [owned],
      message: `${path} is a file spec-harness's guard runs on or takes its trust from (${owned}), which a round does not change`,
      hint: `change it outside the round, where the person sees the change; or ${ESCALATE}`,
    };
  }

  const protectedHits = matching(brief.protectedFiles, path);
  if (protectedHits.unreadable.length > 0) {
    // A protection that cannot be read cannot be honoured, and cannot be
    // assumed not to apply: refuse until the brief is fixed.
    return {
      path,
      verdict: 'deny',
      reason: 'unreadable-protection',
      because: protectedHits.unreadable,
      message: `brief ${brief.id} protects files with a pattern that cannot be read: ${protectedHits.unreadable.join('; ')}`,
      hint: `fix protectedFiles in ${brief.file} (spec-brief lint names the problem)`,
    };
  }
  if (protectedHits.matched.length > 0) {
    const ruling = rulingFor(input.rulings, path);
    if (ruling !== undefined) {
      return {
        path,
        verdict: 'allow',
        reason: 'ruled',
        because: [ruling.id],
        message: `${path} is protected by brief ${brief.id}, and ruling ${ruling.id}, signed by ${ruling.signer}, allows it`,
        hint: 'keep the change to what the ruling allows',
      };
    }
    return {
      path,
      verdict: 'deny',
      reason: 'protected',
      because: protectedHits.matched,
      message: `brief ${brief.id} does not empower this round to change ${path} (protectedFiles: ${protectedHits.matched.join(', ')})`,
      hint: ESCALATE,
    };
  }

  const affectedHits = matching(brief.affectedFiles, path);
  if (affectedHits.matched.length > 0) {
    return {
      path,
      verdict: 'allow',
      reason: 'in-scope',
      because: affectedHits.matched,
      message: `${path} is in brief ${brief.id}'s scope (${affectedHits.matched.join(', ')})`,
      hint: 'nothing to do',
    };
  }

  const verdict: Verdict = input.outOfScope;
  const scope = brief.affectedFiles.length === 0 ? 'declares no affectedFiles' : `covers ${brief.affectedFiles.join(', ')}`;
  return {
    path,
    verdict,
    reason: 'out-of-scope',
    because: affectedHits.unreadable,
    message: `${path} is outside brief ${brief.id}'s scope, which ${scope}`,
    hint:
      verdict === 'deny'
        ? `add it to affectedFiles in ${brief.file} if the round needs it, which is a change the person who approved the brief must see; or ${ESCALATE}`
        : owned !== null
          ? `it is a file spec-harness's guard runs on or takes its trust from (${owned}), and a round has no reason to write it: "protectHarness" is null in .spec-harness.json, which turns its protection off; leave it out, or set it to "ask" or "deny", to have the guard hold such a write`
          : `if the round needs it, say so in ${brief.file} and add it to affectedFiles; the archive reports every file outside the scope that the round commits`,
  };
}

/**
 * The verdicts that hold a write, from the least to the most. `allow` holds
 * nothing, and is read below each: `indexOf` has it at -1.
 */
const STRICTNESS: readonly Verdict[] = ['warn', 'ask', 'deny'];

/**
 * A path decided as it reads and as the system writes it, where a link has
 * the two name two files (ADR-0005): `read` is the decision of the first,
 * and `written` the input of the second. Which of the two Claude Code's
 * tools write is not on its pages, so the stricter stands and no link makes
 * a protected file read as another; where neither is stricter, the path is
 * decided as it reads, as it was. The written decision is said with the
 * path as it was given, which reads as another file.
 */
export function decideWritten(read: Decision, written: GuardInput): Decision {
  const other = decide(written);
  if (STRICTNESS.indexOf(other.verdict) <= STRICTNESS.indexOf(read.verdict)) return read;
  return { ...other, message: `${written.given} is written to ${other.path} through a link: ${other.message}` };
}

/**
 * A path whose write the hook holds whatever the path is, but where it lies
 * outside every work tree of the repository: what names the brief names
 * none a round can work under, one spec-brief does not list or has
 * archived, or more than one (ADR-0004). Refused, in the words the hook
 * holds the write with and its next step, so that the server's
 * `check_path` answers the path as the hook decides a write of it
 * (ADR-0008).
 */
export function heldBy(path: string, problem: string): Decision {
  return { path, verdict: 'deny', reason: 'held', because: [], message: problem, hint: 'fix the brief or the branch before writing' };
}

/**
 * A path through a share on this machine that names no drive, held: the
 * share's own configuration names its directory, which can be the
 * repository by another name, and nothing the guard reads says which
 * (fs.ts, throughShare). A drive's share is read as the drive.
 */
export function heldForShare(path: string): Decision {
  return {
    path,
    verdict: 'deny',
    reason: 'held',
    because: [],
    message: `${path} names a share on this machine, which can be the repository by another name, and the guard cannot tell which directory it is`,
    hint: "write the path as a local one, the drive and the directories, or through the drive's own share, such as C$",
  };
}

/** What the hook says next of a path with a `..` that it holds as one that may be in a work tree. */
export const DOTS_MEND = 'write the path without its .., as it resolves';

/**
 * A path with a `..` in it that reads as a file outside every work tree of
 * the repository, held where the hook holds every write in one: a link
 * before the `..` can lead back into a work tree, so the hook does not take
 * the path for one outside (fs.ts, dotsOutside). Refused in its own words,
 * where it was refused in the words of `problem`, which decides no file
 * outside the repository.
 */
export function heldForDots(path: string, problem: string): Decision {
  return {
    path,
    verdict: 'deny',
    reason: 'held',
    because: [],
    message: `${path} has a .. in it and reads as a file outside every work tree of the repository, but a link before the .. can lead back into one, so it is held as a write in the repository is while ${problem}`,
    hint: DOTS_MEND,
  };
}
