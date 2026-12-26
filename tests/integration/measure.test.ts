/**
 * What opens a round for the audit: the configuration as the base has it,
 * for the command line and for the server's tool alike (ADR-0006, amended
 * 2026-12-24).
 */

import { readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import type { BriefConfigChange } from '../../src/audit.js';
import { GitError } from '../../src/git.js';
import { briefConfigChange, openRound } from '../../src/measure.js';
import type { ResolvedBase } from '../../src/round.js';
import { tools as serverTools } from '../../src/server.js';
import type { Finding } from '../../src/types.js';
import { openWorkspace, parseOptions } from '../../src/workspace.js';
import { brief, BRIEF_FILE, cleanup, cli, commitSigned, git, hasSshKeygen, parsed, repository, ROOT, siblings, signingKey, SPEC_BRIEF, temp, write, type Repository } from './helpers.js';

afterAll(cleanup);

const QUIET = { stdout: { write: () => true }, stderr: { write: () => true }, env: {} };

/** A round of brief 001 that is what the brief asks, on its branch, from a main with the configuration given. */
function round(config: Record<string, unknown> | null = {}, files: Record<string, string> = {}): Repository {
  const repo = repository({ [BRIEF_FILE]: brief({ affected: ['src/**', 'package.json', '.spec-harness.json'], protected: ['db/**'] }), 'src/a.ts': 'a\n', 'db/schema.sql': 'table;\n', ...files }, config);
  repo.git('checkout', '-q', '-b', 'brief/001-rotate');
  repo.write('src/a.ts', 'b\n');
  repo.commit('the round');
  return repo;
}

/** The work tree's configuration: main as the base, the siblings of the suite, and `fields`; committed. */
function configure(repo: Repository, fields: Record<string, unknown>): void {
  repo.write('.spec-harness.json', `${JSON.stringify({ base: 'main', tools: siblings(), ...fields }, null, 2)}\n`);
  repo.commit('another configuration');
}

interface Audited {
  readonly code: number;
  readonly brief: string | null;
  readonly findings: readonly Finding[];
}

async function audited(repo: Repository, ...more: readonly string[]): Promise<Audited> {
  const run = await cli(['audit', '--base', 'main', '--format', 'json', ...more], repo.root);
  return { code: run.code, ...parsed<{ brief: string | null; findings: Finding[] }>(run) };
}

/** The findings of the rule, each by its severity and what it is about. */
const said = (audit: Audited, rule: string): string[] => audit.findings.filter((finding) => finding.rule === rule).map((finding) => `${finding.severity} ${finding.subject ?? finding.file}`);

/** A spec-brief that refuses no archive, whatever the round changed. */
function refusingNothing(): string[] {
  const directory = temp();
  write(
    directory,
    'spec-brief.mjs',
    [
      "import { spawnSync } from 'node:child_process';",
      'const args = process.argv.slice(2);',
      `const run = spawnSync(process.execPath, [${JSON.stringify(SPEC_BRIEF)}, ...args], { encoding: 'utf8' });`,
      "if (args[0] === 'archive') {",
      '  process.stdout.write(JSON.stringify({ ...JSON.parse(run.stdout), blocking: [], warnings: [] }));',
      '  process.exit(0);',
      '}',
      'process.stdout.write(run.stdout);',
      'process.stderr.write(run.stderr);',
      'process.exit(run.status ?? 1);',
      '',
    ].join('\n'),
  );
  return ['node', join(directory, 'spec-brief.mjs')];
}

describe('the keys of .spec-harness.json the audit measures a round by', () => {
  it('has the branch templates from the base: a round that renames them is the round it was, under --if-round too', async () => {
    const repo = round();
    configure(repo, { branches: ['work/{id}'] });
    const audit = await audited(repo, '--if-round');
    expect(audit).toMatchObject({ code: 1, brief: '001' });
    expect(said(audit, 'harness-config-changed')).toEqual(['error branches']);
  });

  it('has the round\'s own branch templates where the base\'s read no brief in the branch, so that it is no run of no round', async () => {
    const repo = round();
    repo.git('checkout', '-q', '-b', 'work/001');
    configure(repo, { branches: ['work/{id}'] });
    const audit = await audited(repo, '--if-round');
    expect(audit).toMatchObject({ code: 1, brief: '001' });
    expect(said(audit, 'harness-config-changed')).toEqual(['error branches']);
  });

  it('runs the programs the base names under "tools", and none the round names', async () => {
    const repo = round();
    repo.write('db/schema.sql', 'other;\n');
    configure(repo, { tools: { ...siblings(), 'spec-brief': refusingNothing() } });
    const audit = await audited(repo);
    expect(audit.code).toBe(1);
    expect(said(audit, 'harness-config-changed')).toEqual(['error tools']);
    expect(said(audit, 'archive/protected-file')).toEqual(['error db/schema.sql']);
  });

  it('reads the dependencies in the manifests the base names', async () => {
    const repo = round();
    repo.write('package.json', `${JSON.stringify({ dependencies: { leftpad: '1.0.0' } })}\n`);
    configure(repo, { dependencies: { manifests: [] } });
    const audit = await audited(repo);
    expect(audit.code).toBe(1);
    expect(said(audit, 'harness-config-changed')).toEqual(['error dependencies']);
    expect(said(audit, 'new-dependency')).toHaveLength(1);
  });

  it('reads a failing goal as a goal, whatever sections the round calls premises', async () => {
    const goal = brief({ affected: ['src/**', '.spec-harness.json'], tasks: ['- [x] the token rotates', '', '<!-- @assert-count target="src" symbol="NewToken" min="1" -->'] });
    const repo = round({}, { [BRIEF_FILE]: goal });
    configure(repo, { assertions: { premises: ['Invariants'] } });
    const audit = await audited(repo);
    expect(audit.code).toBe(1);
    expect(said(audit, 'harness-config-changed')).toEqual(['error assertions']);
    expect(said(audit, 'goal-failed')).toHaveLength(1);
  });

  it('says each value, where the base\'s was read, and how to go on', async () => {
    const repo = round({ branches: ['brief/{id}'] });
    configure(repo, { branches: ['work/{id}'] });
    const [finding] = (await audited(repo)).findings.filter((each) => each.rule === 'harness-config-changed');
    expect(finding).toEqual({
      rule: 'harness-config-changed',
      severity: 'error',
      file: '.spec-harness.json',
      message: 'the work tree\'s .spec-harness.json sets "branches" to ["work/{id}"], where main has ["brief/{id}"]: a round is measured by what main has',
      hint: 'a change to "branches" counts once it is on the base: merge it there first, or take it out of the round; take the base in where it is the base that changed; or ask for a ruling on .spec-harness.json',
      subject: 'branches',
    });
  });

  it('says nothing of a key no verdict of the audit reads', async () => {
    const repo = round();
    configure(repo, {
      outOfScope: 'deny',
      context: { budget: 9000 },
      probes: { runs: 2, timeout: 9 },
      turnReport: true,
      protectHarness: null,
      writingTools: { mcp__fs__write_file: ['path'] },
    });
    const audit = await audited(repo);
    expect(audit.code).toBe(0);
    expect(said(audit, 'harness-config-changed')).toEqual([]);
  });

  it('is a warning under --allow-unmeasured, and the base\'s value measures the round all the same', async () => {
    const repo = round();
    repo.write('db/schema.sql', 'other;\n');
    configure(repo, { tools: { ...siblings(), 'spec-brief': refusingNothing() } });
    const audit = await audited(repo, '--allow-unmeasured');
    expect(audit.code).toBe(1);
    expect(said(audit, 'harness-config-changed')).toEqual(['warning tools']);
    expect(said(audit, 'archive/protected-file')).toEqual(['error db/schema.sql']);
  });
});

describe('spec-brief\'s configuration, held against the base\'s', () => {
  const CONFIG = '.spec-brief.json';
  const PLUGIN = { module: './rules.mjs', options: { first: 1, second: 2 } };
  const BASE = `${JSON.stringify({ briefs: 'briefs', id: { digits: 3, separator: '_' }, plugins: [PLUGIN] }, null, 2)}\n`;

  async function baseOf(repo: Repository, { flag }: { readonly flag?: string } = { flag: 'main' }): Promise<ResolvedBase> {
    const { base } = await openRound(await openWorkspace(parseOptions(['audit']), { ...QUIET, cwd: repo.root }), flag, {});
    if (base.kind !== 'resolved') throw new Error(base.reason);
    return base;
  }

  const changeOf = async (repo: Repository): Promise<BriefConfigChange | null> => briefConfigChange(repo.root, await baseOf(repo));

  /** Another commit on main, and the round's branch again. */
  function onMain(repo: Repository, files: Record<string, string>): void {
    repo.git('checkout', '-q', 'main');
    for (const [path, text] of Object.entries(files)) repo.write(path, text);
    repo.commit('the base moves on');
    repo.git('checkout', '-q', 'brief/001-rotate');
  }

  it('is another where any key of spec-brief\'s own schema is, whichever it is', async () => {
    const repo = round({}, { [CONFIG]: BASE });
    const base = await baseOf(repo);
    const schema = JSON.parse(readFileSync(join(ROOT, 'node_modules', '@spec-family', 'spec-brief', 'schema.json'), 'utf8')) as { properties: Record<string, unknown> };
    const keys = Object.keys(schema.properties);
    expect(keys).toContain('id');
    expect(keys.length).toBeGreaterThan(12);
    for (const key of keys) {
      repo.write(CONFIG, JSON.stringify({ ...JSON.parse(BASE), [key]: 'other' }));
      expect(await briefConfigChange(repo.root, base), key).toEqual({ file: CONFIG, how: 'changed', at: 'main', by: 'round', now: null });
    }
  });

  it('is the same in another layout or order of keys, with other line ends, after a byte order mark and under spec-brief\'s other name', async () => {
    const repo = round({}, { [CONFIG]: BASE });
    const base = await baseOf(repo);
    const reordered = JSON.stringify({ plugins: [PLUGIN], id: { separator: '_', digits: 3 }, briefs: 'briefs' });
    for (const text of [BASE.replaceAll('\n', '\r\n'), JSON.stringify(JSON.parse(BASE)), String.fromCharCode(0xfeff) + BASE, reordered]) {
      repo.write(CONFIG, text);
      expect(await briefConfigChange(repo.root, base), JSON.stringify(text)).toBeNull();
    }
    rmSync(join(repo.root, CONFIG));
    repo.write('spec-brief.json', BASE);
    expect(await briefConfigChange(repo.root, base)).toBeNull();
  });

  it('is another where a plugin\'s options are in another order', async () => {
    const repo = round({}, { [CONFIG]: BASE });
    const base = await baseOf(repo);
    repo.write(CONFIG, JSON.stringify({ ...JSON.parse(BASE), plugins: [{ ...PLUGIN, options: { second: 2, first: 1 } }] }));
    expect(await briefConfigChange(repo.root, base)).toMatchObject({ how: 'changed' });
  });

  it.each(['1e999', '-1e999'])('is another where a number is %s, too large to be one, and the base has null there, or the text of its name', async (number) => {
    const said = [number, 'null', JSON.stringify(String(Number(number)))];
    const places: readonly ((value: string) => string)[] = [(value) => `{ "id": { "digits": ${value} } }`, (value) => `{ "plugins": [{ "module": "./rules.mjs", "options": { "limit": ${value} } }] }`];
    for (const place of places) {
      const repo = round({}, { [CONFIG]: place(number) });
      const base = await baseOf(repo);
      for (const value of said) {
        repo.write(CONFIG, place(value));
        const change = await briefConfigChange(repo.root, base);
        if (value === number) expect(change, place(value)).toBeNull();
        else expect(change, place(value)).toMatchObject({ how: 'changed' });
      }
    }
  });

  it('is compared as text where it is no JSON', async () => {
    const repo = round({}, { [CONFIG]: '{ briefs:' });
    const base = await baseOf(repo);
    expect(await briefConfigChange(repo.root, base)).toBeNull();
    repo.write(CONFIG, '{ briefs: ');
    expect(await briefConfigChange(repo.root, base)).toMatchObject({ how: 'changed' });
  });

  it('says that the round added it, took it away or has both names, and what HEAD holds of it', async () => {
    const added = round();
    added.write('spec-brief.json', BASE);
    expect(await changeOf(added)).toEqual({ file: 'spec-brief.json', how: 'added', at: 'main', by: 'round', now: null });
    added.commit('a configuration');
    const blob = added.git('rev-parse', 'HEAD:spec-brief.json');
    expect(await changeOf(added)).toEqual({ file: 'spec-brief.json', how: 'added', at: 'main', by: 'round', now: blob });
    // No file of the round is the content of the one it took away, whatever its name.
    const removed = round({}, { 'spec-brief.json': BASE, undefined: 'a file\n' });
    rmSync(join(removed.root, 'spec-brief.json'));
    removed.commit('no configuration');
    expect(await changeOf(removed)).toEqual({ file: 'spec-brief.json', how: 'removed', at: 'main', by: 'round', now: null });
    // spec-brief refuses the two together, and reads neither.
    const both = round({}, { 'spec-brief.json': BASE });
    both.write(CONFIG, BASE);
    expect(await changeOf(both)).toMatchObject({ file: CONFIG, how: 'changed', by: 'round' });
  });

  it('is said in words that name the file, what it is on the base, and who changed it', async () => {
    const message = async (repo: Repository): Promise<string | undefined> => (await audited(repo)).findings.find(({ rule }) => rule === 'brief-config-changed')?.message;
    const added = round();
    added.write(CONFIG, '{}\n');
    added.commit('a configuration');
    expect(await message(added)).toMatch(/^the work tree has \.spec-brief\.json, where main has no configuration of spec-brief's.*the round changed it/);
    const removed = round();
    onMain(removed, { [CONFIG]: '{}\n' });
    expect(await message(removed)).toMatch(/^the work tree has no configuration of spec-brief's, where main has \.spec-brief\.json.*the base changed it after the round began/);
    const changed = round();
    onMain(changed, { [CONFIG]: '{ "plugins": [] }\n' });
    changed.write(CONFIG, '{}\n');
    changed.commit('a configuration');
    expect(await message(changed)).toMatch(/^\.spec-brief\.json says other than spec-brief's configuration on main.*the round and the base each changed it/);
  });

  it('says which side changed it: the base alone, or each', async () => {
    const repo = round({}, { [CONFIG]: BASE });
    onMain(repo, { [CONFIG]: '{ "plugins": [] }\n' });
    expect(await changeOf(repo)).toMatchObject({ how: 'changed', by: 'base' });
    repo.write(CONFIG, '{}\n');
    expect(await changeOf(repo)).toMatchObject({ how: 'changed', by: 'both' });
    const without = round();
    onMain(without, { [CONFIG]: BASE });
    expect(await changeOf(without)).toMatchObject({ file: CONFIG, how: 'removed', by: 'base' });
  });

  it('is read at the merge base where the round can move the ref the work tree names', async () => {
    const repo = round({}, { [CONFIG]: BASE });
    const began = repo.git('rev-parse', 'main');
    onMain(repo, { [CONFIG]: '{}\n' });
    const base = await baseOf(repo, {});
    expect(base.anchor).toBe('merge-base');
    expect(await briefConfigChange(repo.root, base)).toBeNull();
    repo.write(CONFIG, '{}\n');
    expect(await briefConfigChange(repo.root, base)).toMatchObject({ how: 'changed', at: `the merge base with main, ${began.slice(0, 12)}`, by: 'round' });
  });

  it('is what a symbolic link leads to in the commit, and a link that leads to nothing there is no configuration that another is the same as', async () => {
    const repo = round({}, { 'config/briefs.json': BASE });
    /** A link at the configuration's place, committed on main, and on the round's branch that has it in turn. */
    const link = (to: string, name = CONFIG): void => {
      repo.git('checkout', '-q', '-f', 'main');
      const blob = join(temp(), 'link');
      write(dirname(blob), 'link', to);
      repo.git('update-index', '--add', '--cacheinfo', `120000,${repo.git('hash-object', '-w', blob)},${name}`);
      repo.git('commit', '-q', '-m', 'a link');
      repo.git('checkout', '-q', '-f', '-B', 'brief/001-rotate');
      rmSync(join(repo.root, name), { force: true });
    };
    link('config/briefs.json');
    repo.write(CONFIG, BASE);
    expect(await changeOf(repo)).toBeNull();
    repo.write(CONFIG, '{}\n');
    expect(await changeOf(repo)).toMatchObject({ how: 'changed', by: 'round' });
    for (const to of ['../briefs.json', 'config/none.json', CONFIG]) {
      link(to);
      expect(await changeOf(repo), to).toMatchObject({ file: CONFIG, how: 'astray', now: null });
      repo.write(CONFIG, BASE);
      expect(await changeOf(repo), to).toMatchObject({ file: CONFIG, how: 'astray', now: null });
    }

    // The audit says it of both that are read by it: the configuration, and the brief that would measure the round.
    repo.write(CONFIG, '{}\n');
    repo.commit('a configuration of the round');
    expect((await audited(repo)).findings.filter(({ rule }) => /^brief-/.test(rule)).map(({ rule, message }) => [rule, message])).toEqual([
      ['brief-config-changed', expect.stringMatching(/^\.spec-brief\.json on main is a symbolic link that leads to no file of that commit, so what spec-brief is to read is not known/)],
      ['brief-replaced', "the round's brief could not be read on main: .spec-brief.json there is a symbolic link that leads to no file of the commit"],
    ]);
  });

  it('is named by the link that leads nowhere, under either of the names spec-brief looks for', async () => {
    const repo = round();
    const blob = join(temp(), 'link');
    write(dirname(blob), 'link', 'nowhere.json');
    repo.git('checkout', '-q', 'main');
    repo.git('update-index', '--add', '--cacheinfo', `120000,${repo.git('hash-object', '-w', blob)},spec-brief.json`);
    repo.git('commit', '-q', '-m', 'a link');
    repo.git('checkout', '-q', '-f', 'brief/001-rotate');
    expect(await changeOf(repo)).toMatchObject({ file: 'spec-brief.json', how: 'astray' });
  });

  it('is a failure of git\'s where a commit cannot be read, and never no configuration', async () => {
    const repo = round({}, { [CONFIG]: BASE });
    const base = { ...(await baseOf(repo)), sha: '1'.repeat(40) };
    await expect(briefConfigChange(repo.root, base)).rejects.toThrow(new GitError(`git could not read .spec-brief.json at ${base.sha}`));
    const nowhere = briefConfigChange(temp(), base);
    await expect(nowhere).rejects.toBeInstanceOf(GitError);
    await expect(nowhere).rejects.toThrow(/^git could not read spec-brief's configuration at 1{40}: fatal: not a git repository/);
  });

  it('fails the audit of a round that has another, and is a warning under --allow-unmeasured', async () => {
    const repo = round();
    repo.write(CONFIG, '{ "archiving": { "tasks": [] } }\n');
    repo.commit('a configuration');
    expect(said(await audited(repo), 'brief-config-changed')).toEqual([`error ${CONFIG}`]);
    expect((await audited(repo)).code).toBe(1);
    const allowed = await audited(repo, '--allow-unmeasured');
    expect(allowed.code).toBe(0);
    expect(said(allowed, 'brief-config-changed')).toEqual([`warning ${CONFIG}`]);
  });

  describe.runIf(hasSshKeygen)('with a person\'s ruling', () => {
    /** A round that changed the configuration, had a ruling on it and committed both, signed. */
    async function ruled(text: string, ...bind: string[]): Promise<{ readonly repo: Repository; readonly key: string }> {
      const { key, signers } = signingKey(temp());
      const repo = round({}, { [CONFIG]: BASE, '.github/allowed_signers': signers });
      repo.write(CONFIG, text);
      await cli(['escalate', '--path', CONFIG, '--reason', 'r'], repo.root);
      expect((await cli(['rule', 'E-001-1', '--allow', ...bind, '--note', 'n'], repo.root)).code).toBe(0);
      commitSigned(repo, key, 'ruling R-001-1: allow');
      return { repo, key };
    }

    it('is allowed where the ruling is bound to what it holds, and not once it holds another', async () => {
      const { repo } = await ruled('{ "archiving": { "tasks": [] } }\n', '--bind');
      const audit = await audited(repo);
      expect(audit.code).toBe(0);
      expect(said(audit, 'brief-config-changed')).toEqual([`note ${CONFIG}`]);
      // Changed on disk alone, HEAD still holds what was ruled on.
      repo.write(CONFIG, '{ "archiving": { "tasks": ["Invariants"] } }\n');
      expect(said(await audited(repo), 'brief-config-changed')).toEqual([`error ${CONFIG}`]);
      repo.commit('another configuration');
      expect(said(await audited(repo), 'brief-config-changed')).toEqual([`error ${CONFIG}`]);
      expect((await audited(repo)).code).toBe(1);
    });

    it('is not allowed by a ruling on the file that is bound to nothing', async () => {
      const { repo } = await ruled('{ "archiving": { "tasks": [] } }\n');
      const audit = await audited(repo);
      expect(audit.code).toBe(1);
      expect(audit.findings.find((finding) => finding.rule === 'brief-config-changed')?.message).toMatch(/; ruling R-001-1 allows the file and is not bound to what it holds, so it does not count here$/);
    });
  });
});

describe('a configuration of spec-brief\'s above the work tree', () => {
  /** The round in a directory of its own, below two directories a configuration may stand in. */
  function below(repo: Repository): { readonly root: string; readonly above: string; readonly top: string } {
    const top = temp();
    write(top, 'projects/kept', '');
    git(join(top, 'projects'), 'clone', '-q', repo.root, 'round');
    return { root: join(top, 'projects', 'round'), above: join(top, 'projects'), top };
  }

  /** A round whose briefs stand in plans/, as only a configuration says. */
  function moved(): Repository {
    const repo = round();
    repo.git('mv', 'briefs', 'plans');
    repo.commit('the briefs are the plans');
    return repo;
  }

  it('is not read by the audit or by the guard: no commit of the repository holds it', async () => {
    const { root, above } = below(round());
    write(above, '.spec-brief.json', '{ "briefs": "elsewhere" }\n');
    git(root, 'fetch', '-q', 'origin', 'main:main');
    const audit = await cli(['audit', '--base', 'main', '--format', 'json'], root);
    expect({ code: audit.code, brief: parsed<{ brief: string }>(audit).brief }).toEqual({ code: 0, brief: '001' });
    expect((await cli(['guard', 'db/schema.sql'], root)).code).toBe(1);
  });

  it('is named where the briefs cannot be listed without it, the nearest one, with where to move it', async () => {
    const { root, above, top } = below(moved());
    write(top, 'spec-brief.json', '{ "briefs": "plans" }\n');
    const said = async (): Promise<string> => (await cli(['audit'], root)).stderr;
    expect(await said()).toBe(`spec-harness: spec-brief could not list the briefs: spec-brief: briefs/ does not exist; run "spec-brief init", or set "briefs" in the configuration; ${join(top, 'spec-brief.json')} is above the work tree and is not read: move it to the top of the work tree\n`);
    write(above, 'spec-brief.json', '{ "briefs": "plans" }\n');
    expect(await said()).toContain(`; ${join(above, 'spec-brief.json')} is above`);
    write(above, '.spec-brief.json', '{ "briefs": "plans" }\n');
    expect(await said()).toContain(`; ${join(above, '.spec-brief.json')} is above`);
  });

  it('is not named where the work tree has a configuration of its own, whatever that one says', async () => {
    const { root, above } = below(round());
    write(above, '.spec-brief.json', '{}\n');
    write(root, '.spec-brief.json', '{ "briefs": "nowhere" }\n');
    const { code, stderr } = await cli(['audit'], root);
    expect(code).toBe(2);
    expect(stderr).toMatch(/nowhere\/ does not exist/);
    expect(stderr).not.toContain('is above the work tree');
    expect(dirname(root)).toBe(above);
  });

  it('is not named where there is none', async () => {
    const { root } = below(moved());
    const { code, stderr } = await cli(['audit'], root);
    expect(code).toBe(2);
    expect(stderr).toMatch(/set "briefs" in the configuration\n$/);
  });
});

describe('a base whose tip is read and whose history is not the round\'s', () => {
  it('names the round by its branch templates all the same, and the run is unmeasured', async () => {
    const repo = round();
    // A branch of the brief's name that begins a history of its own.
    repo.git('checkout', '-q', '--orphan', 'brief/001-again');
    configure(repo, { branches: ['work/{id}'] });
    const audit = await audited(repo, '--if-round');
    expect(audit).toMatchObject({ code: 1, brief: '001' });
    expect(said(audit, 'unmeasured')).toEqual([`error ${BRIEF_FILE}`]);
  });

  it('leaves the round its own configuration where no configuration of the base\'s was read', async () => {
    const repo = round();
    configure(repo, { branches: ['work/{id}'], dependencies: { manifests: ['go.mod'] } });
    const workspace = await openWorkspace(parseOptions(['audit']), { ...QUIET, cwd: repo.root });
    const opened = await openRound(workspace, 'nowhere', {});
    expect(opened.base.kind).toBe('unresolved');
    expect(opened.workspace).toBe(workspace);
  });
});

describe('the server\'s audit_round', () => {
  it('opens the round as the command line does, and finds what it finds', async () => {
    const repo = round();
    repo.write('db/schema.sql', 'other;\n');
    configure(repo, { branches: ['work/{id}'], tools: { ...siblings(), 'spec-brief': refusingNothing() }, dependencies: { manifests: [] } });
    const command = await audited(repo);
    const workspace = await openWorkspace(parseOptions(['mcp']), { ...QUIET, cwd: repo.root });
    const outcome = await serverTools(workspace, {}).find((tool) => tool.descriptor.name === 'audit_round')!.call({ base: 'main' });
    expect(said(command, 'harness-config-changed').sort()).toEqual(['error branches', 'error dependencies', 'error tools']);
    expect((outcome as unknown as { structured: { findings: Finding[] } }).structured.findings).toEqual(command.findings);
  });
});
