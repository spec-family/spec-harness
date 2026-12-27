/**
 * The audit started by a hook of git's own. git gives a hook the names of the
 * repository, the work tree and the index it was started for (githooks(5)),
 * and the audit makes a temporary worktree, where they would name the
 * person's own: what is read there would be the round's brief, and what is
 * checked out there would be written to the index of the commit under way.
 */

import { execFile } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { promisify } from 'node:util';

import { afterAll, describe, expect, it } from 'vitest';

import type { Finding } from '../../src/types.js';
import { BIN, brief, BRIEF_FILE, cleanup, git, repository, temp } from './helpers.js';

afterAll(cleanup);

const HELD = { affected: ['src/**'], protected: ['db/**'] };
const DB = 'db/schema.sql';

describe('an audit started by git, before a commit and before a push', () => {
  it.concurrent.each(['the main work tree', 'a linked one'])('passes an honest round of %s and no other, and leaves its files, its index and its commits as they were', async (where) => {
    const { root } = repository({ [BRIEF_FILE]: brief(HELD), 'src/a.ts': 'a\n', 'src/b.ts': 'a\n', [DB]: 'table;\n' });
    const host = temp();
    git(host, 'init', '-q', '--bare');
    git(root, 'remote', 'add', 'origin', host);
    git(root, 'push', '-q', 'origin', 'main');
    git(root, 'branch', 'brief/001-rotate');
    const tree = where === 'a linked one' ? join(temp(), 'tree') : root;
    if (tree === root) git(root, 'checkout', '-q', 'brief/001-rotate');
    else git(root, 'worktree', 'add', '-q', tree, 'brief/001-rotate');
    const log = join(temp(), 'log');
    mkdirSync(join(root, '.git', 'hooks'), { recursive: true });
    for (const hook of ['pre-commit', 'pre-push']) {
      const path = join(root, '.git', 'hooks', hook);
      // It says what the audit found and lets git go on, whose own answer is what is compared.
      writeFileSync(path, `#!/bin/sh\nnode "${BIN.replaceAll('\\', '/')}" audit --base origin/main --format json > "${log.replaceAll('\\', '/')}" || true\n`);
      chmodSync(path, 0o755);
    }
    const write = (path: string, text: string): void => writeFileSync(join(tree, path), text);
    /** What fails the audit that git started, read once, so that a hook that did not run is not taken for one that did. */
    const failing = async (...args: string[]): Promise<string[]> => {
      const env = { ...process.env, SPEC_BRIEF: '', PATH: `${dirname(process.execPath)}${delimiter}${process.env['PATH'] ?? ''}` };
      await promisify(execFile)('git', args, { cwd: tree, env });
      const { findings } = JSON.parse(readFileSync(log, 'utf8')) as { findings: Finding[] };
      writeFileSync(log, '');
      return findings.filter(({ severity }) => severity === 'error').map(({ rule }) => rule);
    };

    write('src/a.ts', 'the round\n');
    git(tree, 'commit', '-q', '--no-verify', '-a', '-m', 'the round');
    expect(await failing('commit', '-q', '--amend', '-m', 'the round, said better')).toEqual([]);
    expect(git(tree, 'show', '--format=', '--name-status', 'HEAD')).toBe('M\tsrc/a.ts');
    expect(await failing('push', '-q', 'origin', 'HEAD')).toEqual([]);
    expect(git(tree, 'status', '--porcelain')).toBe('');

    // The round allows itself the file, and only the brief on the base says
    // otherwise. A commit of the paths named is made from an index of its own.
    write(BRIEF_FILE, brief({ affected: ['src/**', 'db/**'], protected: ['none/**'] }));
    write(DB, 'the round\n');
    git(tree, 'commit', '-q', '--no-verify', '-a', '-m', 'loosened');
    write('src/a.ts', 'staged\n');
    git(tree, 'add', 'src/a.ts');
    write('src/b.ts', 'the one named\n');
    expect(await failing('commit', '-q', '-m', 'one file', 'src/b.ts')).toEqual(expect.arrayContaining(['archive/protected-file']));
    expect(git(tree, 'show', '--format=', '--name-status', 'HEAD')).toBe('M\tsrc/b.ts');
    expect(git(tree, 'status', '--porcelain')).toBe('M  src/a.ts');
    expect(await failing('push', '-q', 'origin', 'HEAD')).toEqual(expect.arrayContaining(['archive/protected-file']));
    expect(git(tree, 'status', '--porcelain')).toBe('M  src/a.ts');
    expect(git(host, 'for-each-ref', '--format=%(objectname)', 'refs/heads/brief')).toBe(git(tree, 'rev-parse', 'HEAD'));
  });
});
