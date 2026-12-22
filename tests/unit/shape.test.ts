import { describe, expect, it } from 'vitest';

import { CONFIG_FILE, SPEC_BRIEF_CONFIGS } from '../../src/config.js';
import { AGENT_HOOKS, COPILOT_HOOKS_FILE, HISTORY_UNREAD, PROJECT_SETTINGS, SPEC_GRAPH_CONFIGS } from '../../src/configure.js';
import * as shapes from '../../src/shape.js';
import {
  AGENT_FILES,
  CODEX,
  COPILOT,
  existing,
  HARNESS,
  JsonFile,
  kept,
  kindChange,
  MCP,
  NONEMPTY,
  PATTERNS,
  PLUGIN_NOUN,
  PLUGINS,
  SETTINGS,
  SPEC_BRIEF,
  SPEC_GRAPH,
  UnreadShape,
  type Shape,
} from '../../src/shape.js';

/** What a check refused: its path and its words, or `null`. */
const said = (found: UnreadShape | null): { path: readonly (string | number)[]; message: string } | null => (found === null ? null : { path: found.path, message: found.message });

/** What a call threw, as `said` reads it. */
function thrown(run: () => unknown): { path: readonly (string | number)[]; message: string; name: string } {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(UnreadShape);
    expect(error).toBeInstanceOf(TypeError);
    const refused = error as UnreadShape;
    return { path: refused.path, message: refused.message, name: refused.name };
  }
  throw new Error('nothing was thrown');
}

/** One value of each kind, and the noun a message gives it. */
const KINDS: readonly (readonly [unknown, string])[] = [
  [{ a: 1 }, 'an object'],
  [['a'], 'a list'],
  ['x', 'a string'],
  [3, 'a number'],
  [true, 'a boolean'],
  [null, 'null'],
];

/** Every file this module declares, by the name a table here gives it. */
const FILES: Readonly<Record<string, JsonFile>> = {
  SETTINGS,
  MCP,
  CODEX,
  COPILOT,
  cursor: AGENT_FILES.cursor,
  gemini: AGENT_FILES.gemini,
  devin: AGENT_FILES.devin,
  SPEC_BRIEF,
  SPEC_GRAPH,
  HARNESS,
};

describe('the kind check', () => {
  it('refuses every change of kind, naming the path and the kind the run would write', () => {
    for (const [was, wasNoun] of KINDS) {
      for (const [is, noun] of KINDS) {
        const found = said(kindChange(SETTINGS, { k: was }, { k: is }));
        if (wasNoun === noun) expect(found, `${wasNoun} to ${noun}`).toBeNull();
        else expect(found, `${wasNoun} to ${noun}`).toEqual({ path: ['k'], message: `"k" is not ${noun}, the shape Claude Code reads` });
      }
    }
  });

  it('names an infinite number, which JSON writes as null, as what is to be a finite one', () => {
    for (const read of [Infinity, -Infinity]) {
      expect(said(kindChange(SETTINGS, { k: read }, { k: null }))).toEqual({ path: ['k'], message: '"k" is not a finite number, the shape Claude Code reads' });
      expect(said(kindChange(SETTINGS, { k: read }, { k: 'x' }))?.message).toBe('"k" is not a string, the shape Claude Code reads');
      expect(kindChange(SETTINGS, { k: read }, { k: read })).toBeNull();
    }
    expect(said(kindChange(SETTINGS, { k: 3 }, { k: null }))?.message).toBe('"k" is not null, the shape Claude Code reads');
  });

  it("refuses a value dropped, by the kind of the person's value", () => {
    expect(said(kindChange(SETTINGS, { k: 'x' }, {}))).toEqual({ path: ['k'], message: '"k" is not a string, the shape Claude Code reads' });
    expect(said(kindChange(SETTINGS, { a: [1, 2] }, { a: [1] }))).toEqual({ path: ['a', 1], message: '"a"[1] is not a number, the shape Claude Code reads' });
  });

  it('walks every depth of objects and lists, and names the first value whose kind changes', () => {
    const read = { hooks: { PreToolUse: [{ matcher: 'a' }, 'x'], Stop: [] } };
    expect(said(kindChange(SETTINGS, read, { hooks: { PreToolUse: [{ matcher: 'a' }, {}], Stop: [] } }))).toEqual({
      path: ['hooks', 'PreToolUse', 1],
      message: '"hooks"."PreToolUse"[1] is not an object, the shape Claude Code reads',
    });
    expect(said(kindChange(SETTINGS, read, { hooks: { PreToolUse: [{ matcher: 3 }, 'x'], Stop: [] } }))).toEqual({
      path: ['hooks', 'PreToolUse', 0, 'matcher'],
      message: '"hooks"."PreToolUse"[0]."matcher" is not a number, the shape Claude Code reads',
    });
  });

  it('lets content change: a new key, a longer list, a scalar of the same kind', () => {
    expect(kindChange(SETTINGS, { a: 'abc', n: 1, b: false }, { a: 'x', n: 2, b: true })).toBeNull();
    expect(kindChange(SETTINGS, { a: [1] }, { a: [1, 'x', {}] })).toBeNull();
    expect(kindChange(SETTINGS, {}, { b: { c: [] } })).toBeNull();
    expect(kindChange(SETTINGS, { a: { x: 1 } }, { a: { x: 1, y: [] } })).toBeNull();
  });

  it('compares nothing with no file, and reads a JavaScript undefined as no value', () => {
    expect(kindChange(SETTINGS, null, { hooks: 3 })).toBeNull();
    expect(kindChange(MCP, { mcpServers: undefined }, { mcpServers: {} })).toBeNull();
    expect(kept(MCP, { mcpServers: undefined }, { mcpServers: {} })).toEqual({ mcpServers: {} });
  });

  it('names the file where the whole document would change kind', () => {
    expect(said(kindChange(SETTINGS, {}, []))).toEqual({ path: [], message: 'the file is not a list, the shape Claude Code reads' });
  });

  it("names each file's reader", () => {
    const readers = Object.fromEntries(Object.entries(FILES).map(([name, file]) => [name, kindChange(file, { k: 'x' }, { k: {} })?.message]));
    expect(readers).toEqual({
      SETTINGS: '"k" is not an object, the shape Claude Code reads',
      MCP: '"k" is not an object, the shape Claude Code reads',
      CODEX: '"k" is not an object, the shape Codex reads',
      COPILOT: '"k" is not an object, the shape GitHub Copilot reads',
      cursor: '"k" is not an object, the shape Cursor reads',
      gemini: '"k" is not an object, the shape Gemini CLI reads',
      devin: '"k" is not an object, the shape Devin reads',
      SPEC_BRIEF: '"k" is not an object, the shape spec-brief reads',
      SPEC_GRAPH: '"k" is not an object, the shape spec-graph reads',
      HARNESS: '"k" is not an object, the shape spec-harness reads',
    });
  });
});

describe('the allowances', () => {
  /** How a test reaches each allowance; one this table does not name fails. */
  const REACHED: Readonly<Record<string, () => void>> = {
    'spec-brief archiving.base null-filled': () => {
      expect(kindChange(SPEC_BRIEF, { archiving: { base: null } }, { archiving: { base: 'main' } })).toBeNull();
    },
    'spec-brief plugins items-unaligned': () => {
      expect(kindChange(SPEC_BRIEF, { plugins: ['a', 'b'] }, { plugins: ['b'] })).toBeNull();
      expect(kept(SPEC_BRIEF, { plugins: ['a', 'b'] }, { plugins: ['b'] })).toEqual({ plugins: ['b'] });
    },
    'spec-harness base null-filled': () => {
      expect(kindChange(HARNESS, { base: null }, { base: 'main' })).toBeNull();
    },
  };

  it('are the whole list, each with its reason, and each reached by a test', () => {
    const declared = Object.values(FILES).flatMap((file) => file.allow.map((allowance) => ({ file, allowance })));
    expect(declared.every(({ allowance }) => allowance.reason.length > 0)).toBe(true);
    expect(declared.map(({ file, allowance }) => `${file.reader} ${allowance.path.join('.')} ${allowance.change}`).sort()).toEqual(Object.keys(REACHED).sort());
    for (const reach of Object.values(REACHED)) reach();
  });

  it('allow a change at their own path alone', () => {
    expect(kindChange(SPEC_BRIEF, { archiving: { x: null } }, { archiving: { x: 'm' } })?.path).toEqual(['archiving', 'x']);
    expect(kindChange(HARNESS, { x: null }, { x: 'm' })?.path).toEqual(['x']);
    expect(kindChange(SETTINGS, { base: null }, { base: 'main' })?.path).toEqual(['base']);
    expect(kindChange(SPEC_BRIEF, { x: [1, 2] }, { x: [1] })?.path).toEqual(['x', 1]);
    expect(kindChange(SPEC_BRIEF, { plugins: [['a', 'b']] }, { plugins: [['a']] })?.path).toEqual(['plugins', 0, 1]);
  });

  it('allow their own change alone', () => {
    // A base that is there keeps its kind; only a null is filled.
    expect(kindChange(SPEC_BRIEF, { archiving: { base: 'main' } }, { archiving: { base: 3 } })?.path).toEqual(['archiving', 'base']);
    // A null list is no list cut short.
    expect(kindChange(SPEC_BRIEF, { plugins: null }, { plugins: ['x'] })?.path).toEqual(['plugins']);
    // A list as long as it was is compared item by item.
    expect(kindChange(SPEC_BRIEF, { plugins: ['a'] }, { plugins: [{ module: 'a' }] })?.path).toEqual(['plugins', 0]);
  });
});

describe('the item shapes', () => {
  it('refuse an entry spec-brief refuses, where the run writes the list', () => {
    expect(thrown(() => kept(SPEC_BRIEF, {}, { plugins: ['a', null] }))).toEqual({
      path: ['plugins', 1],
      message: `"plugins"[1] is not ${PLUGIN_NOUN}, the shape spec-brief reads`,
      name: 'UnreadShape',
    });
    expect(thrown(() => kept(SPEC_BRIEF, { plugins: 'a' }, { plugins: 'b' })).message).toBe('"plugins" is not a list of plugins, the shape spec-brief reads');
  });

  it('leave a list the run does not write to doctor', () => {
    const next = { plugins: [null], archiving: 3, x: 1 };
    expect(kept(SPEC_BRIEF, { plugins: [null], archiving: 3 }, next)).toBe(next);
  });

  it("refuse spec-graph's patterns in #230's words", () => {
    expect(thrown(() => kept(SPEC_GRAPH, {}, { historyPatterns: ['a', 3] }))).toEqual({ path: ['historyPatterns'], message: HISTORY_UNREAD, name: 'UnreadShape' });
  });
});

describe('a merge kept', () => {
  it('is the merge itself where it keeps every kind, and nothing where there is nothing to write', () => {
    const next = { hooks: { Stop: 'x', PreToolUse: [] } };
    expect(kept(SETTINGS, { hooks: { Stop: 'x' } }, next)).toBe(next);
    expect(kept(SETTINGS, { hooks: 'x' }, null)).toBeNull();
  });

  it('throws the UnreadShape, a TypeError, where it would change a kind', () => {
    expect(thrown(() => kept(MCP, { mcpServers: [] }, { mcpServers: { 'spec-harness': {} } }))).toEqual({
      path: ['mcpServers'],
      message: '"mcpServers" is not an object, the shape Claude Code reads',
      name: 'UnreadShape',
    });
  });
});

describe('a value read where it exists', () => {
  it('is the value where the shape holds it, and the default where there is none', () => {
    const plugins = ['a', { module: 'm', options: {} }];
    expect(existing(SPEC_BRIEF, { plugins }, 'plugins', PLUGINS, [])).toBe(plugins);
    const absent: readonly unknown[] = [];
    expect(existing(SPEC_BRIEF, {}, 'plugins', PLUGINS, absent)).toBe(absent);
  });

  it('throws where the shape does not hold, at the path the shape names', () => {
    expect(thrown(() => existing(SPEC_BRIEF, { plugins: [{ module: 'm' }, ''] }, 'plugins', PLUGINS, []))).toEqual({
      path: ['plugins', 1],
      message: `"plugins"[1] is not ${PLUGIN_NOUN}, the shape spec-brief reads`,
      name: 'UnreadShape',
    });
    expect(thrown(() => existing(SPEC_BRIEF, { briefs: '' }, 'briefs', NONEMPTY, 'briefs'))).toEqual({
      path: ['briefs'],
      message: '"briefs" is not a non-empty string, the shape spec-brief reads',
      name: 'UnreadShape',
    });
    expect(thrown(() => existing(SPEC_GRAPH, { historyPatterns: null }, 'historyPatterns', PATTERNS, [])).message).toBe(HISTORY_UNREAD);
  });
});

describe('the shapes', () => {
  const miss = <T>(shape: Shape<T>, value: unknown): unknown => {
    const found = shape.miss(value);
    expect(shape.holds(value)).toBe(found === null);
    return found;
  };

  it("hold spec-brief's plugin entries, a module name or an object of a module name and its options", () => {
    for (const plugins of [[], ['a'], [{ module: 'm' }], [{ module: 'm', options: { x: 1 } }], ['a', { module: 'm', options: null }]]) expect(miss(PLUGINS, plugins), JSON.stringify(plugins)).toBeNull();
  });

  it('name the first plugin entry spec-brief refuses, or the list', () => {
    const entry = (index: number): unknown => ({ path: [index], noun: PLUGIN_NOUN });
    for (const refused of [null, 3, '', {}, { module: 'm', x: 1 }, { module: 3 }, { module: '' }, ['a'], { options: {} }]) {
      expect(miss(PLUGINS, [refused]), JSON.stringify(refused)).toEqual(entry(0));
      expect(miss(PLUGINS, ['a', refused, null])).toEqual(entry(1));
    }
    // A list with a key of its own is no object spec-brief reads, whatever its keys.
    expect(miss(PLUGINS, [Object.assign([], { module: 'm' })])).toEqual(entry(0));
    for (const value of [null, 'a', {}, 3]) expect(miss(PLUGINS, value)).toEqual({ path: [], noun: 'a list of plugins' });
  });

  it("hold spec-graph's patterns as a list of strings, and refuse the whole list for anything else", () => {
    expect(miss(PATTERNS, [])).toBeNull();
    expect(miss(PATTERNS, ['a/**', 'b'])).toBeNull();
    for (const value of [['a', 3], null, 'a', {}]) expect(miss(PATTERNS, value)).toEqual({ path: [], noun: 'a list of path patterns, each a string' });
  });

  it('hold a string of one character at least as non-empty', () => {
    expect(miss(NONEMPTY, 'a')).toBeNull();
    for (const value of ['', 3, null, ['a']]) expect(miss(NONEMPTY, value)).toEqual({ path: [], noun: 'a non-empty string' });
  });

  it('carry the samples each refuses, which the enumeration test writes, and refuse each', () => {
    expect(PLUGINS.refuses).toEqual([[null], [3], [''], [{}], [{ module: 'm', x: 1 }]]);
    expect(PATTERNS.refuses).toEqual([[3], [null], null]);
    expect(NONEMPTY.refuses).toEqual([3, '', null]);
    for (const shape of [PLUGINS, PATTERNS, NONEMPTY]) for (const sample of shape.refuses) expect(shape.holds(sample), JSON.stringify(sample)).toBe(false);
  });
});

describe('the files', () => {
  it('are named as configure.ts and config.ts name them', () => {
    expect(SETTINGS.names).toEqual([PROJECT_SETTINGS]);
    expect(MCP.names).toEqual(['.mcp.json']);
    expect(CODEX.names).toEqual(['.codex/hooks.json']);
    expect(COPILOT.names).toEqual([COPILOT_HOOKS_FILE]);
    for (const agent of AGENT_HOOKS) {
      expect(AGENT_FILES[agent.agent].names).toEqual([agent.file]);
      expect(AGENT_FILES[agent.agent].reader).toBe(agent.name);
    }
    expect(Object.keys(AGENT_FILES).sort()).toEqual(AGENT_HOOKS.map((agent) => agent.agent).sort());
    expect(SPEC_BRIEF.names).toEqual(SPEC_BRIEF_CONFIGS);
    expect(SPEC_GRAPH.names).toEqual(SPEC_GRAPH_CONFIGS);
    expect(HARNESS.names).toEqual([CONFIG_FILE]);
  });

  it('are every JsonFile the module exports', () => {
    const exported = Object.entries(shapes).filter(([, value]) => JsonFile.is(value)).map(([name]) => name);
    expect(exported.sort()).toEqual(Object.keys(FILES).filter((name) => !(name in AGENT_FILES)).sort());
  });

  it('declare the item shapes the kind check cannot see', () => {
    expect(SPEC_BRIEF.items).toEqual([{ path: ['plugins'], shape: PLUGINS }]);
    expect(SPEC_GRAPH.items).toEqual([{ path: ['historyPatterns'], shape: PATTERNS }]);
    for (const file of [SETTINGS, MCP, CODEX, COPILOT, HARNESS, ...Object.values(AGENT_FILES)]) expect(file.items).toEqual([]);
  });

  it('are made in src/shape.ts alone, and frozen to the last list (T6)', () => {
    expect(() => Reflect.construct(JsonFile, [Symbol('shape'), 'x', [], [], []])).toThrow(new TypeError('JsonFile is made only in src/shape.ts'));
    expect(JsonFile.is(SPEC_BRIEF)).toBe(true);
    expect(JsonFile.is({ ...SPEC_BRIEF })).toBe(false);
    expect(JsonFile.is(Object.create(JsonFile.prototype))).toBe(false);
    expect(JsonFile.is(null)).toBe(false);
    const parts = [SPEC_BRIEF, SPEC_BRIEF.names, SPEC_BRIEF.allow, SPEC_BRIEF.allow[0], SPEC_BRIEF.allow[0]?.path, SPEC_BRIEF.items, SPEC_BRIEF.items[0], SPEC_BRIEF.items[0]?.path, PLUGINS, PLUGINS.refuses, AGENT_FILES];
    expect(parts.map((part) => Object.isFrozen(part))).toEqual(parts.map(() => true));
    expect(() => (SPEC_BRIEF.items as Items[]).pop()).toThrow(TypeError);
  });
});

type Items = shapes.Items;
