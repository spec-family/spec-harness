/**
 * What measures a round. The round's branch holds a copy of everything the
 * audit reads, and the round may write in it, so what chooses the measure is
 * asked of the base (ADR-0006, amended 2026-12-24): here the round is opened
 * by the base's configuration, for the command line and the server alike.
 */

import { mkdir } from 'node:fs/promises';
import { basename, join } from 'node:path';

import type { BriefConfigChange, Contract } from './audit.js';
import { briefIdFromBranch, sameId } from './branch.js';
import { findActive } from './briefs.js';
import { SPEC_BRIEF_CONFIGS } from './config.js';
import type { DocumentReader } from './document.js';
import { readText, repositoryPath, writeAtomic } from './fs.js';
import { changes, directoriesAt, fillWorktree, GitError, holdsPath, lastChange, objects, revision, show, storedBlob } from './git.js';
import { checkRulings, resolveBase, type Base, type ResolvedBase, type RulingCheck } from './round.js';
import { withWorktree } from './sandbox.js';
import type { BriefRow } from './types.js';
import { describeActive, UsageError, type Workspace } from './workspace.js';

/** What names a round's brief, as findActive takes it: an argument, a flag, `SPEC_BRIEF`, and the branch. */
export type Named = Parameters<typeof findActive>[1];

/**
 * A round, opened: its base, the work tree with the configuration the round
 * is measured by, and the words that name its brief. The words are put to
 * the round's list of briefs and to the base's alike, so that the two
 * answers can differ only by what the lists hold.
 */
export interface OpenRound {
  readonly workspace: Workspace;
  readonly base: Base;
  readonly named: Named;
}

/**
 * Opens a round for `audit` and for `audit_round`, so that neither reads less
 * of it from the base than the other. Where no configuration of the base's
 * was read, the work tree's stands, and the run says it was not measured.
 */
export async function openRound(opened: Workspace, baseFlag: string | undefined, given: Omit<Named, 'branch'>): Promise<OpenRound> {
  const base = await resolveBase(opened, baseFlag);
  // mutation-equivalent next-line ConditionalExpression `base.kind === 'unresolved'` -> `true`: only a base that is not resolved has `twice`
  if (base.kind === 'unresolved' && base.twice) throw new UsageError(base.reason);
  const words = (templates: readonly string[]): Named => ({ ...given, branch: { templates, name: opened.branch } });
  if (base.config === undefined) return { workspace: opened, base, named: words(opened.config.branches) };
  // A branch whose name either configuration reads a brief in is a round's: a
  // round that adds the template its branch needs is told so, and does not
  // pass as no round.
  const named = briefIdFromBranch(base.config.branches, opened.branch).length > 0;
  const config = named ? base.config : { ...base.config, branches: opened.config.branches };
  return { workspace: { ...opened, config, siblings: opened.siblings.configured(config) }, base, named: words(config.branches) };
}

/**
 * The commit that what measures a round is read at, and the words for it:
 * the base's where the ref that names it is none the round can move, and the
 * merge base where it is (ADR-0006).
 */
export function askedAt(base: ResolvedBase): { readonly sha: string; readonly at: string } {
  if (base.anchor !== 'merge-base') return { sha: base.sha, at: base.ref };
  return { sha: base.mergeBase, at: `the merge base with ${base.ref}, ${base.mergeBase.slice(0, 12)}` };
}

/** spec-brief's configuration as the files that may hold it say it, in the order it looks for them: `null` for one that is not there. */
type Texts = readonly (string | null)[];

/**
 * The files of a commit that may hold spec-brief's configuration, or the
 * name of one that is a link to nothing the commit holds. A link is read as
 * what it leads to, as spec-brief reads it.
 */
async function configurationAt(commit: string, root: string): Promise<Texts | { readonly astray: string }> {
  const stored = await objects(SPEC_BRIEF_CONFIGS.map((name) => `${commit}:./${name}`), root, '--follow-symlinks');
  if ('failed' in stored) throw new GitError(`git could not read spec-brief's configuration at ${commit}: ${stored.failed}`);
  const texts: (string | null)[] = [];
  for (const [index, name] of SPEC_BRIEF_CONFIGS.entries()) {
    const file = stored[index]!;
    if (file !== null && file.type !== 'blob') return { astray: name };
    // git says "missing" of an object it cannot fetch, too: only a tree
    // without the name says that there is no such file.
    if (file === null && (await holdsPath(commit, name, root)) !== false) throw new GitError(`git could not read ${name} at ${commit}`);
    texts.push(file === null ? null : file.text);
  }
  return texts;
}

/** The name of the file that says it, the first that spec-brief would read. */
const nameIn = (texts: Texts): string | undefined => SPEC_BRIEF_CONFIGS.find((_, index) => texts[index] !== null);

/** What a file of JSON says, its layout and its line ends aside; one that is no JSON says its text. */
function meaning(text: string): unknown {
  try {
    return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    return text;
  }
}

/** What a file of spec-brief's configuration says, where that is an object; none where it is anything else. */
function objectIn(text: string): Readonly<Record<string, unknown>> | null {
  const value = meaning(text);
  return typeof value === 'object' && !Array.isArray(value) ? (value as Readonly<Record<string, unknown>> | null) : null;
}

/**
 * A replacer for JSON.stringify that keeps a number too large to be one, as
 * `1e999` is, from being written as `null`. It is written as text, and every
 * text is written behind a quote, so that none is the same as it.
 */
function told(_key: string, value: unknown): unknown {
  if (typeof value === 'string') return `"${value}`;
  return typeof value === 'number' && !Number.isFinite(value) ? String(value) : value;
}

/**
 * {@link told}, with the order of keys set aside, which decides nothing in
 * spec-brief. A plugin is handed its options as they are written and may
 * read them in order, so theirs counts.
 */
function unordered(key: string, value: unknown): unknown {
  if (key === 'plugins') return JSON.stringify(value, told);
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return told(key, value);
  // mutation-equivalent next-line EqualityOperator `a < b` -> `a <= b`: no two keys of an object are the same
  // mutation-equivalent next-line EqualityOperator `a < b` -> `a >= b`: both sides of the comparison this is made for are put in the one order, whichever it is
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** What a configuration of spec-brief's says, whichever of its names it has; one that leads astray says nothing that another does. */
const says = (texts: Texts | { readonly astray: string }): string | null => ('astray' in texts ? null : JSON.stringify(texts.filter((text) => text !== null).map(meaning), unordered));

/**
 * What the round's configuration of spec-brief's says other than the one the
 * round is measured by, or `null`. spec-brief reads the work tree's, and
 * nearly every key of it can change which brief is the round's or what its
 * archive refuses, so it is compared whole and no key is named: a list of
 * them would be wrong with spec-brief's next release (ADR-0006, amended
 * 2026-12-24).
 */
export async function briefConfigChange(root: string, base: ResolvedBase): Promise<BriefConfigChange | null> {
  const { sha, at } = askedAt(base);
  const here: Texts = await Promise.all(SPEC_BRIEF_CONFIGS.map((name) => readText(join(root, name))));
  const theirs = await configurationAt(sha, root);
  const [round, measured] = [says(here), says(theirs)];
  if (round === measured) return null;
  const [began, head] = (await Promise.all([base.mergeBase, base.head].map((commit) => configurationAt(commit, root)))).map(says);
  const [own, other] = [nameIn(here), 'astray' in theirs ? theirs.astray : nameIn(theirs)];
  return {
    // One of the two holds a file, or they would say the same.
    file: (own ?? other)!,
    how: 'astray' in theirs ? 'astray' : own === undefined ? 'removed' : other === undefined ? 'added' : 'changed',
    at,
    by: round === began ? 'base' : measured === began ? 'round' : 'both',
    now: own === undefined || head !== round ? null : await storedBlob(own, root),
  };
}

/** The configuration a commit's briefs are listed by: what is written for spec-brief to read, and the directories its briefs are in. */
interface Listing {
  /** The file and what it says; `null` where the commit has no configuration. */
  readonly file: { readonly name: string; readonly text: string } | null;
  readonly directories: { readonly briefs: string; readonly archive: string };
}

/** The directories a configuration of spec-brief's names, by its own defaults (its config.ts, 0.18.0). */
function directoriesIn(says: Readonly<Record<string, unknown>>): Listing['directories'] {
  const { briefs, archive } = says;
  const live = typeof briefs === 'string' ? briefs : 'briefs';
  return { briefs: live, archive: typeof archive === 'string' ? archive : `${live}/archive` };
}

/**
 * What spec-brief is given to list the briefs of a commit by: the commit's
 * configuration, less its plugins and the rules their findings are named by.
 * A list runs neither, and a plugin's package is not installed in a temporary
 * worktree, where spec-brief refuses a configuration that names one. A file
 * that says no object is given as it is, for spec-brief to refuse.
 */
function listingBy(texts: Texts): Listing {
  const name = nameIn(texts);
  if (name === undefined) return { file: null, directories: directoriesIn({}) };
  const text = texts.find((each) => each !== null)!;
  const says = objectIn(text);
  if (says === null) return { file: { name, text }, directories: directoriesIn({}) };
  const { plugins: _plugins, rules: _rules, ...rest } = says;
  return { file: { name, text: JSON.stringify(rest) }, directories: directoriesIn(rest) };
}

/**
 * The briefs as spec-brief lists them at the commit that measures the round,
 * or why they could not be read. They are listed in a temporary worktree
 * (ADR-0003) that holds the commit's directories of briefs and its
 * configuration, and no other file; where a link leads elsewhere from there,
 * it holds the whole commit.
 */
async function briefsAt(workspace: Workspace, sha: string): Promise<readonly BriefRow[] | { readonly unread: string }> {
  const { root, siblings } = workspace;
  const texts = await configurationAt(sha, root);
  if ('astray' in texts) return { unread: `${texts.astray} there is a symbolic link that leads to no file of the commit` };
  const { file, directories } = listingBy(texts);
  return withWorktree(
    root,
    sha,
    async (directory) => {
      // One outside the work tree is for spec-brief to refuse.
      const inside = [directories.briefs, directories.archive].map((path) => repositoryPath(path, directory, directory)).filter((path) => path !== null);
      // The top itself is every file of the commit, and no path of a tree.
      const held = inside.includes('') ? null : await directoriesAt(sha, inside, root);
      if (held === null || held.length > 0) await fillWorktree(directory, sha, held ?? ['.']);
      if (file !== null) await writeAtomic(join(directory, file.name), file.text);
      try {
        // A commit without the directory has no brief, where spec-brief
        // refuses to list a directory that is not there.
        if (held !== null) await Promise.all(inside.slice(0, 1).map((path) => mkdir(join(directory, path), { recursive: true })));
        return await siblings.briefsIn(directory);
      } catch (error) {
        return { unread: (error as Error).message };
      }
    },
    'empty',
  );
}

/**
 * The brief that decides what the round changed: the one the base has for
 * the words that name the round's own, whatever the round made of its copy
 * (ADR-0006, amended 2026-12-24). Where those words name more than one there,
 * the run is refused as it is where they do in the round, since a round works
 * on one. Where they name none, or the base's briefs cannot be read, the
 * round's own brief decides, and the audit says so.
 */
export async function contractOf(workspace: Workspace, base: ResolvedBase, named: Named, brief: BriefRow, briefs: readonly BriefRow[]): Promise<Contract> {
  const { sha, at } = askedAt(base);
  const [rows, changed] = await Promise.all([briefsAt(workspace, sha), changes(base.mergeBase, base.head, workspace.root)]);
  /** Every path the round changed but those `besides`, which the round's own brief decides none of. */
  const less = (besides: readonly string[]): string[] => {
    const kept = new Set([...briefs, brief].map((each) => each.file).concat(besides));
    return [...new Set(changed.flatMap(({ path, from }) => (from === undefined ? [path] : [from, path])))].filter((path) => !kept.has(path)).sort();
  };
  // mutation-equivalent next-line ArrayDeclaration `[]` -> `["Stryker was here"]`: no path a round changed has that name
  if ('unread' in rows) return { brief, held: rows, at, changed: less([]), listed: [] };
  const listed = rows.map((row) => row.file);
  const active = findActive(rows, named);
  // mutation-equivalent next-line LogicalOperator `'later' in active && active.later !== undefined` -> `'later' in active || active.later !== undefined`: `later` is there only with a brief in it
  // mutation-equivalent next-line ConditionalExpression `active.later !== undefined` -> `true`: `later` is there only with a brief in it
  if (active.kind === 'ambiguous' || ('later' in active && active.later !== undefined)) {
    throw new UsageError(`on ${at}, which measures the round, ${describeActive(active).problem}`);
  }
  // mutation-equivalent next-line ArrayDeclaration `[]` -> `["Stryker was here"]`: no path a round changed has that name
  if (!('brief' in active)) return { brief, held: 'none', at, changed: less([]), listed };
  const theirs = active.brief;
  // The archive keeps a file's name, so a round that archived its brief holds
  // the base's under that name in another directory.
  const moved = brief.phase === 'archived' && theirs.phase === 'live';
  const alike = sameId(theirs.id, brief.id);
  // mutation-equivalent next-line ArrayDeclaration `[theirs.file]` -> `[]`: a brief allows its own file, whatever it protects, so nothing is said of that path
  if (alike && (moved ? basename(theirs.file) === basename(brief.file) : theirs.file === brief.file)) return { brief: theirs, held: 'same', at, changed: less([theirs.file]), listed };
  const closed = alike && theirs.phase === 'archived' && brief.phase === 'live';
  // mutation-equivalent next-line ArrayDeclaration `[]` -> `["Stryker was here"]`: no path a round changed has that name
  return { brief: theirs, held: closed ? 'closed' : 'another', at, changed: less([]), listed };
}

/**
 * The rulings of a round, and of one that archived its brief those too that
 * counted in the live file before the commit that moved it: a ruling is
 * looked for in the file it was signed in, and the archive moves the file.
 * One of those counts on only where the archived file holds its row as it
 * was, so that a ruling taken back does not come back with the move.
 */
export async function rulingsOf(workspace: Workspace, brief: BriefRow, text: string, reader: DocumentReader, base: Base): Promise<RulingCheck> {
  const now = await checkRulings(workspace, brief, text, reader, base);
  // mutation-equivalent next-line ConditionalExpression `base.kind === 'unresolved'` -> `false`: without a base no row is verified, in the live file either, so none is added below
  // mutation-equivalent next-line StringLiteral `'unresolved'` -> `""`: without a base no row is verified, in the live file either, so none is added below
  // mutation-equivalent next-line ConditionalExpression `now.unverified.length === now.foreign.length` -> `false`: every row left is then of another brief's id, and none of those is verified in the live file either
  if (brief.phase === 'live' || base.kind === 'unresolved' || now.unverified.length === now.foreign.length) return now;
  const { root } = workspace;
  const texts = await Promise.all(SPEC_BRIEF_CONFIGS.map((name) => readText(join(root, name))));
  const live = `${repositoryPath(listingBy(texts).directories.briefs, root, root)!}/${basename(brief.file)}`;
  const moved = await lastChange(base.head, live, root);
  const before = moved === null ? null : await revision(`${moved}^`, root);
  const was = before === null ? null : await show(before, live, root);
  if (was === null) return now;
  const then = await checkRulings(workspace, { file: live, id: brief.id }, was, reader, { ...base, head: before! });
  const row = ({ rows }: RulingCheck, id: string): string => JSON.stringify(rows.filter((each) => each.id === id).map(({ paths, decision, content }) => [paths, decision, content]));
  const kept = then.verified.filter(({ id }) => now.unverified.some((each) => each.id === id) && row(now, id) === row(then, id));
  const counted = new Set(kept.map(({ id }) => id));
  return { ...now, verified: [...now.verified, ...kept], unverified: now.unverified.filter(({ id }) => !counted.has(id)) };
}
