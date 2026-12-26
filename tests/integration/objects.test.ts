import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { blameLines, git as runGit, objects } from '../../src/git.js';
import { cleanup, repository, temp } from './helpers.js';

afterAll(cleanup);

/** What git says where it is asked in no repository. */
const NO_REPOSITORY = { failed: expect.stringMatching(/^fatal: not a git repository/) };

describe('what git holds, read as it was committed (ADR-0006)', () => {
  it('reads files, trees and commits by their names in one start of git, and none for what is not there', async () => {
    const repo = repository({ 'a b.txt': 'one\r\ntwo\r\n\nHEAD:./missing.txt missing\n', 'æ.txt': 'æ 臺灣', 'empty.txt': '', 'dir/c.txt': 'c\n' });
    const [file, umlaut, empty, missing, last, unknown] = (await objects(['HEAD:./a b.txt', 'HEAD:./æ.txt', 'HEAD:./empty.txt', 'HEAD:./missing.txt', 'HEAD:./dir/c.txt', '0'.repeat(40)], repo.root)) as never[];
    expect([file, umlaut, empty, missing, last, unknown]).toEqual([
      { type: 'blob', text: 'one\r\ntwo\r\n\nHEAD:./missing.txt missing\n' },
      { type: 'blob', text: 'æ 臺灣' },
      { type: 'blob', text: '' },
      null,
      { type: 'blob', text: 'c\n' },
      null,
    ]);
    expect(await objects(['HEAD', 'HEAD:./dir'], repo.root)).toEqual([{ type: 'commit', text: `${repo.git('cat-file', 'commit', 'HEAD')}\n` }, expect.objectContaining({ type: 'tree' })]);
    // Read from the directory it is started in.
    expect(await objects(['HEAD:./c.txt', 'HEAD:./a b.txt'], join(repo.root, 'dir'))).toEqual([{ type: 'blob', text: 'c\n' }, null]);
    expect(await objects([], temp())).toEqual([]);
    expect(await objects(['HEAD'], temp())).toEqual(NO_REPOSITORY);
  });

  it('asks for no name that git would read as another', async () => {
    const repo = repository({ 'a.txt': 'a\n' });
    // git leaves the carriage return out, and would answer with a.txt.
    expect((await runGit(['cat-file', '--batch'], repo.root, 60_000, 'HEAD:a.txt\r\n')).stdout).toMatch(/ blob 2\na\n/);
    for (const name of ['HEAD:./a.txt\r', 'HEAD:./a.txt\nHEAD:./a.txt']) expect(await objects(['HEAD', name], repo.root)).toEqual({ failed: 'the name of what it was to read holds a line break' });
  });

  it('reads the entry a tree has, a link by where it leads and a submodule as nothing the repository holds', async () => {
    const repo = repository({ 'a.txt': 'a\n' });
    const blob = repo.git('rev-parse', 'HEAD:a.txt');
    repo.git('update-index', '--add', '--cacheinfo', `120000,${blob},link`, '--cacheinfo', `160000,${'1'.repeat(40)},module`);
    const tree = repo.git('write-tree');
    expect(await objects([`${tree}:./module`, `${tree}:./link`, `${tree}:./a.txt`], repo.root)).toEqual([null, { type: 'blob', text: 'a\n' }, { type: 'blob', text: 'a\n' }]);
  });
});

describe('the commit that last changed a line, as of a commit', () => {
  it('is named for each line asked about, whatever the work tree holds, and for as many as there are', async () => {
    const lines = Array.from({ length: 1_200 }, (_, index) => `line ${index + 1}`);
    const repo = repository({ 'a b.txt': `${lines.join('\n')}\n` });
    const first = repo.git('rev-parse', 'HEAD');
    lines[599] = 'changed';
    repo.write('a b.txt', `${lines.join('\n')}\n`);
    const second = repo.commit('second');
    repo.write('a b.txt', 'only on disk\n');
    // Every other line, so that git has a range for each: 501 and more.
    const asked = lines.map((_, index) => index + 1).filter((line) => line % 2 === 0);
    expect(await blameLines('HEAD', 'a b.txt', asked, repo.root)).toEqual(new Map(asked.map((line) => [line, line === 600 ? second : first])));
    expect(await blameLines(first, 'a b.txt', [600, 1], repo.root)).toEqual(new Map([[600, first], [1, first]]));
    expect(await blameLines('HEAD', 'a b.txt', [], repo.root)).toEqual(new Map());
  });

  it('is counted by LF alone, and read from no text of a commit that reads as an answer', async () => {
    const forged = `${'f'.repeat(40)} 1 2 1`;
    const CR = String.fromCharCode(13);
    const repo = repository({ 'a.txt': `one${CR}still one\n` });
    repo.write('a.txt', `one${CR}still one\ntwo${CR}${forged}\n`);
    const second = repo.git('-c', `user.name=a${CR}${forged}`, 'commit', '-q', '-a', '-m', `s${CR}${forged}`, '-m', forged) + repo.git('rev-parse', 'HEAD');
    expect(await blameLines('HEAD', 'a.txt', [2], repo.root)).toEqual(new Map([[2, second]]));
  });

  it('is a failure in git\'s own words where git names none', async () => {
    const repo = repository({ 'a.txt': 'one\n' });
    expect(await blameLines('HEAD', 'a.txt', [1, 9], repo.root)).toEqual({ failed: 'fatal: file a.txt has only 1 line' });
    expect(await blameLines('HEAD', 'missing.txt', [1], repo.root)).toEqual({ failed: expect.stringMatching(/^fatal: .*missing\.txt/) });
    expect(await blameLines('HEAD', 'a.txt', [1], temp())).toEqual(NO_REPOSITORY);
    // One of the starts failing is the whole answer failing.
    expect(await blameLines('HEAD', 'a.txt', [...Array.from({ length: 500 }, () => 1), 9], repo.root)).toMatchObject({ failed: expect.any(String) });
  });
});
