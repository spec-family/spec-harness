/**
 * What the harness makes of what git answers (src/git.ts): the words it hands
 * on where git fails, how often it asks again, and which files of a commit a
 * directory names. Where the real git cannot be led to an answer on every
 * system, one stands in for it.
 */

import { chmodSync, existsSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, describe, expect, it, vi } from 'vitest';

import { addWorktree, blameLines, currentBranch, directoriesAt, fillWorktree, GitError, objects, refsNamed, whyNoTree } from '../../src/git.js';
import { openWorkspace } from '../../src/workspace.js';
import { whileGitSays, type Said } from './git-stand-in.js';
import { cleanup, repository, temp, type Repository } from './helpers.js';

vi.mock('node:child_process', async (importOriginal) => (await import('./git-stand-in.js')).withStandIn(await importOriginal()));

afterAll(cleanup);

/** What `work` comes to where git answers every line so. */
const where = async <T>(said: Said, work: () => Promise<T>): Promise<T> => (await whileGitSays(() => said, work)).result;

describe('a git that fails', () => {
  it('is told by the first line it says that holds a word, without the space around it', async () => {
    const read = (stderr: string) => where({ code: 128, stderr }, () => objects(['HEAD:a'], '.'));
    expect(await read('\n  \n\tfatal: no such luck \r\nfatal: more\n')).toEqual({ failed: 'fatal: no such luck' });
    expect(await read(' \n')).toEqual({ failed: 'git failed and said nothing' });
  });

  it('is told, for a directory it names no work tree at, with the command it gives, and with none where it gives none', async () => {
    const why = (...lines: string[]) => where({ code: 128, stderr: `${lines.join('\n')}\n` }, () => whyNoTree('.'));
    const DUBIOUS = "fatal: detected dubious ownership in repository at '/r'";
    const COMMAND = 'git config --global --add safe.directory /r';
    const both = `${DUBIOUS}; for a repository its owner trusts, git gives the command: ${COMMAND}`;
    for (const indent of ['\t', '', '    ']) expect(await why(DUBIOUS, 'To add an exception for this directory, call:', '', `${indent}${COMMAND}`), JSON.stringify(indent)).toBe(both);
    expect(await why('fatal: not a git repository')).toBe('fatal: not a git repository');
    // A command that is only spoken of is no line to run.
    expect(await why(DUBIOUS, `see what ${COMMAND} does`)).toBe(DUBIOUS);
  });

  it('is no detached head but where it says nothing', async () => {
    expect(await where({ code: 1, stderr: '\n' }, () => currentBranch('.'))).toBeNull();
    await expect(where({ code: 1, stderr: 'fatal: broken\n' }, () => currentBranch('/r'))).rejects.toThrow(new GitError('git could not say which branch /r is on: fatal: broken'));
  });

  it('names no ref', async () => {
    expect(await where({ code: 128 }, () => refsNamed(['refs/heads/main'], '.'))).toEqual([]);
  });

  it('has the .git at the top of a work tree read as the common directory, where it names the branch there and not that', async () => {
    const COMMON = 'rev-parse --path-format=absolute --git-common-dir';
    const repo = repository({ 'src/a.ts': 'a\n' });
    const silent = { write: () => true };
    // Opened from below its top, a work tree is asked the two again from there.
    const { result, asked } = await whileGitSays(
      (line) => (line === COMMON ? { code: 128, stderr: 'fatal: Out of memory, malloc failed\n' } : undefined),
      () => openWorkspace({ root: join(repo.root, 'src') }, { stdout: silent, stderr: silent, cwd: repo.root, env: {} }),
    );
    expect(asked).toContain(COMMON);
    expect(result).toMatchObject({ branch: 'main', commonDir: `${repo.root.split('\\').join('/')}/.git` });
  });
});

describe('the lines git is asked to blame', () => {
  it('are each asked about once, in commands that Windows takes, however many there are', async () => {
    const lines = Array.from({ length: 4_000 }, (_, index) => index + 1);
    const shaOf = (line: number): string => String(line).padStart(40, '0');
    const askedOf = (command: string): number[] => [...command.matchAll(/ -L (\d+),\1(?= )/g)].map(([, line]) => Number(line));
    const { result, asked } = await whileGitSays(
      (command) => ({ stdout: askedOf(command).map((line) => `${shaOf(line)} ${line} ${line} 1\n\ttext\n`).join('') }),
      () => blameLines('HEAD', 'brief.md', lines, '.'),
    );
    expect(result).toEqual(new Map(lines.map((line) => [line, shaOf(line)])));
    expect(asked.flatMap(askedOf)).toEqual(lines);
    expect(Math.max(...asked.map((command) => command.length))).toBeLessThan(32_767);
  });
});

describe('a worktree that git does not add', () => {
  // Into an empty directory that is there, as the sandbox adds one.
  const add = () => addWorktree(temp(), 'HEAD', temp());
  const HALF_MADE = 'fatal: failed to read .git/worktrees/other/commondir: No error';
  const TAKEN_AWAY = "fatal: could not create directory of '.git/worktrees/w': No such file or directory";

  it.each([
    ['is making or removing its record', HALF_MADE],
    ['took the directory of records away', TAKEN_AWAY],
  ])('is asked for again where another git %s, up to ten times, and then given up in its words', async (_, message) => {
    let asked = 0;
    const heldUp = (times: number) => (): Said => ((asked += 1), asked > times ? {} : { code: 128, stderr: `${message}\n` });
    await whileGitSays(heldUp(1), add);
    expect(asked).toBe(2);
    asked = 0;
    await expect(whileGitSays(heldUp(20), add)).rejects.toThrow(new GitError(`git worktree add failed: ${message}`));
    expect(asked).toBe(11);
  });

  it('is asked for once where it fails and names no record, and where it is added, whatever git says beside that', async () => {
    let asked = 0;
    const once = (said: Said) => whileGitSays(() => ((asked += 1), said), add);
    await expect(once({ code: 128, stderr: "fatal: 'w' already exists\n" })).rejects.toThrow(new GitError("git worktree add failed: fatal: 'w' already exists"));
    expect(asked).toBe(1);
    await once({ code: 0, stderr: `warning: ${HALF_MADE}\n` });
    expect(asked).toBe(2);
  });

  it('is told in the words of the hook that failed once it was made, though they name its record', async () => {
    const repo = repository({ 'a.txt': 'a\n' });
    repo.write('.git/hooks/post-checkout', '#!/bin/sh\necho "no tool here, in $(git rev-parse --absolute-git-dir)" >&2\nexit 1\n');
    chmodSync(join(repo.root, '.git', 'hooks', 'post-checkout'), 0o755);
    // Its path is read from the directory git runs in, which is not the test's.
    await expect(addWorktree('w', 'HEAD', repo.root)).rejects.toThrow(/^git worktree add failed: [^]*no tool here, in .*\/worktrees\/w$/);
  });
});

describe('the directories a commit holds files in', () => {
  /** Commits a symbolic link, which not every Windows account can make on disk. */
  const link = (repo: Repository, path: string, to: string): void => {
    repo.write('target.txt', to);
    const blob = repo.git('hash-object', '-w', 'target.txt');
    repo.git('update-index', '--add', '--cacheinfo', `120000,${blob},${path}`);
    repo.git('commit', '-q', '-m', `Link ${path}`);
  };
  const at = (repo: Repository, ...directories: string[]) => directoriesAt('HEAD', directories, repo.root);

  it('are those of the ones asked for that hold one, at any depth', async () => {
    const repo = repository({ 'docs/briefs/001.md': 'a\n', 'docs/briefs-old/002.md': 'b\n', 'docs/file': 'c\n' });
    expect(await at(repo, 'docs/briefs', 'docs/archive', 'docs/brief', 'docs/file')).toEqual(['docs/briefs']);
    expect(await at(repo, 'docs')).toEqual(['docs']);
    expect(await at(repo, 'gone')).toEqual([]);
  });

  it.each([
    ['is one', 'docs/plans/briefs'],
    ['is reached through one', 'docs/plans'],
    ['is reached through one at the top', 'docs'],
    ['holds one', 'docs/plans/briefs/linked.md'],
  ])('are not told where a directory %s', async (_, path) => {
    const repo = repository({ 'other/001.md': 'a\n' });
    link(repo, path, 'other');
    expect(await at(repo, 'docs/plans/briefs')).toBeNull();
    // Of a directory that no link stands on the way to, they are.
    expect(await at(repo, 'other')).toEqual(['other']);
  });

  it("are an error in git's words where git cannot list the commit", async () => {
    const repo = repository({ 'docs/a.md': 'a\n' });
    const none = '0'.repeat(40);
    await expect(directoriesAt(none, ['docs'], repo.root)).rejects.toThrow(new GitError(`git could not list the files of ${none}: fatal: not a tree object`));
  });
});

describe('an empty worktree', () => {
  it('has the files of the commit that are asked for, and an error of one the commit does not hold', async () => {
    const repo = repository({ 'docs/a.md': 'a\n', 'src/b.ts': 'b\n' });
    const directory = join(temp(), 'w');
    await addWorktree(directory, 'HEAD', repo.root, 'empty');
    await fillWorktree(directory, 'HEAD', ['docs']);
    expect([existsSync(join(directory, 'docs', 'a.md')), existsSync(join(directory, 'src'))]).toEqual([true, false]);
    await expect(fillWorktree(directory, 'HEAD', ['gone'])).rejects.toThrow(new GitError("git checkout failed in a temporary worktree: error: pathspec 'gone' did not match any file(s) known to git"));
  });
});
