/**
 * The briefs, as spec-brief reports them, and which one a round is working on.
 *
 * spec-brief owns the brief format and its configuration (its ADR-0003), so
 * the harness reads briefs the way spec-brief does by asking it:
 * `spec-brief list --archived --format json`. The gate reads that document
 * (answers.ts); a shape it does not recognise is an error, never a
 * best-effort reading of half the fields (ADR-0002).
 */

import { foreignVersions, readForeign } from './answers.js';
import { briefIdsFromBranch, idKey, sameId } from './branch.js';
import type { BriefRow } from './types.js';

// Thrown by the gate since 0.30.0, and still exported from here.
export { SiblingOutputError } from './answers.js';

/**
 * The spec-brief JSON document versions this harness reads, as the gate's
 * allowlist for the list has them (answers.ts). Version 2 changed only
 * `matrix`, which the harness never reads, so the `list` and `archive`
 * documents of 2 and 3 are the same.
 */
// Stryker disable next-line StringLiteral: a blank kind names no kind as the module loads, so every test file that imports it fails to load, and Stryker reports an error, never a verdict; briefs.test.ts pins the versions read
const listVersions = foreignVersions('brief list');
export const SUPPORTED_SCHEMA_VERSIONS: readonly number[] = listVersions.map((label) => Number(label.slice('schemaVersion '.length)));

/**
 * Reads the text `spec-brief list --format json` printed, through the gate
 * every document of a sibling's passes (answers.ts). It took the parsed
 * document before 0.30.0, which the gate never hands out: one given that is
 * refused with why, rather than with a refusal of text it was not given.
 */
export function parseBriefList(text: string): BriefRow[] {
  if (typeof text !== 'string') throw new TypeError('parseBriefList takes the text spec-brief list printed since spec-harness 0.30.0, not a parsed document');
  return [...readForeign('brief list', { code: 0, stdout: text, stderr: '' }).read().rows];
}

/**
 * A file a `list` answer was read from, by the SHA-256 of its bytes in hex;
 * or `null` where spec-brief looked for it and found none, which is then to
 * be found none again.
 */
export interface InputFile {
  readonly path: string;
  readonly sha256: string | null;
}

/**
 * A directory whose files a `list` answer was read from, by their names:
 * entries that are files, as spec-brief lists them; or `null` where
 * spec-brief looked for the directory and found none, which is then to be
 * found none again.
 */
export interface InputDirectory {
  readonly path: string;
  readonly entries: readonly string[] | null;
}

/**
 * Everything a `list` answer was read from, as spec-brief lists it: its
 * version, the files and directories it read, and what git read for it, the
 * index and the ignore files, or `null` where it asked git nothing. A path
 * is relative to the work tree and POSIX, or absolute where git names a
 * file outside it (spec-core ADR-0005, amended 2026-10-19).
 */
export interface BriefInputs {
  readonly tool: string;
  readonly files: readonly InputFile[];
  readonly directories: readonly InputDirectory[];
  readonly git: { readonly index: string | null; readonly ignores: readonly InputFile[] } | null;
}

/**
 * How the active brief was named, for messages. An argument is the id a
 * command takes after its name, or a tool call's `brief`: said to be the
 * flag's, it sent a person looking for a `--brief` nobody had typed.
 */
export type ActiveSource = 'argument' | 'flag' | 'environment' | 'branch';

/** A name given to a run, which is not read from the branch. */
type GivenSource = Exclude<ActiveSource, 'branch'>;

/**
 * Which brief a name names.
 *
 * `ambiguous` is a name that names more than one brief spec-brief lists, and
 * a round works on one, so taking either would be a guess (ADR-0004): a
 * branch whose templates' ids name more than one brief, each id once in
 * `ids` as the branch spells it, or a number two listed briefs share, live or
 * archived, `012` and `12`, the ids as spec-brief lists them, whatever
 * named it. The second carries `shared`: the name's spelling of the
 * number, the files of the briefs that share it, and, where the branch's
 * first template read an id that names no brief and a later one read the
 * number, that first id, so the line says what each template read.
 *
 * A brief the branch names carries `spelled`, the branch's spelling of its
 * id. `later` is a brief a later template reads where the first template
 * that yields ids names none: it is for the message, and is never passed back
 * as a name, which would take the brief the rule refused to take.
 */
export type ActiveBrief =
  | { readonly kind: 'found'; readonly brief: BriefRow; readonly source: GivenSource }
  | { readonly kind: 'found'; readonly brief: BriefRow; readonly source: 'branch'; readonly spelled: string }
  | { readonly kind: 'none'; readonly reason: string }
  | { readonly kind: 'unknown'; readonly id: string; readonly source: GivenSource }
  | {
      readonly kind: 'unknown';
      readonly id: string;
      readonly source: 'branch';
      readonly later?: { readonly id: string; readonly archived: boolean };
    }
  | { readonly kind: 'archived'; readonly brief: BriefRow; readonly source: GivenSource }
  | { readonly kind: 'archived'; readonly brief: BriefRow; readonly source: 'branch'; readonly spelled: string }
  | { readonly kind: 'ambiguous'; readonly ids: readonly string[]; readonly source: ActiveSource }
  | { readonly kind: 'ambiguous'; readonly ids: readonly string[]; readonly source: ActiveSource; readonly shared: SharedNumber };

/** A number two listed briefs share, as a name read it. */
export interface SharedNumber {
  /** The number as the name spells it. */
  readonly spelled: string;
  /** The files of the briefs that share it, in spec-brief's order. */
  readonly files: readonly string[];
  /** The branch's first template's id, where it names no brief and a later template read the number. */
  readonly first?: string;
}

/** The branch findActive reads: the templates `branches` configures, and the branch's name. */
export interface NamedBranch {
  readonly templates: readonly string[];
  readonly name: string | null;
}

/**
 * The branch as given, checked where the types are gone: a list of ids, as
 * 0.28.0 to 0.29.0 took, or an id, as 0.27.0 did, would be read as a branch's
 * templates or name, so `['12']` would read as ids 1 and 2.
 */
function branchOf(branch: unknown): NamedBranch | null {
  if (branch === undefined || branch === null) return null;
  // What has no list of templates is refused whatever else it is: a string or
  // a list of ids has none.
  const { templates, name } = branch as { readonly templates?: unknown; readonly name?: unknown };
  if (Array.isArray(templates) && templates.every((template) => typeof template === 'string') && (name === null || typeof name === 'string')) {
    return { templates: templates as readonly string[], name };
  }
  throw new TypeError("findActive's branch is { templates, name } since spec-harness 0.30.0: the templates as branches configures them, and the branch's name or null");
}

/**
 * The brief a round is working on: named by an argument, by a flag, by
 * `SPEC_BRIEF`, or by the branch - never guessed from which brief happens to
 * be the only active one (ADR-0004). findActive reads the branch itself, from
 * its templates and its name, so no caller chooses which template's ids
 * count.
 */
export function findActive(
  briefs: readonly BriefRow[],
  named: {
    readonly argument?: string | undefined;
    readonly flag?: string | undefined;
    readonly environment?: string | undefined;
    readonly branch?: NamedBranch | null | undefined;
  },
): ActiveBrief {
  // Checked first, so that a caller written for 0.29.0 fails on its first
  // call, whatever else names a brief.
  const branch = branchOf(named.branch);
  // The briefs an id names: more than one is a number two of them share,
  // which spec-brief's duplicate-id lint refuses, live or archived. Taking
  // the live one let `--brief 012` work under 12 where 012 was archived.
  // Keyed once, not once for each brief: a long name against many briefs
  // would cost their product.
  const matching = (id: string): BriefRow[] => {
    const key = idKey(id);
    return briefs.filter((brief) => idKey(brief.id) === key);
  };
  const pick = (id: string, source: GivenSource): ActiveBrief => {
    const matches = matching(id);
    const brief = matches[0];
    if (brief === undefined) return { kind: 'unknown', id, source };
    if (matches.length > 1) return { kind: 'ambiguous', ids: matches.map((each) => each.id), source, shared: { spelled: id, files: matches.map((each) => each.file) } };
    return brief.phase === 'live' ? { kind: 'found', brief, source } : { kind: 'archived', brief, source };
  };
  if (named.argument !== undefined && named.argument.trim() !== '') return pick(named.argument.trim(), 'argument');
  if (named.flag !== undefined && named.flag.trim() !== '') return pick(named.flag.trim(), 'flag');
  if (named.environment !== undefined && named.environment.trim() !== '') return pick(named.environment.trim(), 'environment');
  const groups = branch === null ? [] : briefIdsFromBranch(branch.templates, branch.name);
  const first = groups[0];
  if (first !== undefined) {
    // `brief/rotate-tokens` names rotate and rotate-tokens: the brief is the
    // longest that spec-brief lists, which is the one listed where only one
    // is. Where two are listed, the branch names both, and is refused
    // rather than read as the longer, which brief's id-prefix lint keeps a
    // corpus it makes from holding. So is a branch two templates read as two
    // briefs, `brief-1_y/brief-5`: which template comes first is no reason
    // to take either. A branch read through a star before its id carries ids
    // by the hundred thousand, so each is looked up once.
    const listed = new Set(briefs.map((brief) => idKey(brief.id)));
    // Two ids name one brief only where they are its number with more or
    // fewer zeros, as `*{id}` reads 012 and 12 from `012`: the first of
    // them, in the templates' order, stands for it.
    const naming = new Map<string, string>();
    for (const ids of groups) {
      for (const id of ids) {
        const key = idKey(id);
        if (listed.has(key) && !naming.has(key)) naming.set(key, id);
      }
    }
    const distinct = [...naming.values()];
    if (distinct.length > 1) return { kind: 'ambiguous', ids: distinct, source: 'branch' };
    const spelled = distinct[0];
    // None listed: the shortest is the id that names no brief, as the one id
    // the branch named before was.
    if (spelled === undefined) return { kind: 'unknown', id: first[0]!, source: 'branch' };
    const matches = matching(spelled);
    const firstReads = first.some((id) => sameId(id, spelled));
    // A number two briefs share is refused whichever template reads it, as
    // it is by name, so `later` never offers one.
    if (matches.length > 1) {
      const ids = matches.map((each) => each.id);
      const files = matches.map((each) => each.file);
      return firstReads
        ? { kind: 'ambiguous', ids, source: 'branch', shared: { spelled, files } }
        : { kind: 'ambiguous', ids, source: 'branch', shared: { spelled, files, first: first[0]! } };
    }
    const brief = matches[0]!;
    // The first template's ids are the name, and one that names no brief is
    // not passed over for a later template's (ADR-0004); the brief that one
    // reads is said, so the branch can be renamed for it.
    if (!firstReads) {
      return { kind: 'unknown', id: first[0]!, source: 'branch', later: { id: spelled, archived: brief.phase === 'archived' } };
    }
    return brief.phase === 'live' ? { kind: 'found', brief, source: 'branch', spelled } : { kind: 'archived', brief, source: 'branch', spelled };
  }
  return {
    kind: 'none',
    reason: 'no brief is named: pass --brief <id>, set SPEC_BRIEF, or work on a branch named like brief/<id>-<topic>',
  };
}
