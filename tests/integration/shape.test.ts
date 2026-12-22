import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { Checked, HARNESS, JsonFile, MCP, SETTINGS, Snapshot, SPEC_BRIEF, UnreadShape } from '../../src/shape.js';
import { cleanup, temp } from './helpers.js';

afterAll(cleanup);

/** A directory holding each file as given, by its name. */
function holding(files: Readonly<Record<string, string>>): string {
  const root = temp();
  for (const [name, text] of Object.entries(files)) {
    const path = join(root, ...name.split('/'));
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
  return root;
}

/** Every file of a directory with its bytes, which a refused write leaves as they were. */
const bytes = (root: string): Record<string, string> => Object.fromEntries(readdirSync(root, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => [relative(root, join(entry.parentPath, entry.name)).replaceAll('\\', '/'), readFileSync(join(entry.parentPath, entry.name), 'utf8')]));

/** What a call threw, by its class and words. */
async function refused(run: () => unknown): Promise<{ type: string; message: string; path?: unknown }> {
  try {
    await run();
  } catch (error) {
    expect(error).toBeInstanceOf(TypeError);
    return error instanceof UnreadShape ? { type: 'UnreadShape', message: error.message, path: error.path } : { type: (error as Error).constructor.name, message: (error as Error).message };
  }
  throw new Error('nothing was thrown');
}

describe('a file read and written through its check', () => {
  it('writes what keeps every kind to the file the snapshot read, as init writes JSON', async () => {
    const root = holding({ '.mcp.json': '{"mcpServers":{"a":{"command":"x"}}}' });
    const snapshot = await Snapshot.read(MCP, root, '.mcp.json');
    expect(snapshot.value).toEqual({ mcpServers: { a: { command: 'x' } } });
    expect(snapshot.path).toBe(join(root, '.mcp.json'));
    expect(snapshot.file).toBe(MCP);
    const next = { mcpServers: { a: { command: 'x' }, b: { command: 'y' } } };
    const checked = Checked.of(snapshot, next);
    expect(checked.path).toBe(join(root, '.mcp.json'));
    expect(checked.text).toBe(`${JSON.stringify(next, null, 2)}\n`);
    await Checked.write(checked);
    expect(readFileSync(join(root, '.mcp.json'), 'utf8')).toBe(`${JSON.stringify(next, null, 2)}\n`);
  });

  it('creates a file where there was none, checked against nothing', async () => {
    const root = holding({});
    const snapshot = await Snapshot.read(HARNESS, root, '.spec-harness.json');
    expect(snapshot.value).toBeNull();
    await Checked.write(Checked.of(snapshot, { base: 'main' }));
    expect(JSON.parse(readFileSync(join(root, '.spec-harness.json'), 'utf8'))).toEqual({ base: 'main' });
  });

  it('refuses a change of kind, and the file keeps its bytes', async () => {
    const files = { '.claude/settings.json': '{"hooks":[]}', '.mcp.json': '{"mcpServers":[]}' };
    const root = holding(files);
    const settings = await Snapshot.read(SETTINGS, root, '.claude/settings.json');
    expect(await refused(() => Checked.of(settings, { hooks: { PreToolUse: [] } }))).toEqual({ type: 'UnreadShape', message: '"hooks" is not an object, the shape Claude Code reads', path: ['hooks'] });
    const mcp = await Snapshot.read(MCP, root, '.mcp.json');
    expect(await refused(() => Checked.of(mcp, { mcpServers: { 'spec-harness': {} } }))).toEqual({ type: 'UnreadShape', message: '"mcpServers" is not an object, the shape Claude Code reads', path: ['mcpServers'] });
    expect(bytes(root)).toEqual(files);
  });

  it('checks the text it writes, in which an infinite number is null, not the value it was handed', async () => {
    const files = { '.mcp.json': '{"a":[1e999],"n":3}' };
    const root = holding(files);
    const snapshot = await Snapshot.read(MCP, root, '.mcp.json');
    expect(await refused(() => Checked.of(snapshot, { a: [Infinity], n: 3 }))).toEqual({ type: 'UnreadShape', message: '"a"[0] is not a finite number, the shape Claude Code reads', path: ['a', 0] });
    // And a value that writes itself as another is checked as what it writes.
    expect((await refused(() => Checked.of(snapshot, { a: [1], n: { toJSON: () => 'x' } }))).message).toBe('"n" is not a string, the shape Claude Code reads');
    expect(Checked.of(snapshot, { a: [1], n: { toJSON: () => 4 } }).text).toBe('{\n  "a": [\n    1\n  ],\n  "n": 4\n}\n');
    expect(bytes(root)).toEqual(files);
  });

  it("reads a file by its own names alone, so that no check borrows another file's allowances", async () => {
    const root = holding({ 'settings.json': '{}', '.mcp.json': '{}' });
    expect(await refused(() => Snapshot.read(SETTINGS, root, 'settings.json'))).toEqual({ type: 'TypeError', message: 'settings.json is not a name of the file Claude Code reads' });
    expect(await refused(() => Snapshot.read(SPEC_BRIEF, root, '.mcp.json'))).toEqual({ type: 'TypeError', message: '.mcp.json is not a name of the file spec-brief reads' });
  });

  it("refuses a merge that wrote into the snapshot's own value, by the bytes read (case 5), and one that spread it (case 6)", async () => {
    const root = temp();
    writeFileSync(join(root, '.mcp.json'), '{"mcpServers":"x"}');
    const snapshot = await Snapshot.read(MCP, root, '.mcp.json');
    const value = snapshot.value;
    if (value === null || value === 'unreadable') throw new Error('no object read');
    // The value is the merges' to read, and one may write into it.
    value['mcpServers'] = { 'spec-harness': {} };
    expect(await refused(() => Checked.of(snapshot, value))).toEqual({ type: 'UnreadShape', message: '"mcpServers" is not an object, the shape Claude Code reads', path: ['mcpServers'] });
    expect(await refused(() => Checked.of(snapshot, { ...value }))).toEqual({ type: 'UnreadShape', message: '"mcpServers" is not an object, the shape Claude Code reads', path: ['mcpServers'] });
    expect(readFileSync(join(root, '.mcp.json'), 'utf8')).toBe('{"mcpServers":"x"}');
    // The settings file, as the design names it: a guard hook written into the value read.
    mkdirSync(join(root, '.claude'));
    writeFileSync(join(root, '.claude', 'settings.json'), '{"hooks":"x"}');
    const settings = await Snapshot.read(SETTINGS, root, '.claude/settings.json');
    const read = settings.value;
    if (read === null || read === 'unreadable') throw new Error('no object read');
    read['hooks'] = { Stop: [] };
    expect(await refused(() => Checked.of(settings, read))).toEqual({ type: 'UnreadShape', message: '"hooks" is not an object, the shape Claude Code reads', path: ['hooks'] });
    expect(await refused(() => Checked.of(settings, { ...read }))).toMatchObject({ type: 'UnreadShape', path: ['hooks'] });
    expect(readFileSync(join(root, '.claude', 'settings.json'), 'utf8')).toBe('{"hooks":"x"}');
  });

  it("checks the item shapes of the snapshot's file", async () => {
    const root = holding({ '.spec-brief.json': '{"plugins":[]}' });
    const snapshot = await Snapshot.read(SPEC_BRIEF, root, '.spec-brief.json');
    expect((await refused(() => Checked.of(snapshot, { plugins: [{}] }))).path).toEqual(['plugins', 0]);
    expect(Checked.of(snapshot, { plugins: ['a'] }).text).toBe('{\n  "plugins": [\n    "a"\n  ]\n}\n');
  });

  it('refuses to check against a file that holds no JSON object, where nothing is known of what it holds', async () => {
    const root = holding({ '.mcp.json': '[]' });
    const snapshot = await Snapshot.read(MCP, root, '.mcp.json');
    expect(snapshot.value).toBe('unreadable');
    expect(await refused(() => Checked.of(snapshot, {}))).toEqual({ type: 'TypeError', message: 'Checked.of takes a Snapshot of a file that holds a JSON object, or of none' });
  });
});

describe('the makers, held at run time', () => {
  it('refuse a forged Snapshot, a forged Checked and a forged JsonFile before anything is read or written', async () => {
    const root = holding({ '.mcp.json': '{"mcpServers":"x"}' });
    const before = bytes(root);
    const path = join(root, '.mcp.json');
    const forgedSnapshot: unknown = JSON.parse(JSON.stringify({ file: MCP, path, value: null }));
    for (const forgery of [forgedSnapshot, Object.create(Snapshot.prototype), { ...(await Snapshot.read(MCP, root, '.mcp.json')) }]) {
      expect(await refused(() => Checked.of(forgery as Snapshot, { mcpServers: {} }))).toEqual({ type: 'TypeError', message: 'Checked.of takes a Snapshot of a file that holds a JSON object, or of none' });
    }
    const forgedChecked: unknown = JSON.parse(JSON.stringify({ path, text: '{}\n' }));
    for (const forgery of [forgedChecked, Object.create(Checked.prototype)]) {
      expect(await refused(() => Checked.write(forgery as Checked))).toEqual({ type: 'TypeError', message: 'Checked.write writes only a Checked' });
    }
    const forgedFile: unknown = { ...MCP, names: ['.mcp.json'] };
    expect(await refused(() => Snapshot.read(forgedFile as JsonFile, root, '.mcp.json'))).toEqual({ type: 'TypeError', message: 'Snapshot.read takes a JsonFile of src/shape.ts' });
    expect(bytes(root)).toEqual(before);
  });

  it('refuse a constructor reached around the compiler, and an assignment to what was made (S2)', async () => {
    const root = holding({ '.mcp.json': '{"mcpServers":{}}', '.spec-harness.json': '{}' });
    const before = bytes(root);
    expect(await refused(() => Reflect.construct(Checked, ['.claude/settings.json', '{"hooks":{}}']))).toEqual({ type: 'TypeError', message: 'Checked is made only by Checked.of' });
    expect(await refused(() => Reflect.construct(Snapshot, [MCP, join(root, '.mcp.json'), null, null]))).toEqual({ type: 'TypeError', message: 'Snapshot is made only by Snapshot.read' });
    const snapshot = await Snapshot.read(MCP, root, '.mcp.json');
    const checked = Checked.of(snapshot, { mcpServers: { a: {} } });
    expect(() => Object.assign(checked, { path: join(root, '.spec-harness.json'), text: '[]' })).toThrow(/^Cannot assign to read only property/);
    expect(() => Object.assign(snapshot, { value: null })).toThrow(/^Cannot assign to read only property/);
    expect(checked.path).toBe(join(root, '.mcp.json'));
    expect(bytes(root)).toEqual(before);
  });
});
