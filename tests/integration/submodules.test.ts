/**
 * A submodule's pointer that moved (ADR-0006, amended 2026-12-24).
 *
 * `.gitmodules` is a file of the work tree, which the round writes, and
 * `ignore = all` in it has git leave a moved pointer out of a diff and of a
 * status. So the harness says itself which submodules it reads: every one.
 * A test puts the pointer into the index by its name, as `git add` leaves it
 * out under that setting.
 */

import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { changes } from '../../src/git.js';
import { brief, BRIEF_FILE, cleanup, cli, git, repository, type Repository } from './helpers.js';

afterAll(cleanup);

const HIDDEN = '[submodule "lib"]\n\tpath = src/db/lib\n\turl = ../lib\n\tignore = all\n';

/** Has the index name the commit `digit` repeated for the submodule under the protected directory. */
function point(repo: Repository, digit: string): void {
  repo.git('update-index', '--add', '--cacheinfo', `160000,${digit.repeat(40)},src/db/lib`);
}

/** A round on its branch, in a repository whose base has the submodule. */
function round(): Repository {
  const repo = repository({ [BRIEF_FILE]: brief({ affected: ['src/auth/**'], protected: ['src/db/**'] }), '.gitmodules': HIDDEN }, { turnReport: true });
  point(repo, '1');
  repo.git('commit', '-q', '-m', 'the submodule');
  repo.git('checkout', '-q', '-b', 'brief/001-rotate');
  return repo;
}

const REFUSED = 'brief 001 does not empower this round to change src/db/lib (protectedFiles: src/db/**)';

describe("a submodule's pointer that moved, where .gitmodules has git ignore it", () => {
  it('is refused in a commit', async () => {
    const repo = round();
    point(repo, '2');
    const run = await cli(['hook', 'git'], repo.root);
    expect(run.code).toBe(1);
    expect(run.stderr).toContain(`refused  ${REFUSED}\n`);
  });

  it('is reported as a turn ends, before it is staged', async () => {
    const repo = round();
    // The commit checked out is another than the index names.
    git(repo.root, 'init', '-q', 'src/db/lib');
    git(join(repo.root, 'src/db/lib'), 'commit', '-q', '--allow-empty', '-m', 'one');
    const run = await cli(['hook', 'claude'], repo.root, { stdin: JSON.stringify({ session_id: 's', cwd: repo.root, hook_event_name: 'Stop' }), env: { CLAUDE_PROJECT_DIR: repo.root } });
    expect(run.stdout).toContain(REFUSED);
  });

  it('is one of the changes between two commits', async () => {
    const repo = round();
    point(repo, '2');
    repo.git('commit', '-q', '-m', 'moved');
    expect(await changes('main', 'HEAD', repo.root)).toEqual([{ status: 'M', path: 'src/db/lib' }]);
  });
});
