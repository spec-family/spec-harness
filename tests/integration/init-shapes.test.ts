import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { GUARD_HOOK, mcpServer, mergeMcp, PLUGIN, PROJECT_DIR_OR_HERE } from '../../src/configure.js';
import { claudeOf, cleanup, cli, installHarness, installPlugin, parsed, repository, siblings, temp, type Repository } from './helpers.js';

afterAll(cleanup);

/** A repository on a branch of its own, with no configuration of the harness, so that init names no base. */
function unbased(files: Readonly<Record<string, string>>): Repository {
  const repo = repository(files, null);
  repo.git('checkout', '-q', '-b', 'brief/001-x');
  return repo;
}

function settingsOf(repo: Repository): { hooks: Record<string, unknown> } {
  return JSON.parse(repo.read('.claude/settings.json'));
}

/** The guard's entry under each event init writes it under, as the file holds it. */
function guards(repo: Repository): unknown[] {
  const { hooks } = settingsOf(repo);
  return ['PreToolUse', 'PostToolUse'].map((event) => (hooks[event] as { hooks: unknown[] }[])[0]!.hooks[0]);
}

/** What init says of a link of the settings chain it leaves out, after the message of the value that stops it. */
function declined(message: string, adds: string): string {
  return `advise  .claude/settings.json\n        its ${message}, so init adds ${adds}; the guard hooks work without it: make it one, and run init again\n`;
}

describe('init where a value of the person stands where it would write one of another kind', () => {
  it('writes the guard and SessionStart beside a Stop that is no list, and keeps it (walkthrough A)', async () => {
    const repo = repository({ '.claude/settings.json': JSON.stringify({ hooks: { Stop: 'x' } }) });
    const result = await cli(['init', '--write'], repo.root);
    expect(result.code).toBe(0);
    expect(result.stdout).not.toContain('advise  .claude/settings.json');
    expect(settingsOf(repo).hooks['Stop']).toBe('x');
    expect(guards(repo)).toEqual([GUARD_HOOK, GUARD_HOOK]);
    expect(settingsOf(repo).hooks['SessionStart']).toEqual([{ hooks: [GUARD_HOOK] }]);
  });

  it('leaves out the turn report, and only it, where Stop is no list (walkthrough B)', async () => {
    const repo = repository({ '.claude/settings.json': JSON.stringify({ hooks: { Stop: 'x' } }) }, { turnReport: true });
    const result = await cli(['init', '--write'], repo.root);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(declined('"hooks"."Stop" is not a list, the shape Claude Code reads', 'no Stop hook for the report "turnReport" asks for at the end of a turn'));
    expect(result.stdout).toContain('a SessionStart hook says, as a session starts, what would hold every write of it\n');
    expect(result.stdout).not.toContain('a Stop hook, in the background');
    expect(settingsOf(repo).hooks['Stop']).toBe('x');
    expect(guards(repo)).toEqual([GUARD_HOOK, GUARD_HOOK]);
    expect(settingsOf(repo).hooks['SessionStart']).toEqual([{ hooks: [GUARD_HOOK] }]);
  });

  it('writes the guard and leaves out SessionStart where it is no list (walkthrough C)', async () => {
    const repo = repository({ '.claude/settings.json': JSON.stringify({ hooks: { SessionStart: 'x' } }) });
    const result = await cli(['init', '--write'], repo.root);
    expect(result.code).toBe(0);
    const said = declined('"hooks"."SessionStart" is not a list, the shape Claude Code reads', 'no SessionStart hook to say, as a session starts, what would hold every write of it');
    expect(result.stdout).toContain(said);
    expect(result.stdout).toMatch(/update {2}\.claude\/settings\.json\n {8}the guard hooks/);
    expect(settingsOf(repo).hooks['SessionStart']).toBe('x');
    expect(guards(repo)).toEqual([GUARD_HOOK, GUARD_HOOK]);
  });

  it('refuses a settings file whose PreToolUse is no list, keeps its bytes, and writes the rest (walkthrough D)', async () => {
    const text = `${JSON.stringify({ hooks: { PreToolUse: 'x' } })}\n`;
    const repo = repository({ '.claude/settings.json': text });
    const result = await cli(['init', '--write'], repo.root);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(
      'advise  .claude/settings.json\n        its "hooks"."PreToolUse" is not a list, the shape Claude Code reads, so init installs no guard hook in this file and Claude Code checks no write until it is mended: make it one, and run init again\n',
    );
    expect(repo.read('.claude/settings.json')).toBe(text);
    expect(JSON.parse(repo.read('.mcp.json'))).toEqual({ mcpServers: { 'spec-harness': mcpServer(PROJECT_DIR_OR_HERE) } });
  });

  it('refuses a null at "hooks", which 0.29.0 filled', async () => {
    const text = `${JSON.stringify({ hooks: null })}\n`;
    const repo = repository({ '.claude/settings.json': text });
    const result = await cli(['init', '--write'], repo.root);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('advise  .claude/settings.json\n        its "hooks" is not an object, the shape Claude Code reads, so init installs no guard hook in this file');
    expect(repo.read('.claude/settings.json')).toBe(text);
  });

  it('leaves out onFailure where an entry of init holds one that is no string', async () => {
    const repo = repository();
    expect((await cli(['init', '--write'], repo.root)).code).toBe(0);
    const settings = settingsOf(repo);
    const entry = (settings.hooks['PreToolUse'] as { hooks: Record<string, unknown>[] }[])[0]!.hooks[0]!;
    entry['onFailure'] = 3;
    const text = `${JSON.stringify(settings, null, 2)}\n`;
    repo.write('.claude/settings.json', text);
    const result = await cli(['init', '--write', '--block-on-failure'], repo.root);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(
      `keep    .claude/settings.json\n        the guard hooks are installed\n${declined('"hooks"."PreToolUse"[0]."hooks"[0]."onFailure" is not a string, the shape Claude Code reads', 'no onFailure "block", which --block-on-failure asks for, on its entries')}`,
    );
    expect(repo.read('.claude/settings.json')).toBe(text);
  });

  it('refuses a .mcp.json whose "mcpServers" is no object, a null among them, and writes the guard', async () => {
    for (const servers of [[], null]) {
      const text = `${JSON.stringify({ mcpServers: servers })}\n`;
      const repo = repository({ '.mcp.json': text });
      const result = await cli(['init', '--write'], repo.root);
      expect(result.code).toBe(0);
      expect(result.stdout).toContain('advise  .mcp.json\n        its "mcpServers" is not an object, the shape Claude Code reads, so init registers no server: make it one, and run init again\n');
      expect(repo.read('.mcp.json')).toBe(text);
      expect(guards(repo)).toEqual([GUARD_HOOK, GUARD_HOOK]);
    }
  });

  it('says that Claude Code starts no server from a "spec-harness" entry that is no object, and keeps it', async () => {
    const text = `${JSON.stringify({ mcpServers: { 'spec-harness': 'x' } })}\n`;
    const repo = repository({ '.mcp.json': text });
    const result = await cli(['init', '--write'], repo.root);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('advise  .mcp.json\n        its "mcpServers"."spec-harness" is not an object, the shape Claude Code reads, so Claude Code starts no server from it: make it one, and run init again\n');
    expect(result.stdout).not.toContain('keep    .mcp.json');
    expect(repo.read('.mcp.json')).toBe(text);
  });

  it('writes the plugin entry beside an "archiving" spec-brief refuses, and names it as doctor does', async () => {
    const repo = unbased({ '.spec-brief.json': JSON.stringify({ archiving: 3 }) });
    const result = await cli(['init', '--write'], repo.root);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('advise  .spec-brief.json\n        its "archiving" is not an object, the shape spec-brief reads, so spec-brief refuses the file and loads no plugin: mend it, and run init again\n');
    expect(JSON.parse(repo.read('.spec-brief.json'))).toEqual({ archiving: 3, plugins: [PLUGIN] });
    // Kept where the plugin is loaded already, and still named.
    const kept = unbased({ '.spec-brief.json': JSON.stringify({ plugins: [PLUGIN], briefs: '' }) });
    const plan = (await cli(['init'], kept.root)).stdout;
    expect(plan).toContain("keep    .spec-brief.json\n        spec-harness's plugin is loaded\n");
    expect(plan).toContain('advise  .spec-brief.json\n        its "briefs" is not a non-empty string, the shape spec-brief reads, so spec-brief refuses the file and loads no plugin: mend it, and run init again\n');
  });

  it('adds the plugin beside a base the person named, and says nothing of measuring the archive', async () => {
    const repo = repository({ '.spec-brief.json': JSON.stringify({ archiving: { base: 'origin/dev' } }) });
    const result = await cli(['init', '--write'], repo.root);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(`update  .spec-brief.json\n        load spec-harness's plugin, "${PLUGIN}": `);
    expect(result.stdout).not.toContain('measure the archive from');
    expect(JSON.parse(repo.read('.spec-brief.json'))).toEqual({ archiving: { base: 'origin/dev' }, plugins: [PLUGIN] });
  });

  it('names a refused path once where the merge refuses it too', async () => {
    const text = `${JSON.stringify({ archiving: { base: 3 } })}\n`;
    const repo = repository({ '.spec-brief.json': text });
    const result = await cli(['init', '--write'], repo.root);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(`advise  .spec-brief.json\n        its "archiving"."base" is not a string, the shape spec-brief reads; make it one, as in "archiving": { "base": "main" }, and run init again\n`);
    expect(result.stdout).not.toContain('so spec-brief refuses the file');
    expect(repo.read('.spec-brief.json')).toBe(text);
    // Refused at another path than the merge's: both are said.
    const both = repository({ '.spec-brief.json': JSON.stringify({ briefs: 3, archiving: 5 }) });
    const plan = (await cli(['init'], both.root)).stdout;
    expect(plan).toContain(`advise  .spec-brief.json\n        its "archiving" is not an object, the shape spec-brief reads; make it one, as in "archiving": { "base": "main" }, and run init again\n`);
    expect(plan).toContain('advise  .spec-brief.json\n        its "briefs" is not a non-empty string, the shape spec-brief reads, so spec-brief refuses the file and loads no plugin: mend it, and run init again\n');
  });
});

describe('init on a refused value of spec-brief and spec-graph, by what would mend it', () => {
  /** What init says of `file` in a repository of one, its bytes kept, as a base is there to measure the archive from or not. */
  async function advised(make: (files: Readonly<Record<string, string>>) => Repository, file: string, text: string): Promise<string> {
    const repo = make({ [file]: text });
    const result = await cli(['init', '--write'], repo.root);
    expect(result.code).toBe(0);
    expect(repo.read(file)).toBe(text);
    return result.stdout;
  }

  it('names the plugin only where "plugins" itself is the value refused', async () => {
    const says = `advise  .spec-brief.json\n        its "plugins" is not a list of plugins, the shape spec-brief reads; make it one that holds "${PLUGIN}"`;
    expect(await advised(repository, '.spec-brief.json', '{"plugins":3}')).toContain(`${says}, and add "archiving": { "base": "main" } by hand\n`);
    expect(await advised(repository, '.spec-brief.json', '{"plugins":3,"archiving":{"base":"dev"}}')).toContain(`${says} by hand\n`);
    expect(await advised(unbased, '.spec-brief.json', '{"plugins":3}')).toContain(`${says} by hand\n`);
    expect(await advised(repository, '.spec-brief.json', '{"plugins":[3]}')).toContain('its "plugins"[0] is not a plugin entry (a module name, or an object of a "module" name and its "options" alone), the shape spec-brief reads; make it one, and run init again\n');
  });

  it('refuses a number JSON would write as null, wherever it stands', async () => {
    expect(await advised(unbased, '.spec-brief.json', '{"archiving":1e999}')).toContain('advise  .spec-brief.json\n        its "archiving" is not a finite number, the shape spec-brief reads; make it one, and run init again\n');
    const graphed = (files: Readonly<Record<string, string>>): Repository => repository(files, { tools: { ...siblings(), 'spec-graph': ['node', 'graph.js'] } });
    expect(await advised(graphed, '.spec-graph.json', '{"x":[-1e999]}')).toContain('advise  .spec-graph.json\n        its "x"[0] is not a finite number, the shape spec-graph reads; make it one, and run init again\n');
    expect(await advised(graphed, '.spec-graph.json', '{"historyPatterns":3}')).toMatch(/advise {2}\.spec-graph\.json\n {8}its "historyPatterns" is not .*, the shape spec-graph reads; make it one that holds "[^"]+" by hand\n/);
    expect(await advised(repository, '.claude/settings.json', '{"x":1e999}')).toContain('its "x" is not a finite number, the shape Claude Code reads, so init installs no guard hook in this file and Claude Code checks no write until it is mended: make it one, and run init again\n');
    expect(await advised(repository, '.mcp.json', '{"x":1e999}')).toContain('advise  .mcp.json\n        its "x" is not a finite number, the shape Claude Code reads');
    // The harness reads no "$schema", so a base may be missing beside one.
    const harness = '{"$schema":1e999}';
    const repo = repository({ '.spec-harness.json': harness }, null);
    const result = await cli(['init', '--write'], repo.root);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('advise  .spec-harness.json\n        its "$schema" is not a finite number, the shape spec-harness reads, so init adds no "base": "main": make it one, and run init again\n');
    expect(repo.read('.spec-harness.json')).toBe(harness);
  });

  it('names a "$schema" spec-brief refuses, as doctor does', async () => {
    const repo = repository({ '.spec-brief.json': JSON.stringify({ $schema: 3, plugins: [PLUGIN] }) });
    const says = '"$schema" is not a string, the shape spec-brief reads';
    expect((await cli(['init'], repo.root)).stdout).toContain(`advise  .spec-brief.json\n        its ${says}, so spec-brief refuses the file and loads no plugin: mend it, and run init again\n`);
    expect(parsed<{ plugin: { state: string; detail: string } }>(await cli(['doctor', '--format', 'json'], repo.root)).plugin).toMatchObject({ state: 'refused', detail: `${says} in .spec-brief.json, so spec-brief refuses the file and loads no plugin: mend it, and run init again` });
  });
});

describe('init on a .spec-harness.json that starts with a byte order mark', () => {
  const MARK = String.fromCharCode(0xfeff);

  it.for([['init'], ['init', '--write']])('keeps the base the file names, and its bytes (%j)', async (args) => {
    const text = `${MARK}{"base":"develop","turnReport":true}`;
    const repo = repository({ '.spec-harness.json': text }, null);
    const result = await cli(args, repo.root);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('keep    .spec-harness.json\n        rounds are measured from develop\n');
    expect(repo.read('.spec-harness.json')).toBe(text);
  });

  it.for([['init'], ['init', '--write']])('advises the base where the file names none, and keeps its bytes (%j)', async (args) => {
    const text = `${MARK}{"branches":["x/{id}"]}`;
    const repo = repository({ '.spec-harness.json': text }, null);
    const result = await cli(args, repo.root);
    expect(result.code).toBe(0);
    expect(result.stdout).toMatch(/advise {2}\.spec-harness\.json\n {8}starts with a byte order mark, and init rewrites no such file: add "base": "main" by hand, or save it without the mark and run init again; rounds are measured from main, .+\n/);
    expect(repo.read('.spec-harness.json')).toBe(text);
  });
});

describe('init on settings it refuses where a guard stands', () => {
  const guard = [{ matcher: 'Write|Edit|MultiEdit|NotebookEdit', hooks: [GUARD_HOOK] }];
  const message = 'the shape Claude Code reads, so init installs no guard hook in this file';

  it('does not say that no write is checked, and doctor reads the guard as guarding', async () => {
    for (const [files, name] of [
      [{ '.claude/settings.json': { hooks: { PreToolUse: guard, PostToolUse: 'x' } } }, '"hooks"."PostToolUse" is not a list'],
      [{ '.claude/settings.json': { hooks: 'x' }, '.claude/settings.local.json': { hooks: { PreToolUse: guard } } }, '"hooks" is not an object'],
    ] as const) {
      const repo = repository(Object.fromEntries(Object.entries(files).map(([file, value]) => [file, JSON.stringify(value)])));
      installHarness(repo.root);
      const { stdout } = await cli(['init'], repo.root);
      expect(stdout).toContain(`advise  .claude/settings.json\n        its ${name}, ${message}: make it one, and run init again\n`);
      expect((await doctor(repo, claudeOf('2.1.300'))).guarded, name).toBe(true);
    }
  });

  it('does not say that no write is checked where whether one is cannot be told, and says it where none is', async () => {
    const clause = ' and Claude Code checks no write until it is mended';
    const shell = { type: 'command', command: 'node "$CLAUDE_PROJECT_DIR"/node_modules/@spec-family/spec-harness/bin/spec-harness.js hook claude --brief "$BRIEF"' };
    for (const [local, guards] of [
      [{ hooks: { PreToolUse: [{ matcher: 'Write', hooks: [shell] }] } }, null],
      [{ hooks: { PreToolUse: [{ matcher: 'Write', hooks: [shell] }] }, disableAllHooks: true }, false],
      [{}, false],
    ] as const) {
      const repo = repository({ '.claude/settings.json': JSON.stringify({ hooks: 'x' }), '.claude/settings.local.json': JSON.stringify(local) });
      installHarness(repo.root);
      const env = claudeOf('2.1.300');
      const { stdout } = await cli(['init'], repo.root, { env });
      expect(stdout, JSON.stringify(local)).toContain(`advise  .claude/settings.json\n        its "hooks" is not an object, ${message}${guards === false ? clause : ''}: make it one, and run init again\n`);
      expect((await doctor(repo, env)).guarded, JSON.stringify(local)).toBe(guards);
    }
  });
});

describe('init and doctor where spec-brief refuses where it keeps briefs', () => {
  // Each sample of the shape a value of the person fails, at each key: one test each, a second or so.
  it.for(['briefs', 'archive'].flatMap((key) => [3, '', null].map((value) => [key, value] as const)))('names %s at %j, writes no pattern of a guessed directory, and doctor reads the plugin as refused', async ([key, value]) => {
    const repo = repository({ '.spec-brief.json': JSON.stringify({ briefs: 'briefs', archive: 'briefs/archive', [key]: value }) }, { tools: { ...siblings(), 'spec-graph': ['node', 'graph.js'] } });
    const result = await cli(['init', '--write'], repo.root);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(`advise  .spec-graph.json\n        init cannot tell where spec-brief keeps archived briefs, as "${key}" is not a non-empty string, the shape spec-brief reads in .spec-brief.json: mend it, and run init again\n`);
    expect(existsSync(join(repo.root, '.spec-graph.json'))).toBe(false);
    const report = await cli(['doctor', '--format', 'json'], repo.root);
    expect(parsed<{ plugin: { state: string; file: string | null; detail: string } }>(report).plugin).toEqual({
      state: 'refused',
      file: '.spec-brief.json',
      detail: `"${key}" is not a non-empty string, the shape spec-brief reads in .spec-brief.json, so spec-brief refuses the file and loads no plugin: mend it, and run init again`,
    });
  });
});

interface Doctor {
  claudeCode: { state: string; guarded: boolean | null; server: boolean; serverEntry: string | null; detail: string; notes: string[] };
}

async function doctor(repo: Repository, env: Readonly<Record<string, string>> = {}): Promise<{ code: number } & Doctor['claudeCode']> {
  const result = await cli(['doctor', '--format', 'json'], repo.root, { env });
  return { code: result.code, ...parsed<Doctor>(result).claudeCode };
}

describe('doctor after init refused the Claude Code settings', () => {
  const NO_GUARD =
    "the server in .mcp.json, and neither the spec-harness plugin nor the hooks init writes, so Claude Code guards no write: run spec-harness init --write, which names any key of .claude/settings.json it cannot read";

  it('says that Claude Code guards no write, and exits 0, as for a project that chose no guard (ADR-0012)', async () => {
    for (const settings of [{ hooks: { PreToolUse: 'x' } }, { hooks: null }]) {
      const repo = repository({ '.claude/settings.json': JSON.stringify(settings) });
      expect((await cli(['init', '--write'], repo.root)).code).toBe(0);
      expect(await doctor(repo), JSON.stringify(settings)).toMatchObject({ code: 0, state: 'init', guarded: false, server: true, serverEntry: 'registered', detail: NO_GUARD });
    }
  });

  it('reads a guard init wrote as guarding', async () => {
    const repo = repository();
    installHarness(repo.root);
    expect((await cli(['init', '--write'], repo.root)).code).toBe(0);
    expect(await doctor(repo, claudeOf('2.1.300'))).toMatchObject({ state: 'init', guarded: true, serverEntry: 'registered' });
  });
});

describe("doctor's \"guarded\" beside its sentence", () => {
  const SETTINGS = '.claude/settings.json';
  const LOCAL = '.claude/settings.local.json';
  const ON = { enabledPlugins: { 'spec-harness@spec-tools': true } };
  const OFF = { disableAllHooks: true };
  const entry = (matcher: unknown, more: object = {}): object => ({ matcher, hooks: [{ ...GUARD_HOOK, ...more }] });
  const guard = { PreToolUse: [entry('Write|Edit|MultiEdit|NotebookEdit')], PostToolUse: [entry('Write|Edit|MultiEdit|NotebookEdit')] };

  /** The guard's one entry before a write, its hook with `more`. */
  const before = (more: object, matcher: unknown = 'Write'): object => ({ hooks: { PreToolUse: [entry(matcher, more)] } });
  const HOOK = "init's entries: the guard hooks in .claude/settings.json";
  const PLUGIN_ON = ' and brings the guard hooks and the server';
  const BY_SHELL = { args: undefined, command: `node "$CLAUDE_PROJECT_DIR"/node_modules/@spec-family/spec-harness/bin/spec-harness.js hook claude --brief "$BRIEF"` };

  // Each state by its name, its files, whether a write is guarded there,
  // null where that cannot be told, and what the sentence says; then what
  // the state is without, where it is about that: the package, the plugin on
  // this machine, a record of plugins to tell it by, a Claude Code on PATH,
  // or one new enough; or that it is a CI runner's.
  type Without = 'package' | 'plugin' | 'record' | 'claude' | 'release' | 'session';
  const states: readonly (readonly [name: string, files: Readonly<Record<string, object>>, guards: boolean | null, says: string, ...without: Without[]])[] = [
    ['neither', {}, false, 'neither the spec-harness plugin nor the hooks init writes, so Claude Code guards no write: '],
    ['the server alone', { '.mcp.json': mergeMcp({})! }, false, 'so Claude Code guards no write: '],
    ["init's hooks", { [SETTINGS]: { hooks: guard } }, true, "init's entries: the guard hooks in .claude/settings.json"],
    ['a line that holds every write', { [SETTINGS]: before({ args: ['${CLAUDE_PROJECT_DIR}/node_modules/@spec-family/spec-harness/bin/spec-harness.js', 'hook', 'claude', '--brief', '404'] }) }, true, HOOK],
    ["init's hooks in settings.local.json", { [LOCAL]: { hooks: guard } }, true, "init's entries: the guard hooks in .claude/settings.local.json"],
    ["init's hooks, their package not installed", { [SETTINGS]: { hooks: guard } }, false, '. Claude Code guards no write: no line of the hook there guards one before it is made', 'package'],
    ['the plugin', { [SETTINGS]: ON }, true, ' and brings the guard hooks and the server'],
    ['the plugin, not on this machine', { [SETTINGS]: ON }, false, ', and Claude Code guards no write. To have the guard, ', 'plugin'],
    ['the plugin, not on this machine, and the server', { [SETTINGS]: ON, '.mcp.json': mergeMcp({})! }, false, 'the server in .mcp.json, which guards no write', 'plugin'],
    ["the plugin, not on this machine, and init's hooks", { [SETTINGS]: { ...ON, hooks: guard } }, true, "init's entries: the guard hooks in .claude/settings.json", 'plugin'],
    ['the plugin, its package not installed', { [SETTINGS]: ON }, false, ". Claude Code guards no write: this project has not installed what the plugin's hooks run", 'package'],
    ['both', { [SETTINGS]: { ...ON, hooks: guard } }, true, 'every write is guarded twice'],
    ["disableAllHooks and init's hooks", { [SETTINGS]: { ...OFF, hooks: guard } }, false, '. Claude Code guards no write: "disableAllHooks" is true in .claude/settings.json'],
    ["disableAllHooks in settings.local.json and init's hooks", { [SETTINGS]: { hooks: guard }, [LOCAL]: OFF }, false, '. Claude Code guards no write: "disableAllHooks" is true in .claude/settings.local.json'],
    ['disableAllHooks and the plugin', { [SETTINGS]: { ...OFF, ...ON } }, false, '. Claude Code guards no write: "disableAllHooks" is true in .claude/settings.json'],
    ['disableAllHooks and both', { [SETTINGS]: { ...OFF, ...ON, hooks: guard } }, false, 'every write would be guarded twice'],
    ['disableAllHooks alone', { [SETTINGS]: OFF }, false, 'so Claude Code guards no write: '],
    ['the guard under PostToolUse alone', { [SETTINGS]: { hooks: { PostToolUse: guard.PostToolUse } } }, false, '. Claude Code guards no write: no line of the hook there guards one before it is made'],
    ['the guard under PostToolUse alone, and the plugin', { [SETTINGS]: { ...ON, hooks: { PostToolUse: guard.PostToolUse } } }, true, 'every write is guarded twice'],
    ['the guard with "async"', { [SETTINGS]: { hooks: { PreToolUse: [entry('Write', { async: true })] } } }, false, 'Claude Code guards no write'],
    ['the guard for Bash', { [SETTINGS]: { hooks: { PreToolUse: [entry('Bash')] } } }, false, 'Claude Code guards no write'],
    ['the guard with an array for a matcher', { [SETTINGS]: { hooks: { PreToolUse: [entry(['Write'])] } } }, false, 'Claude Code guards no write'],
    // What cannot be told, each alone.
    ['a line a shell reads', { [SETTINGS]: before(BY_SHELL) }, null, HOOK],
    ['an entry with no "type"', { [SETTINGS]: before({ type: undefined }) }, null, HOOK],
    ['an entry with a "type" Claude Code does not list', { [SETTINGS]: before({ type: 'cmd' }) }, null, HOOK],
    ['an entry with an "if"', { [SETTINGS]: before({ if: 'Write(src/**)' }) }, null, HOOK],
    ['a matcher that is no pattern', { [SETTINGS]: before({}, 'Write(') }, null, HOOK],
    ['a matcher that takes too long to read', { [SETTINGS]: before({}, '^((((([A-Za-z]*)*)*)*)*)*$X') }, null, HOOK],
    ['a script npx finds', { [SETTINGS]: before({ command: 'npx', args: ['--no-install', '@spec-family/spec-harness', 'hook', 'claude'] }) }, null, HOOK],
    ['a script named by a relative path', { [SETTINGS]: before({ args: ['node_modules/@spec-family/spec-harness/bin/spec-harness.js', 'hook', 'claude'] }) }, null, HOOK],
    ['a line that holds every write, its script one npx finds', { [SETTINGS]: before({ command: 'npx', args: ['--no-install', '@spec-family/spec-harness', 'hook', 'claude', '--brief', '404'] }) }, null, HOOK],
    ["init's hooks, no Claude Code on PATH", { [SETTINGS]: { hooks: guard } }, null, HOOK, 'claude'],
    ['a matcher with a comma, no Claude Code on PATH', { [SETTINGS]: before({}, 'Edit,Write') }, null, HOOK, 'claude'],
    ['the plugin, no Claude Code on PATH', { [SETTINGS]: ON }, null, PLUGIN_ON, 'claude'],
    ['the plugin, which may be on this machine', { [SETTINGS]: ON }, null, PLUGIN_ON, 'record'],
    ['the plugin on a CI runner', { [SETTINGS]: ON }, null, 'where no Claude Code session runs', 'record', 'session'],
    ['the plugin on a CI runner, its package not installed', { [SETTINGS]: ON }, null, 'where no Claude Code session runs', 'record', 'session', 'package'],
    ['the plugin, its package not installed, and a line npx runs', { [SETTINGS]: { ...ON, ...before({ command: 'npx', args: ['--no-install', '@spec-family/spec-harness', 'hook', 'claude'] }) } }, null, 'every write is guarded twice', 'package'],
    // Beside a guard that is known.
    ["a line a shell reads, beside init's hooks", { [LOCAL]: before(BY_SHELL), [SETTINGS]: { hooks: guard } }, true, HOOK],
    ['a line a shell reads, beside the plugin', { [SETTINGS]: { ...ON, ...before(BY_SHELL) } }, true, 'every write is guarded twice'],
    ["the plugin, which may be on this machine, beside init's hooks", { [SETTINGS]: { ...ON, hooks: guard } }, true, 'every write is guarded twice', 'record'],
    ["the plugin on a CI runner, beside init's hooks", { [SETTINGS]: { ...ON, hooks: guard } }, true, HOOK, 'record', 'session'],
    // Where nothing guards, whatever else cannot be told.
    ['disableAllHooks and a line a shell reads', { [SETTINGS]: { ...OFF, ...before(BY_SHELL) } }, false, '. Claude Code guards no write: "disableAllHooks" is true in .claude/settings.json'],
    ['disableAllHooks and the plugin, which may be on this machine', { [SETTINGS]: { ...OFF, ...ON } }, false, '. Claude Code guards no write: "disableAllHooks" is true in .claude/settings.json', 'record'],
    ['disableAllHooks, no Claude Code on PATH', { [SETTINGS]: { ...OFF, hooks: guard } }, false, '. Claude Code guards no write: "disableAllHooks" is true in .claude/settings.json', 'claude'],
    ['a Claude Code too old', { [SETTINGS]: { hooks: guard } }, false, '. Claude Code guards no write: Claude Code 2.1.100 is too old to run the hooks', 'release'],
    ['a Claude Code too old and a line a shell reads', { [SETTINGS]: before(BY_SHELL) }, false, '. Claude Code guards no write: Claude Code 2.1.100 is too old to run the hooks', 'release'],
    ['a Claude Code too old and the plugin, which may be on this machine', { [SETTINGS]: ON }, false, '. Claude Code guards no write: Claude Code 2.1.100 is too old to run the hooks', 'release', 'record'],
    ['the plugin, which may be on this machine, its package not installed', { [SETTINGS]: ON }, false, ". Claude Code guards no write: this project has not installed what the plugin's hooks run", 'record', 'package'],
  ];

  it.for(states)('agree on %s', async ([name, files, guards, says, ...without]) => {
    const repo = repository(Object.fromEntries(Object.entries(files).map(([file, value]) => [file, JSON.stringify(value)])));
    if (!without.includes('package')) installHarness(repo.root);
    const plugins = join(temp(), 'plugins');
    mkdirSync(plugins);
    if (without.includes('plugin')) writeFileSync(join(plugins, 'known_marketplaces.json'), '{}');
    else if (!without.includes('record')) installPlugin(plugins);
    const env = { ...(without.includes('claude') ? {} : claudeOf(without.includes('release') ? '2.1.100' : '2.1.300')), ...(without.includes('session') ? { CI: 'true' } : {}), CLAUDE_CODE_PLUGIN_CACHE_DIR: plugins };
    const said = await doctor(repo, env);
    const text = (await cli(['doctor'], repo.root, { env })).stdout;
    expect(said.detail, name).toContain(says);
    expect(text, name).toContain(`\nclaude  ${said.detail}\n`);
    expect({ guarded: said.guarded, none: said.detail.includes('guards no write') }, name).toEqual({ guarded: guards, none: guards === false });
    // Where it cannot be told, what is said of Claude Code says so.
    const claude = text.slice(text.indexOf('\nclaude  '), text.indexOf('\ngit     '));
    if (guards === null) expect(claude, name).toMatch(/cannot be told|where no Claude Code session runs/);
  });
});

describe('doctor and init on a server entry Claude Code cannot read beside the plugin', () => {
  const says = '"mcpServers" in .mcp.json, or its "spec-harness" entry, is not an object, the shape Claude Code reads, so Claude Code starts no server from it, and the server is the spec-harness plugin\'s to bring: take it out';

  it('advise to take the entry out, and nothing else of it, the plugin on this machine or not', async () => {
    const settings = JSON.stringify({ enabledPlugins: { 'spec-harness@spec-tools': true } });
    for (const mcp of [{ mcpServers: { 'spec-harness': 'x' } }, { mcpServers: [] }]) {
      for (const here of [true, false]) {
        const repo = repository({ '.claude/settings.json': settings, '.mcp.json': JSON.stringify(mcp) });
        installHarness(repo.root);
        const plugins = temp();
        if (here) installPlugin(plugins);
        else writeFileSync(join(plugins, 'known_marketplaces.json'), '{}');
        const env = { ...claudeOf('2.1.300'), CLAUDE_CODE_PLUGIN_CACHE_DIR: plugins };
        const said = await doctor(repo, env);
        const name = `${JSON.stringify(mcp)}, ${here}`;
        expect(said, name).toMatchObject({ guarded: here, serverEntry: 'unread' });
        expect(said.notes.filter((note) => note.includes('.mcp.json')), name).toEqual([`note: ${says}`]);
        expect(`${said.detail} ${said.notes.join(' ')}`, name).not.toContain('registered twice');
        const { stdout } = await cli(['init'], repo.root, { env });
        expect(stdout.split('.mcp.json\n').slice(1), name).toEqual([expect.stringContaining(`        ${says}\n`)]);
        expect(stdout, name).toContain(`advise  .mcp.json\n        ${says}\n`);
      }
    }
  });
});

describe('doctor on a server entry Claude Code cannot read', () => {
  const UNREAD =
    'note: "mcpServers" in .mcp.json, or its "spec-harness" entry, is not an object, the shape Claude Code reads, so Claude Code starts no server from it: make it one, and run spec-harness init --write';

  it('keeps "server" as it was, and notes the entry', async () => {
    const entry = await doctor(repository({ '.mcp.json': JSON.stringify({ mcpServers: { 'spec-harness': 'x' } }) }));
    expect(entry).toMatchObject({ server: true, serverEntry: 'unread' });
    expect(entry.notes).toContain(UNREAD);
    const servers = await doctor(repository({ '.mcp.json': JSON.stringify({ mcpServers: [] }) }));
    expect(servers).toMatchObject({ server: false, serverEntry: 'unread' });
    expect(servers.notes).toContain(UNREAD);
    const none = await doctor(repository({ '.mcp.json': JSON.stringify({ mcpServers: {} }) }));
    expect(none).toMatchObject({ server: false, serverEntry: null });
    expect(none.notes).not.toContain(UNREAD);
    const text = await cli(['doctor'], repository({ '.mcp.json': JSON.stringify({ mcpServers: { 'spec-harness': 3 } }) }).root);
    expect(text.stdout).toContain(`        ${UNREAD}\n`);
  });
});
