/**
 * The edge where the harness meets git.
 *
 * Reads, except for two things ADR-0003 allows and bounds: a temporary
 * worktree, added and always removed by the sandbox, and nothing else. Every
 * call is an argument vector, never a shell string, so a path or a ref cannot
 * become a command.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { execFile } from 'node:child_process';
import { resolve } from 'node:path';

import { holdsGit } from './fs.js';
import type { FileChange, LocalBranch } from './types.js';

export interface Run {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * How long a process the harness asks a question of is given to answer:
 * git's reads, spec-brief's list of the briefs. Claude Code gives the hook's
 * entry 60 seconds, as init and the plugin write it, and cancels a hook that
 * reaches them, which before a write lets the write go ahead (ADR-0002). A
 * process that does not answer within this is stopped and its question
 * answered as one that failed, which before a write holds it, well inside
 * that minute; and the slowest such process measured, on a Windows
 * workstation under load and on GitHub's runner, answered in a fraction of
 * it.
 */
export const ANSWER_MS = 20_000;

/**
 * How long a process that does a round's work is given: a diff of the
 * round, a worktree added for a probe or taken away, a sibling's check of
 * the repository. Its length is the repository's, and none runs before a
 * write.
 */
export const WORK_MS = 600_000;

/** The run a process is started in, where it has a budget: its length, and when it ends, as `performance.now()` reads it. */
const budget = new AsyncLocalStorage<{ readonly ms: number; readonly end: number }>();

/** Runs `work` with every process it starts given no more than what is left of `ms` from now. */
export function withBudget<T>(ms: number, work: () => Promise<T>): Promise<T> {
  return budget.run({ ms, end: performance.now() + ms }, work);
}

/**
 * The time a process is given, `limit`, or what is left of the budget of
 * the run it is started in where that is less, with the words that say
 * which: the run's budget is said as such, so that a write held at it says
 * why. A run with nothing left is given 0, and starts nothing.
 */
export function timeFor(limit: number): { readonly ms: number; readonly said: string } {
  const run = budget.getStore();
  const left = run === undefined ? limit : run.end - performance.now();
  if (left >= limit) return { ms: limit, said: `${limit / 1000} seconds` };
  return { ms: Math.max(0, Math.ceil(left)), said: `the ${run!.ms / 1000} seconds the hook's run is given` };
}

/**
 * Whether a process ended because the harness stopped it at its time
 * limit: Node kills it then and says so with `killed`. It kills one for
 * output past `maxBuffer` as well, and names that by its code.
 */
export function stoppedAtLimit(error: unknown): boolean {
  const failure = error as { killed?: unknown; code?: unknown } | null;
  return failure !== null && failure.killed === true && failure.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER';
}

/** The git command a line of arguments runs, past the `-c` settings before it: every line the harness hands git names one. */
function subcommand(args: readonly string[]): string {
  return args.find((arg, index) => !arg.startsWith('-') && args[index - 1] !== '-c')!;
}

/** A path nobody can make a file at: one under a file, the running Node's own. */
const NOWHERE = `${process.execPath}/none`;

/**
 * The environment {@link git} runs git in: the caller's, and two variables
 * that keep git from reading history other than it was committed. Both kinds
 * of file stand under `.git`, where an agent with a shell can write them
 * (ADR-0006):
 *
 * - a replacement object (`git replace`) is read under another's name: the
 *   brief an unsigned commit holds as one without the agent's row, or the
 *   base's allowed signers as a list with the agent's key;
 * - a graft (`.git/info/grafts`) gives a commit other parents, and a line an
 *   unsigned commit wrote is then blamed on the signed one after it.
 *
 * git has no switch for grafts, only the name of their file, so it is given
 * one that nobody can make, {@link NOWHERE}. `/dev/null/none` is such a path
 * on POSIX alone, since git on Windows reads it on the current drive; and for
 * an empty file, as `/dev/null` is, git still prints that grafts are
 * deprecated.
 */
function environment(own: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return { ...own, GIT_NO_REPLACE_OBJECTS: '1', GIT_GRAFT_FILE: NOWHERE };
}

/** The variables that name one repository, one work tree of it and its index, each in place of what git finds from the directory it runs in (git(1), The Git Repository). */
const OF_ONE_TREE: ReadonlySet<string> = new Set(['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_PREFIX']);

/**
 * The environment of everything started for a temporary worktree: git, a
 * sibling and a command of the brief's. git runs a hook with the variables
 * above set to the work tree it was started in (githooks(5)), and whatever
 * is started there reads that tree, and writes its index, wherever it runs.
 * They are dropped however they are spelled, since Windows reads a name in
 * any case. The rest of git's variables stay: they are the person's
 * configuration, and where new objects are kept while a push is received.
 */
export function sandboxEnvironment(own: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(own).filter(([name]) => !OF_ONE_TREE.has(name.toUpperCase())));
}

/**
 * Runs git and answers whatever it answered; a missing git is a code of -1.
 * git is given `input` on its stdin, which is then closed; without one its
 * stdin is left open and empty, and no command the harness runs reads it.
 * What it prints is read as UTF-8, or as `latin1`, a character for each
 * byte, where a length git gives in bytes has to be counted off.
 * A git that does not answer within `limit` is stopped, and rejected as a
 * `GitError` that says so: read as a failure, a question about the work
 * tree or the branch would answer as a directory in none, or a head on no
 * branch, under which the hook checks no write.
 */
export function git(args: readonly string[], cwd: string, limit = ANSWER_MS, input: string | null = null, encoding: 'utf8' | 'latin1' = 'utf8', own = process.env): Promise<Run> {
  const { ms, said } = timeFor(limit);
  if (ms === 0) return Promise.reject(new GitError(`git ${subcommand(args)} was not started: ${said} had passed`));
  return new Promise((resolve, reject) => {
    // mutation-equivalent next-line BooleanLiteral `true` -> `false`: windowsHide only keeps a console window from flashing up on Windows, and the sweep runs on Linux
    const child = execFile('git', [...args], { cwd, env: environment(own), maxBuffer: 256 * 1024 * 1024, encoding, windowsHide: true, timeout: ms }, (error, stdout, stderr) => {
      if (stoppedAtLimit(error)) {
        reject(new GitError(`git ${subcommand(args)} did not answer within ${said}, and was stopped`));
        return;
      }
      // One caller reads 1 as an answer of git's own, a detached head
      // (currentBranch); every other tells 0 from any other code. So 1 is
      // passed on, and what else git exited with, or the name of an error
      // that kept it from starting, is one failure.
      const code = error === null ? 0 : error.code === 1 ? 1 : -1;
      resolve({ code, stdout, stderr });
    });
    if (input !== null) {
      // git that ends before it has read its input breaks the pipe, and a
      // stream's error nobody listens for ends the harness. The listener has
      // nothing to say: the exit code says that git failed.
      child.stdin!.on('error', () => {});
      child.stdin!.end(input);
    }
  });
}

async function value(args: readonly string[], cwd: string): Promise<string | null> {
  const run = await git(args, cwd);
  return run.code === 0 ? run.stdout.trim() : null;
}

export class GitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GitError';
  }
}

/** What git did not answer: the first line of what it said instead. */
export interface Failed {
  readonly failed: string;
}

const failedAs = (run: Run): Failed => ({ failed: run.stderr.split('\n').find((line) => line.trim() !== '')?.trim() ?? 'git failed and said nothing' });

/** The most processes of git one question starts at the same time. */
const AT_ONCE = 8;

/** Asks a question of each item, `AT_ONCE` at a time, and answers in the items' order. */
export async function atMost<T, R>(items: readonly T[], ask: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  const left = items.entries();
  const work = async (): Promise<void> => {
    for (const [index, item] of left) out[index] = await ask(item);
  };
  await Promise.all(Array.from({ length: AT_ONCE }, work));
  return out;
}

/** The top of the work tree holding `cwd`, POSIX-separated, or `null` outside one. */
export async function workTreeRoot(cwd: string): Promise<string | null> {
  return value(['rev-parse', '--show-toplevel'], cwd);
}

/**
 * Why git does not name the work tree at `cwd`: the one it names there in
 * its place, or the first line it says; and, where it refuses a repository
 * another user owns, the command it gives for one its owner trusts, which
 * stands lines below (git-config(1), `safe.directory`).
 */
export async function whyNoTree(cwd: string): Promise<string> {
  const run = await git(['rev-parse', '--show-toplevel'], cwd);
  if (run.code === 0) return `git names ${run.stdout.trim()} there`;
  // mutation-equivalent next-line Regex `/^\s*(git config --global --add safe\.directory .+)$/m` -> `/^\s*(git config --global --add safe\.directory .+)/m`: `.` stops at a line's end, so the match ends there either way
  const command = /^\s*(git config --global --add safe\.directory .+)$/m.exec(run.stderr)?.[1];
  const { failed } = failedAs(run);
  return command === undefined ? failed : `${failed}; for a repository its owner trusts, git gives the command: ${command}`;
}

/** Whether the work tree git names for `directory` tracks the file `name` in it; a git that fails says no. */
export async function tracks(directory: string, name: string): Promise<boolean> {
  return (await git(['ls-files', '--error-unmatch', '--', name], directory)).code === 0;
}

/** The git directory every worktree of this repository shares. */
export async function commonDirectory(cwd: string): Promise<string | null> {
  return value(['rev-parse', '--path-format=absolute', '--git-common-dir'], cwd);
}

/** A work tree as one start of git names it: its top, and the git directory its worktrees share. */
export interface WorkTree {
  readonly root: string;
  readonly commonDir: string;
}

/**
 * The top of the work tree holding `cwd` and the common directory, asked of
 * git in one start where {@link workTreeRoot} and {@link commonDirectory}
 * are two: `null` outside a work tree, and `'unread'` where the one answer
 * cannot be taken for the two, which are then to be asked for as they were.
 *
 * Measured with git 2.43 and 2.55, rev-parse answers the two in the order
 * they stand on its line, a line each, and prints nothing where the first
 * fails. Its manual says of that only that `--show-toplevel` reports an
 * error where there is no working tree (git-rev-parse(1), Options for
 * Files, as git 2.55.0 has it, read 2026-10-14), so nothing is read on
 * trust. Two lines that are each what `trim` would leave, from a git that
 * did not fail, are the two answers. Nothing printed, by a git that
 * failed, is the first question failing, the one {@link workTreeRoot}
 * asks: `cwd` is in no work tree. Anything else is not read: a path that
 * holds a line break is more lines than two, and so is what a git before
 * 2.31 would print, to which `--path-format=absolute` is a flag to hand
 * back (the same manual, Options for Filtering; the option is new in the
 * release notes of 2.31.0). No such git was measured.
 *
 * `--path-format` reaches only what follows it on the line (Options for
 * Files), so the top is printed as it is where it is asked for alone. The
 * common directory is asked for from `cwd` here, and from the top by
 * {@link commonDirectory}: the same directory only where `cwd` is the top.
 */
export async function workTree(cwd: string): Promise<WorkTree | 'unread' | null> {
  const run = await git(['rev-parse', '--show-toplevel', '--path-format=absolute', '--git-common-dir'], cwd);
  if (run.stdout === '') return run.code === 0 ? 'unread' : null;
  const lines = run.stdout.split('\n');
  if (run.code !== 0 || lines.length !== 3 || lines[2] !== '') return 'unread';
  const root = lines[0]!;
  const commonDir = lines[1]!;
  if (root === '' || commonDir === '' || root.trim() !== root || commonDir.trim() !== commonDir) return 'unread';
  return { root, commonDir };
}

/**
 * Where git runs the hook `name` from, absolute: `core.hooksPath` read as git
 * reads it - relative to the work tree, absolute, or under `~` - and a linked
 * worktree's shared hooks. Where git cannot say, the first line of what it
 * said instead: under a `core.hooksPath` that names a file it refuses the
 * path as one that is not a directory (measured with git 2.47 and 2.55).
 */
export async function hookPath(name: string, cwd: string): Promise<{ readonly path: string } | { readonly refused: string }> {
  const run = await git(['rev-parse', '--path-format=absolute', '--git-path', `hooks/${name}`], cwd);
  if (run.code === 0) return { path: run.stdout.trim() };
  return { refused: run.stderr.split(/\r?\n/)[0]! };
}

const HEADS = 'refs/heads/';

/**
 * The checked-out branch's name, or `null` on a detached head: what HEAD
 * points at, with `refs/heads/` taken off and nothing else. `--short` gives
 * the shortest name git reads as that ref and no other, which is another
 * name where a tag, or a ref under `refs/`, has the branch's: measured with
 * git 2.55, on `claude/brief-042-x` beside the tag `claude/brief-042-x` it
 * answers `heads/claude/brief-042-x`, which no template reads, and the
 * brief went unnamed (ADR-0005). A HEAD that points outside `refs/heads/`,
 * as `git symbolic-ref HEAD refs/tags/x` leaves it, is named as git status
 * names it, the ref whole.
 *
 * Under `--quiet` a detached head is exit 1 and no word
 * (git-symbolic-ref(1)). Anything else is git failing to answer, and is
 * thrown: read as no branch, it named no brief, and the hook held no write.
 */
export async function currentBranch(cwd: string): Promise<string | null> {
  const run = await git(['symbolic-ref', '--quiet', 'HEAD'], cwd);
  if (run.code === 1 && run.stderr.trim() === '') return null;
  if (run.code !== 0) throw new GitError(`git could not say which branch ${cwd} is on: ${failedAs(run).failed}`);
  const ref = run.stdout.trim();
  return ref.startsWith(HEADS) ? ref.slice(HEADS.length) : ref;
}

/**
 * The remote's default branch as a local ref, such as `origin/main`, or
 * `null`. This is a ref the harness hands git and spec-brief as the base, so
 * it is the short name git reads as that ref and no other: beside a local
 * branch or a tag named `origin/main`, measured with git 2.55, it is
 * `remotes/origin/main`, where `origin/main` would be read as the branch or
 * the tag (gitrevisions(7), the order a ref name is read in).
 */
export async function remoteDefault(cwd: string): Promise<string | null> {
  return value(['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], cwd);
}

/**
 * Every local branch. The two are one name but where a tag, or a ref under
 * `refs/`, has the branch's: `main` beside the tag `main` is the ref
 * `heads/main`. A ref name holds no control character
 * (git-check-ref-format(1)), so a tab parts the two.
 */
export async function localBranches(cwd: string): Promise<LocalBranch[]> {
  const listed = await value(['for-each-ref', '--format=%(refname:lstrip=2)%09%(refname:short)', HEADS], cwd);
  // for-each-ref fails only where git itself does, outside a repository,
  // where init never runs: the null check is there for the type.
  if (listed === null || listed === '') return [];
  return listed.split('\n').map((line) => {
    const parts = line.split('\t');
    return { name: parts[0]!, ref: parts[1]! };
  });
}

export async function revision(ref: string, cwd: string): Promise<string | null> {
  return value(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], cwd);
}

/** A ref by its full name, and the object it leads to, a commit but for a tag of something else, through an annotated tag where it is one. */
export interface NamedRef {
  readonly full: string;
  readonly sha: string;
}

/**
 * The refs of these full names, each spelled exactly so. git finds a loose
 * ref by its file, and a file system that ignores case answers for a name in
 * another case too, which is another ref's; what `for-each-ref` lists is
 * held to the names asked for.
 */
export async function refsNamed(names: readonly string[], cwd: string): Promise<NamedRef[]> {
  // mutation-equivalent next-line StringLiteral `''` -> `"Stryker was here!"`: only what is listed under a name asked for is told, and its first word is no ref that anybody asks for
  const listed = (await value(['for-each-ref', '--format=%(refname) %(objectname) %(*objectname)', ...names], cwd)) ?? '';
  return listed
    .split('\n')
    .map((line) => line.split(' '))
    .filter(([full]) => names.includes(full!))
    .map(([full, id, peeled]) => ({ full: full!, sha: peeled || id! }));
}

export async function mergeBase(a: string, b: string, cwd: string): Promise<string | null> {
  return value(['merge-base', a, b], cwd);
}

/**
 * Whether the histories of two commits have a commit in common, either of
 * the two among them, or what git said instead of an answer. Where there is
 * none, git exits 1 and prints nothing, and where it cannot tell it says why
 * (measured with Git for Windows 2.56.1).
 */
export async function sharesHistory(a: string, b: string, cwd: string): Promise<boolean | Failed> {
  const run = await git(['merge-base', a, b], cwd);
  if (run.code === 0) return true;
  return run.stderr === '' ? false : failedAs(run);
}

/** Parses `git diff --name-status -z` output. */
export function parseNameStatus(output: string): FileChange[] {
  const fields = output.split('\0');
  const out: FileChange[] = [];
  for (let i = 0; i < fields.length; ) {
    const code = fields[i] as string;
    if (code === '') {
      i += 1;
      continue;
    }
    const letter = code.charAt(0);
    const status = letter as FileChange['status'];
    if (status === 'R' || status === 'C') {
      out.push({ status, from: fields[i + 1] ?? '', path: fields[i + 2] ?? '' });
      i += 3;
    } else {
      out.push({ status, path: fields[i + 1] ?? '' });
      i += 2;
    }
  }
  return out;
}

/** The last commit up to `head` that changed a path, read as written; `null` where none did. */
export async function lastChange(head: string, path: string, cwd: string): Promise<string | null> {
  return (await value(['--literal-pathspecs', 'rev-list', '--max-count=1', head, '--', path], cwd)) || null;
}

/**
 * Every submodule is read, whatever `ignore` says of it: `.gitmodules` is a
 * file of the work tree, and a round that writes `ignore = all` there would
 * have git leave a pointer it moved out of the answer (ADR-0006, amended
 * 2026-12-24).
 */
const SUBMODULES = '--ignore-submodules=none';

/** The files changed from one revision to another, renames found. */
export async function changes(from: string, to: string, cwd: string): Promise<FileChange[]> {
  const run = await git(['diff', '--name-status', '-z', '--find-renames', '--no-color', SUBMODULES, from, to, '--'], cwd, WORK_MS);
  if (run.code !== 0) throw new GitError(`git diff ${from} ${to} failed: ${run.stderr.trim()}`);
  return parseNameStatus(run.stdout);
}

/**
 * How many words stand before the path in each kind of record of
 * `git status --porcelain=v2`, as git-status(1) has them (Git for Windows
 * 2.55.0, *Porcelain Format Version 2*, read 2026-10-19): an ordinary
 * change, `1`, and seven; a rename or a copy, `2`, and eight, its path
 * followed by the path it came from as a record of its own under `-z`; an
 * unmerged path, `u`, and nine; an untracked or an ignored path, `?` or
 * `!`, and none. A header, `#`, names no path.
 */
const STATUS_FIELDS: Readonly<Record<string, number>> = { '1': 8, '2': 9, u: 10, '?': 1, '!': 1 };

/**
 * The paths `git status --porcelain=v2 -z` names, each once, in the order
 * git gives them: a rename or a copy by both its paths. A path with a space
 * in it is the rest of its record, which `-z` prints as is.
 */
export function parseStatus(output: string): string[] {
  const records = output.split('\0');
  const paths = new Set<string>();
  for (let at = 0; at < records.length; at += 1) {
    const record = records[at]!;
    const fields = STATUS_FIELDS[record.charAt(0)];
    if (fields === undefined) continue;
    paths.add(record.split(' ').slice(fields).join(' '));
    if (record.startsWith('2')) {
      at += 1;
      paths.add(records[at] ?? '');
    }
  }
  paths.delete('');
  return [...paths];
}

/**
 * Every path the work tree holds changed from HEAD: tracked files that
 * differ in the index or in the work tree, unmerged ones, and each
 * untracked file, those in an untracked directory one by one. One start of
 * git, with no optional lock taken: a status that writes the index as it
 * refreshes it holds a lock that can make another git running beside it
 * fail, and the manual has a status run in the background take none
 * (git-status(1), *Background Refresh*, and git(1), `--no-optional-locks`,
 * as Git for Windows 2.55.0 has them, read 2026-10-19).
 */
export async function changedPaths(cwd: string): Promise<string[]> {
  const run = await git(['--no-optional-locks', 'status', '--porcelain=v2', '-z', '--untracked-files=all', SUBMODULES], cwd);
  if (run.code !== 0) throw new GitError(`git status failed: ${run.stderr.trim()}`);
  return parseStatus(run.stdout);
}

/** The files a commit would change: what is staged. */
export async function stagedChanges(cwd: string): Promise<FileChange[]> {
  const run = await git(['diff', '--cached', '--name-status', '-z', '--find-renames', '--no-color', SUBMODULES, '--'], cwd, WORK_MS);
  if (run.code !== 0) throw new GitError(`git diff --cached failed: ${run.stderr.trim()}`);
  return parseNameStatus(run.stdout);
}

/**
 * The blob git would store for a file of the work tree, `path` from its
 * top: `git hash-object --path`, so that the file's attributes, a clean
 * filter or a line-ending conversion among them, are applied as `git add`
 * applies them, and the id is the one a commit of the file holds. `null`
 * where git cannot read it (ADR-0006, amended 2026-12-06).
 */
export async function storedBlob(path: string, cwd: string): Promise<string | null> {
  return value(['hash-object', `--path=${path}`, '--', path], cwd);
}

/**
 * The id of the blob a revision holds at `path`, from the top of its tree,
 * or `null` where it holds no file there: ls-tree's line for it is
 * `<mode> blob <id>`, a tab and the path, read with no pattern in the
 * path, as {@link holdsPath} reads it. A revision of the form `HEAD:<path>`
 * cannot be peeled to a blob: what follows the colon is all path.
 */
export async function blobAt(ref: string, path: string, cwd: string): Promise<string | null> {
  const run = await git(['--literal-pathspecs', 'ls-tree', '-z', '--full-tree', ref, '--', path], cwd);
  // git prints no line for a path the revision does not hold, and none
  // where it fails, so the line alone says it; a blob's line has its id.
  const [, type, id] = run.stdout.split(String.fromCharCode(9))[0]!.split(' ');
  return type === 'blob' ? id! : null;
}

/** A file's content at a revision, or `null` when it does not exist there. */
export async function show(ref: string, path: string, cwd: string): Promise<string | null> {
  const run = await git(['show', `${ref}:${path}`], cwd);
  return run.code === 0 ? run.stdout : null;
}

/**
 * Whether a commit's tree holds `path`, a path from the top of the work tree
 * read as written: `true` where git lists it, `false` where git lists
 * nothing for it, and `null` where git could not say, for a commit it does
 * not have among them. {@link show} answers `null` for a file that is not
 * there and for a git that failed alike, which can only make an answer
 * stricter; this tells the two apart, so that an answer may be loosened by a
 * file that git says is not there.
 *
 * ls-tree reads its paths as patterns, from the directory it is started in
 * (git-ls-tree(1), Description, as Git for Windows 2.55.0 has it, read
 * 2026-10-24): `--full-tree` has it read them from the top, and
 * `--literal-pathspecs` with no globbing and no magic (git(1), Options), so
 * a name such as `:(top)x.md` names that file, where ls-tree would read it
 * as `x.md`.
 */
export async function holdsPath(commit: string, path: string, cwd: string): Promise<boolean | null> {
  const run = await git(['--literal-pathspecs', 'ls-tree', '-z', '--full-tree', '--name-only', commit, '--', path], cwd);
  return run.code === 0 ? run.stdout !== '' : null;
}

/**
 * Whether the history is cut short, as a clone or a fetch with `--depth`
 * leaves it, where a merge base git finds can be an older commit than the
 * one the whole history has; `null` where git could not say. rev-parse
 * learned the question in 2.15.0 (its release notes), and prints `true` or
 * `false` (git-rev-parse(1), Options for Files, read 2026-10-24); anything
 * else is no answer.
 */
export async function isShallow(cwd: string): Promise<boolean | null> {
  const answer = await value(['rev-parse', '--is-shallow-repository'], cwd);
  if (answer === 'true') return true;
  return answer === 'false' ? false : null;
}

/** An object as git stores it: what it is, and its text. */
export interface StoredObject {
  readonly type: string;
  readonly text: string;
}

/**
 * The objects `git cat-file --batch` answered for some names, printed as
 * `latin1`: `null` for one the repository does not hold, a submodule's
 * commit among them.
 *
 * An answer is a line that says how many bytes follow, the bytes, and a line
 * break. The bytes are counted off, so no text in an object is read as the
 * line of the next one, and an answer that does not add up is a failure. A
 * symbolic link that leads to nothing the commit holds is answered with no
 * id, by a word for why, and is an object of that type.
 */
export function parseObjects(names: readonly string[], output: string): (StoredObject | null)[] | Failed {
  const unread: Failed = { failed: 'git cat-file gave an answer that cannot be read' };
  const text = (from: number, to: number): string => Buffer.from(output.slice(from, to), 'latin1').toString('utf8');
  const out: (StoredObject | null)[] = [];
  let at = 0;
  for (const name of names) {
    const end = output.indexOf('\n', at);
    // mutation-equivalent next-line EqualityOperator `end < 0` -> `end <= 0`: an answer that begins with a line's end has an empty first line either way
    // mutation-equivalent next-line StringLiteral `''` -> `"Stryker was here!"`: neither text is a line that git answers with, so the whole is a failure
    const header = end < 0 ? '' : text(at, end);
    at = end + 1;
    if (header === `${name} missing` || /^[0-9a-f]{40,64} submodule$/.test(header)) {
      out.push(null);
      continue;
    }
    // mutation-equivalent next-line ArrayDeclaration `[]` -> `["Stryker was here"]`: the first place is the one that is passed over
    const [, stored, link, size] = /^(?:[0-9a-f]{40,64} ([a-z]+)|(symlink|dangling|loop|notdir)) ([0-9]+)$/.exec(header) ?? [];
    const type = stored ?? link;
    if (type === undefined) return unread;
    const last = at + Number(size);
    out.push({ type, text: text(at, last) });
    at = last + 1;
  }
  return at === output.length ? out : unread;
}

/**
 * The objects named, read by one process of git ({@link parseObjects}).
 * git reads a name to the end of its line, and leaves a carriage return
 * there out, so a name that holds either is not asked for. `<commit>:./x` is
 * read from the commit itself, whatever a commit-graph says of its tree. With
 * `--follow-symlinks` a link is read as what it leads to in the commit.
 */
export async function objects(names: readonly string[], cwd: string, ...options: readonly '--follow-symlinks'[]): Promise<(StoredObject | null)[] | Failed> {
  if (names.length === 0) return [];
  if (names.some((name) => /[\r\n]/.test(name))) return { failed: 'the name of what it was to read holds a line break' };
  const run = await git(['cat-file', '--batch', ...options], cwd, ANSWER_MS, names.map((name) => `${name}\n`).join(''), 'latin1');
  return run.code === 0 ? parseObjects(names, run.stdout) : failedAs(run);
}

/**
 * The commit `git blame --porcelain` names for each line it was asked
 * about, by the line's number.
 *
 * It has a group for each line: a header, fields that repeat the commit's
 * words, and the line itself behind a tab. Only a group's first line is a
 * header, and only LF ends one: a subject, a name or a row may hold any
 * other character that ends a line elsewhere, with text after it that reads
 * as a header.
 */
export function parseBlame(output: string): Map<number, string> | Failed {
  const found = new Map<number, string>();
  let first = true;
  for (const line of output.split('\n').slice(0, -1)) {
    if (first) {
      // mutation-equivalent next-line ArrayDeclaration `[]` -> `["Stryker was here"]`: the first place is the one that is passed over
      const [, sha, number] = /^([0-9a-f]{40,64}) [0-9]+ ([0-9]+)/.exec(line) ?? [];
      if (sha === undefined) return { failed: 'git blame gave an answer that cannot be read' };
      found.set(Number(number), sha);
    }
    first = line.startsWith('\t');
  }
  return found;
}

/** The most lines one start of git is asked to blame: Windows takes 32,767 characters of a command line. */
const LINES_AT_ONCE = 500;

/**
 * The commit that last changed each of some lines of a file, as of a
 * commit, by the line's number as git counts lines: by LF alone.
 *
 * It says where the commit that wrote a ruling is looked for, so nothing the
 * checkout configures may move a line to another commit (ADR-0006).
 * `blame.ignoreRevsFile` passes a listed commit's lines to the commits
 * before it; a textconv filter, configured in the checkout and named for
 * the file in `.git/info/attributes`, can make a widened row read as the
 * row a person signed, and blame follows it unless told not to. Measured
 * with Git for Windows 2.56.0, both credited an unsigned commit's widened
 * ruling to the signed commit before it. The option empties the list the
 * configuration made, as `-c blame.ignoreRevsFile=` does not: git keeps the
 * configured names sorted, so the empty one that is to clear the list is
 * read before the names it was to clear.
 */
export async function blameLines(ref: string, path: string, lines: readonly number[], cwd: string): Promise<Map<number, string> | Failed> {
  const found = new Map<number, string>();
  for (let at = 0; at < lines.length; at += LINES_AT_ONCE) {
    const ranges = lines.slice(at, at + LINES_AT_ONCE).flatMap((line) => ['-L', `${line},${line}`]);
    const run = await git(['blame', '--porcelain', '--no-ignore-revs-file', '--no-textconv', ...ranges, ref, '--', path], cwd);
    const named = run.code === 0 ? parseBlame(run.stdout) : failedAs(run);
    if ('failed' in named) return named;
    for (const [line, sha] of named) found.set(line, sha);
  }
  return found;
}

/**
 * Whether a commit, as git stores it, carries a signature: a header line of
 * that name, before the first empty line, and no text in a message or in
 * another header. It says nothing of whose, and costs no process.
 */
export function carriesSignature(commit: string): boolean {
  return commit
    .slice(0, commit.indexOf('\n\n') + 1)
    .split('\n')
    .some((line) => line.startsWith('gpgsig ') || line.startsWith('gpgsig-sha256 '));
}

/**
 * A good signature names its allowed signer's principal, and has the tree,
 * the parents and the message of the text it signs; any other has none.
 */
export type Signature =
  | { readonly good: true; readonly principal: string; readonly detail: string; readonly tree: string; readonly parents: readonly string[]; readonly message: string }
  | { readonly good: false; readonly principal: null; readonly detail: string };

/**
 * The program git verifies each kind of signature with, as git names it
 * where nothing is configured (git-config(1), gpg.program and
 * gpg.<format>.program), set on the command line, which git reads after
 * every configuration file. git runs the program a signature's own kind
 * names, whatever `gpg.format` says, and believes what the program prints:
 * measured with Git for Windows 2.56.0, a script configured in the
 * checkout as `gpg.ssh.program`, or as `gpg.program` for a commit carrying
 * an OpenPGP block, printed a good signature by the agent's principal and
 * git exited 0 (ADR-0006). The program is the one on PATH, as git finds
 * it; a host whose PATH the agent can change is outside what this guards.
 */
const SIGNATURE_PROGRAMS: readonly string[] = ['-c', 'gpg.ssh.program=ssh-keygen', '-c', 'gpg.program=gpg', '-c', 'gpg.x509.program=gpgsm'];

/**
 * What `git verify-commit --raw --verbose` said of a commit: on stderr what
 * the signature's program printed, and on stdout the text the signature
 * covers. The names, the message and the user id of a key in them are
 * another's words, so each is split at LF alone, as git ends a line, and
 * nothing is read in the middle of one.
 */
export function signatureOf(run: Run): Signature {
  const refused = (detail: string): Signature => ({ good: false, principal: null, detail });
  const lines = run.stderr.split('\n');
  // gpg and gpgsm begin every line of their status so, and ssh-keygen none.
  // Either names the user id of the key, which its maker writes: one that
  // read as ssh-keygen's words, by a key nobody lists, counted.
  if (lines.some((line) => line.startsWith('[GNUPG:] '))) return refused('it is signed with OpenPGP or X.509, where only an SSH signature counts');
  const principal = lines.map((line) => /^Good "git" signature for (\S+)/.exec(line)?.[1]).find((name) => name !== undefined);
  if (run.code !== 0 || principal === undefined) {
    const first = run.stderr.trim().split('\n')[0]!;
    // git checks the signature of a key no allowed signer lists all the
    // same, and says it is good, with the key and no principal; the cause,
    // "No principal matched.", comes after. Kept to the first line, the
    // reason read as a signature that counts (round 29's evaluation). A key
    // a signer lists is named with its principal, "for" and not "with".
    const key = /^Good "git" signature with (.+?)\s*$/.exec(first)?.[1];
    return refused(key === undefined ? first : `it is signed with ${key}, which no allowed signer is`);
  }
  // A commit is its tree, its parents and its author, in this order. git
  // reads one with another header between them as a commit of no parents,
  // and still finds its signature good.
  const signed = /^tree ([0-9a-f]{40,64})\n((?:parent [0-9a-f]{40,64}\n)*)author /.exec(run.stdout);
  if (signed === null) return refused('its signed text does not begin with its tree and its parents');
  // A header's own empty line is written with a space, so the first one
  // without ends the headers.
  const message = run.stdout.split('\n\n').slice(1).join('\n\n');
  return { good: true, principal, detail: '', tree: signed[1]!, parents: signed[2]!.match(/[0-9a-f]{40,64}/g) ?? [], message };
}

/**
 * Whether a commit carries a good SSH signature by a principal in the given
 * allowed-signers file. The file is passed in, never read from the commit's
 * own tree: a round cannot vouch for itself (ADR-0006).
 */
export async function verifyCommit(sha: string, allowedSignersFile: string, cwd: string): Promise<Signature> {
  return signatureOf(
    await git([...SIGNATURE_PROGRAMS, '-c', `gpg.ssh.allowedSignersFile=${allowedSignersFile}`, '-c', 'gpg.format=ssh', 'verify-commit', '--raw', '--verbose', sha], cwd),
  );
}

/**
 * Adds a detached worktree at `path`, with the files of `rev` in it or
 * empty. An empty one writes no index and runs no `post-checkout` hook,
 * where a checkout under a `GIT_INDEX_FILE` of the caller's writes that one
 * (measured with Git for Windows 2.56.1).
 *
 * git reads its record of every other worktree first, and dies on one that
 * another git is just making or removing, as where two audits of a repository
 * run at once. It dies too where the other git took the last record away, and
 * the empty directory of records with it, just before this one made its own.
 * It then names a record under `/worktrees/`, in any language, and is asked
 * again: a record that is broken stays so, and is answered as it is.
 *
 * It fails so before it writes anything at `path`, and is asked again only
 * while no `.git` stands there. Where one does, git made the worktree and
 * failed after, as where a `post-checkout` hook fails: asked again it would
 * say that the path exists, and not why it failed. Where the checkout itself
 * fails, git takes back what it made, so one that names such a path is tried
 * again too, and costs the tries.
 */
// mutation-equivalent next-line StringLiteral `'files'` -> `""`: it is compared with 'empty' alone
export async function addWorktree(path: string, rev: string, cwd: string, files: 'files' | 'empty' = 'files'): Promise<void> {
  const args = ['worktree', 'add', '--detach', '--force', ...(files === 'empty' ? ['--no-checkout'] : []), path, rev];
  let run = await git(args, cwd, WORK_MS);
  for (const wait of new Array<number>(10).fill(100)) {
    if (run.code === 0 || !run.stderr.includes('/worktrees/') || holdsGit(resolve(cwd, path))) break;
    await new Promise((done) => setTimeout(done, wait));
    run = await git(args, cwd, WORK_MS);
  }
  if (run.code !== 0) throw new GitError(`git worktree add failed: ${run.stderr.trim()}`);
}

/** The mode git gives a symbolic link in a tree. */
const LINK = '120000';

/** What `git ls-tree -z` answers for a commit, read from the top and with no pattern in a path: the mode and the path of each entry. */
async function entriesAt(commit: string, args: readonly string[], cwd: string): Promise<{ readonly mode: string; readonly path: string }[]> {
  const run = await git(['--literal-pathspecs', 'ls-tree', '-z', '--full-tree', ...args], cwd);
  if (run.code !== 0) throw new GitError(`git could not list the files of ${commit}: ${failedAs(run).failed}`);
  // mutation-equivalent next-line MethodExpression `run.stdout.split('\0').filter((entry) => entry !== '')` -> `run.stdout.split('\0')`: the empty text after the last NUL is no link and stands under no directory
  // mutation-equivalent next-line ConditionalExpression `entry !== ''` -> `true`: the empty text after the last NUL is no link and stands under no directory
  // mutation-equivalent next-line StringLiteral `''` -> `"Stryker was here!"`: the empty text after the last NUL is no link and stands under no directory
  return run.stdout.split('\0').filter((entry) => entry !== '').map((entry) => ({ mode: entry.slice(0, LINK.length), path: entry.slice(entry.indexOf(String.fromCharCode(9)) + 1) }));
}

/**
 * Those of the directories that a commit holds files in; or `null` where a
 * symbolic link stands in one or on the way to it, so that a file read there
 * is at another path of the commit. ls-tree follows no link, and lists
 * nothing under one.
 */
export async function directoriesAt(commit: string, directories: readonly string[], cwd: string): Promise<string[] | null> {
  const ways = directories.flatMap((directory) => directory.split('/').map((_, index, parts) => parts.slice(0, index + 1).join('/')));
  const [held, above] = await Promise.all([entriesAt(commit, ['-r', commit, '--', ...directories], cwd), entriesAt(commit, [commit, '--', ...ways], cwd)]);
  if ([...held, ...above].some(({ mode }) => mode === LINK)) return null;
  return directories.filter((directory) => held.some(({ path }) => path.startsWith(`${directory}/`)));
}

/**
 * Writes the files a commit holds at these paths into the empty temporary
 * worktree at `directory`, in the environment of what runs there, and with
 * none of the repository's hooks: git runs `post-checkout` for a checkout of
 * paths too.
 */
export async function fillWorktree(directory: string, commit: string, paths: readonly string[]): Promise<void> {
  const args = ['-c', `core.hooksPath=${NOWHERE}`, '--literal-pathspecs', 'checkout', commit, '--', ...paths];
  const run = await git(args, directory, WORK_MS, null, 'utf8', sandboxEnvironment(process.env));
  if (run.code !== 0) throw new GitError(`git checkout failed in a temporary worktree: ${run.stderr.trim()}`);
}

/**
 * Has git remove the worktree at `path`, and no other, with its record of it,
 * and answers whether git did. Git deletes what it can of the worktree's
 * directory and forgets the worktree even when it cannot delete it all. It
 * refuses a worktree whose directory has lost its `.git` file, and removes
 * its record of one whose directory is gone, found by the path it was added
 * at: `git worktree prune` would also forget every other worktree git has
 * lost track of, the person's among them.
 */
export async function removeWorktree(path: string, cwd: string): Promise<boolean> {
  // The sandbox asks again when this answers false, and git, asked again
  // about a worktree it has forgotten, changes nothing: the mutant that
  // always answers false is equivalent.
  return (await git(['worktree', 'remove', '--force', path], cwd, WORK_MS)).code === 0;
}

/**
 * git's settings for signing a commit, as git reads them here, the
 * person's global ones among them: whether it signs every commit, the
 * format, and the key `user.signingkey` names, a path or `key::` and the
 * key itself (git-config(1), commit.gpgSign and user.signingKey).
 */
export async function signingConfig(cwd: string): Promise<{ readonly every: boolean; readonly format: string | null; readonly key: string | null }> {
  const [every, format, key] = await Promise.all([
    value(['config', '--type=bool', '--get', 'commit.gpgsign'], cwd),
    value(['config', '--get', 'gpg.format'], cwd),
    value(['config', '--get', 'user.signingkey'], cwd),
  ]);
  return { every: every === 'true', format, key };
}
