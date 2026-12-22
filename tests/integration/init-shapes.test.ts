import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { GUARD_HOOK, mcpServer, PLUGIN, PROJECT_DIR_OR_HERE } from '../../src/configure.js';
import { cleanup, cli, parsed, repository, siblings, type Repository } from './helpers.js';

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
  return `advise  .claude/settings.json\n        its ${message}, so init adds ${adds}; the guard hooks are installed: make it one, and run init again\n`;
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
    expect(result.stdout).toContain(`advise  .spec-brief.json\n        its "archiving"."base" is not a string, the shape spec-brief reads; make it one that holds "${PLUGIN}", and add "archiving": { "base": "main" } by hand\n`);
    expect(result.stdout).not.toContain('so spec-brief refuses the file');
    expect(repo.read('.spec-brief.json')).toBe(text);
    // Refused at another path than the merge's: both are said.
    const both = repository({ '.spec-brief.json': JSON.stringify({ briefs: 3, archiving: 5 }) });
    const plan = (await cli(['init'], both.root)).stdout;
    expect(plan).toContain(`advise  .spec-brief.json\n        its "archiving" is not an object, the shape spec-brief reads; make it one that holds "${PLUGIN}", and add "archiving": { "base": "main" } by hand\n`);
    expect(plan).toContain('advise  .spec-brief.json\n        its "briefs" is not a non-empty string, the shape spec-brief reads, so spec-brief refuses the file and loads no plugin: mend it, and run init again\n');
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
  claudeCode: { state: string; guarded: boolean; server: boolean; serverEntry: string | null; detail: string; notes: string[] };
}

async function doctor(repo: Repository): Promise<{ code: number } & Doctor['claudeCode']> {
  const result = await cli(['doctor', '--format', 'json'], repo.root);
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
    expect((await cli(['init', '--write'], repo.root)).code).toBe(0);
    expect(await doctor(repo)).toMatchObject({ state: 'init', guarded: true, serverEntry: 'registered' });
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
