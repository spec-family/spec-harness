/**
 * Where a work tree begins and where the harness is set up, as the files on
 * disk say it, with git not asked (ADR-0005). The hook asks git which work
 * tree a write is in, and git's answer turns on files and variables a shell
 * can change: what is read here is what that answer is held against.
 */

import { lstatSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';

import { CONFIG_FILE } from './config.js';
import { gitDirectories, isDirectory, mainWorkTree, realSpelling, textOf } from './fs.js';

/** Whether a directory has an entry of this name, whatever it is: a link to nothing is one. */
function has(directory: string, name: string): boolean {
  try {
    lstatSync(join(directory, name));
    return true;
  // mutation-equivalent next-line BlockStatement `{ return false; }` -> `{}`: the answer is only asked for its truth, and `undefined` has that of `false`
  } catch {
    return false;
  }
}

/** Whether two names are one directory's: spelled alike, or the same to the filesystem, as a drive and its share are. */
export function sameDirectory(a: string, b: string): boolean {
  if (realSpelling(a) === realSpelling(b)) return true;
  try {
    // As BigInt, since a file's number on NTFS is past what a double holds.
    const [one, other] = [statSync(a, { bigint: true }), statSync(b, { bigint: true })];
    return one.dev === other.dev && one.ino === other.ino;
  } catch {
    return false;
  }
}

/** The directories at and above one, the nearest first. */
export function* upFrom(directory: string): Generator<string> {
  for (let at = realSpelling(directory); ; at = dirname(at)) {
    yield at;
    // Only the top of the filesystem is its own parent.
    if (dirname(at) === at) return;
  }
}

/** A directory where the disk says a work tree begins, and whether the harness's configuration is all that says so. */
export interface Mark {
  readonly top: string;
  readonly byFileAlone: boolean;
}

/**
 * The directories at or above `directory` where the disk says a work tree
 * begins, the nearest first: one with a `.git`, of any kind, or with the
 * harness's configuration, which is read at the top of a work tree alone.
 */
export function* marksFrom(directory: string): Generator<Mark> {
  for (const at of upFrom(directory)) {
    const byFileAlone = !has(at, '.git');
    if (!byFileAlone || has(at, CONFIG_FILE)) yield { top: at, byFileAlone };
  }
}

/** The nearest directory of {@link marksFrom}, or `null`. */
export function markedTop(directory: string): string | null {
  for (const { top } of marksFrom(directory)) return top;
  return null;
}

/** The packages whose install says the harness is used here: spec-guard and spec-graph are used without it. */
const INSTALLS = ['spec-harness', 'spec-brief'];

/** Whether the harness is set up in a directory: configured or installed there, or run from its `node_modules`. */
function setUpIn(directory: string, script: string): boolean {
  const modules = join(directory, 'node_modules');
  return has(directory, CONFIG_FILE) || INSTALLS.some((name) => has(join(modules, '@spec-family'), name)) || realSpelling(script).startsWith(realSpelling(modules) + sep);
}

/** The main work tree of the repository whose linked work tree begins at `top`, where the `.git` file there names one. */
function mainOf(top: string): string | null {
  const named = gitDirectories(top, {});
  return named === null || named.top !== top ? null : mainWorkTree(named.common);
}

/**
 * Where the harness is set up for `directory`, or `null`: there, in a
 * directory above it, or in the main work tree that a `.git` file on the way
 * leads to, whose install a linked worktree runs. A home directory and what
 * is above it say nothing of a project below them, so the way up ends there,
 * but for a home that is a repository itself; and the directory asked from
 * is asked wherever it is. `script` is the one that runs.
 */
export function setUpAt(directory: string, script: string, home: string): string | null {
  const own = realSpelling(home);
  const start = realSpelling(directory);
  for (const at of upFrom(start)) {
    const holdsHome = at === own || own.startsWith(at.endsWith(sep) ? at : at + sep);
    if (at !== start && holdsHome && !has(at, '.git')) return null;
    if (setUpIn(at, script)) return at;
    const main = mainOf(at);
    if (main !== null && setUpIn(main, script)) return main;
  }
  return null;
}

/** The linked work trees a repository keeps a record of, and whether each record could be read. */
export interface Recorded {
  readonly tops: readonly string[];
  readonly unread: boolean;
}

/**
 * The top of every linked work tree the repository whose common directory
 * is `common` keeps a record of, by its real spelling, whether or not
 * anything still stands there: the `gitdir` file under `worktrees` names the
 * worktree's `.git`, absolute or from its own directory
 * (gitrepository-layout(5)).
 */
export function recordedTrees(common: string): Recorded {
  const kept = join(common, 'worktrees');
  let names: string[];
  try {
    names = readdirSync(kept);
  } catch (error) {
    // No such directory is no linked worktree.
    return { tops: [], unread: (error as NodeJS.ErrnoException).code !== 'ENOENT' };
  }
  const files = names.map((name) => ({ name, text: textOf(join(kept, name, 'gitdir')) }));
  return {
    // mutation-equivalent next-line MethodExpression `text.trim()` -> `text`: as git writes it, the file is one path and a line's end, which is then a part of the last name in the path, the `.git` that is taken off
    tops: files.flatMap(({ name, text }) => (text === null ? [] : [realSpelling(dirname(resolve(kept, name, text.trim())))])),
    unread: files.some(({ text }) => text === null),
  };
}

/**
 * Whether `top` is a work tree of the repository whose common directory is
 * `common`, by what that repository records and by what the `.git` at `top`
 * names. A record that cannot be read may be this directory's, where what
 * stands here is a file, as a linked work tree's `.git` is, or is gone; a
 * clone inside the project has a directory there, and no record is a
 * clone's.
 */
export function isRecorded(top: string, common: string, recorded: Recorded): boolean {
  if (recorded.tops.includes(top)) return true;
  const main = mainWorkTree(common);
  if (main !== null && sameDirectory(main, top)) return true;
  if (recorded.unread && !isDirectory(join(top, '.git'))) return true;
  const named = gitDirectories(top, {});
  // A `.git` that names nothing may be the main work tree's, where the
  // repository's own name does not say which that is.
  if (named === null || named.top !== top) return main === null;
  // By its place under `worktrees` too, where the record itself is gone.
  return sameDirectory(named.common, common) || realSpelling(dirname(named.git)) === join(realSpelling(common), 'worktrees');
}
