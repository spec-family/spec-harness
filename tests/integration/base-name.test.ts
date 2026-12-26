/**
 * What the base's name names. git reads a name as a tag before a branch, and
 * a round can push a tag, so a name that is that of refs at two commits is
 * refused, and so is one of a ref that leads to no commit, and the audit goes
 * on by the commit once it is read.
 */

import { afterAll, describe, expect, it } from 'vitest';

import type { Finding } from '../../src/types.js';
import { brief, BRIEF_FILE, cleanup, cli, cloned, git, ignoresCase, parsed, repository, temp, type Repository } from './helpers.js';

afterAll(cleanup);

const BRANCH = 'brief/001-rotate';

interface Audited {
  readonly code: number;
  readonly loosened: number;
  readonly stderr: string;
}

/** An audit, with how many changes of the brief's scope it found: the round loosened it, so a run that measures the round from main says so. */
async function audited(cwd: string, more: readonly string[], base: readonly string[]): Promise<Audited> {
  const run = await cli(['audit', '--if-round', ...base, '--format', 'json', ...more], cwd);
  const findings = run.stdout === '' ? [] : parsed<{ findings: Finding[] }>(run).findings;
  return { code: run.code, stderr: run.stderr, loosened: findings.filter(({ rule }) => rule === 'archive/scope-changed').length };
}

const MEASURED: Audited = { code: 1, stderr: '', loosened: 2 };

describe('the name of the base', () => {
  /** The round's brief loosened in one commit, for a tag to name, and the protected file changed in the next. */
  function loosened(config: Record<string, unknown> = {}): { readonly repo: Repository; readonly at: string } {
    const repo = cloned(repository({ [BRIEF_FILE]: brief({ affected: ['src/**'], protected: ['db/**'] }), 'db/schema.sql': 'table;\n' }, config));
    repo.git('checkout', '-q', '-b', BRANCH);
    repo.write(BRIEF_FILE, brief({ affected: ['src/**', 'db/**'], protected: ['none/**'] }));
    const at = repo.commit('the brief');
    repo.write('db/schema.sql', 'the round\n');
    repo.commit('the round');
    return { repo, at };
  }

  it('is refused where a tag of the same name leads elsewhere, whatever may be left unmeasured', async () => {
    const { repo, at } = loosened();
    const main = repo.git('rev-parse', 'main');
    const twice = (name: string, tag: string, of: string): string =>
      `spec-harness: git reads "${name}" as ${at.slice(0, 12)}, and it is the name of ${of}, ${main.slice(0, 12)}, and of refs/tags/${tag}, ${at.slice(0, 12)}: write in full the ref that is meant\n`;
    repo.git('tag', '-a', '-m', 'n', 'origin/main', at);
    const byName = ['--base', 'origin/main'];
    for (const more of [[], ['--allow-unmeasured']]) {
      expect(await audited(repo.root, more, byName)).toEqual({ code: 2, loosened: 0, stderr: twice('origin/main', 'origin/main', 'refs/remotes/origin/main') });
    }
    // Written in full it is main's, and so it is where the tag names the same commit.
    expect(await audited(repo.root, [], ['--base', 'refs/remotes/origin/main'])).toEqual(MEASURED);
    repo.git('tag', '-f', '-a', '-m', 'n', 'origin/main', main);
    expect(await audited(repo.root, [], byName)).toEqual(MEASURED);
    // The name the configuration gives is a branch's, which CI holds as the remote's alone.
    repo.git('tag', 'main', at);
    repo.git('branch', '-q', '-D', 'main');
    expect(await audited(repo.root, ['--allow-unmeasured'], [])).toEqual({ code: 2, loosened: 0, stderr: twice('main', 'main', 'refs/remotes/origin/main') });
  });

  it('is refused where a branch here is called by the name of the remote\'s, and leads elsewhere', async () => {
    const { repo, at } = loosened();
    const main = repo.git('rev-parse', 'main');
    repo.git('branch', 'origin/main', at);
    expect(await audited(repo.root, ['--allow-unmeasured'], ['--base', 'origin/main'])).toEqual({
      code: 2,
      loosened: 0,
      stderr: `spec-harness: git reads "origin/main" as ${at.slice(0, 12)}, and it is the name of refs/heads/origin/main, ${at.slice(0, 12)}, and of refs/remotes/origin/main, ${main.slice(0, 12)}: write in full the ref that is meant\n`,
    });
  });

  it.each([
    ['a file\'s content', 'HEAD:db/schema.sql'],
    ['a directory', 'HEAD:db'],
  ])('is refused where a tag of the same name leads to %s, whatever may be left unmeasured', async (_, object) => {
    const { repo } = loosened();
    const [main, other] = [repo.git('rev-parse', 'main'), repo.git('rev-parse', object)];
    const none = (name: string, of: string): Audited => ({ code: 2, loosened: 0, stderr: `spec-harness: git reads "${name}" as no commit, and it is the name of ${of}: write in full a ref that leads to a commit\n` });
    const tagged = `refs/tags/origin/main, ${other.slice(0, 12)}`;
    repo.git('tag', '-a', '-m', 'n', 'origin/main', other);
    for (const more of [[], ['--allow-unmeasured']]) {
      expect(await audited(repo.root, more, ['--base', 'origin/main'])).toEqual(none('origin/main', `refs/remotes/origin/main, ${main.slice(0, 12)}, and of ${tagged}`));
    }
    expect(await audited(repo.root, ['--allow-unmeasured'], ['--base', 'refs/tags/origin/main'])).toEqual(none('refs/tags/origin/main', tagged));
    expect(await audited(repo.root, [], ['--base', 'refs/remotes/origin/main'])).toEqual(MEASURED);
    // The name the configuration gives, which CI holds as the remote's alone.
    repo.git('branch', '-q', '-D', 'main');
    expect(await audited(repo.root, [], [])).toEqual(MEASURED);
    repo.git('tag', 'main', other);
    expect(await audited(repo.root, ['--allow-unmeasured'], [])).toEqual(none('main', `refs/remotes/origin/main, ${main.slice(0, 12)}, and of refs/tags/main, ${other.slice(0, 12)}`));
  });

  it('is the one ref that a name in full is, whatever tag is called by that whole name', async () => {
    const { repo, at } = loosened();
    for (const name of ['refs/heads/main', 'heads/main', 'refs/remotes/origin/main', 'remotes/origin/main']) {
      repo.git('update-ref', `refs/tags/${name}`, at);
      expect(await audited(repo.root, [], ['--base', name]), name).toEqual(MEASURED);
    }
  });

  it('is unmeasured, and no name to refuse, where no ref has it, as where it was not fetched', async () => {
    const { repo } = loosened();
    const run = await cli(['audit', '--if-round', '--base', 'origin/later', '--format', 'json'], repo.root);
    expect({ code: run.code, stderr: run.stderr }).toEqual({ code: 1, stderr: '' });
    const { findings } = parsed<{ findings: Finding[] }>(run);
    expect(findings.filter(({ rule }) => rule === 'unmeasured').map(({ severity, message }) => [severity, message])).toEqual([['error', expect.stringContaining('"origin/later" names no commit')]]);
    expect((await audited(repo.root, ['--allow-unmeasured'], ['--base', 'origin/later'])).stderr).toBe('');
  });

  it('is the branch\'s here where a branch of the remote\'s with that name is ahead or behind', async () => {
    const { repo } = loosened();
    repo.git('checkout', '-q', 'main');
    repo.write('later.txt', 'later\n');
    repo.commit('main goes on');
    repo.git('checkout', '-q', BRANCH);
    expect(await audited(repo.root, [], [])).toEqual(MEASURED);
  });

  // A tag kept as a file is found by a name of another case only where file
  // names ignore case, as on Windows and macOS; elsewhere there is nothing to
  // refuse, and the test does not run.
  it.runIf(ignoresCase(temp())).each(['Origin/Main', 'origin/MAIN'])('is refused where git reads a tag spelled %s for it, fetched as a CI checkout fetches', async (tag) => {
    const { repo, at } = loosened();
    repo.git('tag', tag, at);
    const checkout = temp();
    git(checkout, 'init', '-q');
    git(checkout, 'remote', 'add', 'origin', repo.root);
    git(checkout, 'fetch', '-q', '--prune', 'origin', '+refs/heads/*:refs/remotes/origin/*', '+refs/tags/*:refs/tags/*');
    git(checkout, 'checkout', '-q', '-B', BRANCH, `refs/remotes/origin/${BRANCH}`);
    const run = await audited(checkout, [], ['--base', 'origin/main']);
    expect(run.stderr).toMatch(/^spec-harness: git reads "origin\/main" as [0-9a-f]{12}, and it is the name of refs\/remotes\/origin\/main, [0-9a-f]{12}: write in full the ref that is meant\n$/);
    expect(run.code).toBe(2);
  });

  it('is no matter to a commit named otherwise than by a ref', async () => {
    const { repo } = loosened();
    repo.git('tag', 'v1', 'HEAD');
    for (const base of [repo.git('rev-parse', 'main'), 'HEAD~2']) expect(await audited(repo.root, [], ['--base', base]), base).toEqual(MEASURED);
  });
});
