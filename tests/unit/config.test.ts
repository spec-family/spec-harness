import { describe, expect, it } from 'vitest';

import { BUILT_IN_TOOLS, CONFIG_FILE, ConfigError, configFromText, DEFAULT_CONFIG, DEFAULT_MANIFESTS, parseConfig, SIBLINGS } from '../../src/config.js';
import { CALLABLE_TOOLS, COPILOT_WRITING_TOOLS, CURSOR_WRITING_TOOLS, DEVIN_WRITING_TOOLS, GEMINI_WRITING_TOOLS, READING_TOOLS, WRITING_TOOLS } from '../../src/hooks.js';

function refusal(raw: unknown, file?: string): string {
  try {
    if (file === undefined) parseConfig(raw);
    else parseConfig(raw, file);
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as Error).name).toBe('ConfigError');
    return (error as Error).message;
  }
  throw new Error('parseConfig accepted the configuration');
}

describe('the defaults', () => {
  it('are what an empty file or a bare schema reference means', () => {
    expect(parseConfig({})).toEqual(DEFAULT_CONFIG);
    expect(parseConfig({ $schema: './schema.json' })).toEqual(DEFAULT_CONFIG);
    expect(CONFIG_FILE).toBe('.spec-harness.json');
    expect(SIBLINGS).toEqual(['spec-brief', 'spec-graph', 'spec-guard']);
  });

  it('are the ones the reference documents (docs/reference/configuration.md)', () => {
    expect(DEFAULT_CONFIG.branches).toEqual(['brief/{id}', 'brief-{id}', '*/brief/{id}', '*/brief-{id}']);
    expect(DEFAULT_CONFIG.outOfScope).toBe('warn');
    expect(DEFAULT_CONFIG.base).toBeNull();
    expect(DEFAULT_CONFIG.rulings).toEqual({ section: 'Rulings', allowedSigners: '.github/allowed_signers' });
    expect(DEFAULT_CONFIG.context.budget).toBe(60_000);
    expect(DEFAULT_CONFIG.assertions.premises).toEqual(['The Defect, Measured', 'Premises', 'Preconditions']);
    expect(DEFAULT_CONFIG.probes).toEqual({ runs: 2, timeout: 600 });
    expect(DEFAULT_CONFIG.tools).toEqual({ 'spec-brief': null, 'spec-graph': null, 'spec-guard': null });
    // requirements-dev.txt is a requirements file too; the reference's page on audit says requirements*.txt.
    expect(DEFAULT_MANIFESTS).toEqual([
      'package.json',
      'Cargo.toml',
      'go.mod',
      'pyproject.toml',
      'requirements*.txt',
      'Directory.Packages.props',
      '*.csproj',
      '*.fsproj',
      '*.vbproj',
      'Gemfile',
    ]);
    expect(DEFAULT_CONFIG.dependencies.manifests).toBe(DEFAULT_MANIFESTS);
  });
});

describe('every key', () => {
  it('reads branches, outOfScope and base', () => {
    const config = parseConfig({ branches: ['work/{id}'], outOfScope: 'deny', base: 'origin/trunk' });
    expect(config.branches).toEqual(['work/{id}']);
    expect(config.outOfScope).toBe('deny');
    expect(config.base).toBe('origin/trunk');
    expect(parseConfig({ outOfScope: 'ask' }).outOfScope).toBe('ask');
    expect(parseConfig({ outOfScope: 'warn' }).outOfScope).toBe('warn');
    expect(parseConfig({ base: null }).base).toBeNull();
  });

  it('reads protectHarness, deny where it is not set and off where it is set to null, says whether it is set, and refuses any other value', () => {
    expect(DEFAULT_CONFIG).toMatchObject({ protectHarness: 'deny', protectHarnessSet: false });
    expect(parseConfig({})).toMatchObject({ protectHarness: 'deny', protectHarnessSet: false });
    expect(parseConfig({ protectHarness: 'ask' })).toMatchObject({ protectHarness: 'ask', protectHarnessSet: true });
    expect(parseConfig({ protectHarness: 'deny' })).toMatchObject({ protectHarness: 'deny', protectHarnessSet: true });
    expect(parseConfig({ protectHarness: null })).toMatchObject({ protectHarness: null, protectHarnessSet: true });
    for (const value of ['warn', true, 'Deny']) expect(refusal({ protectHarness: value }), String(value)).toBe('.spec-harness.json: "protectHarness" must be "ask", "deny" or null');
  });

  it('reads rulings, keeping the default of a key it leaves out', () => {
    expect(parseConfig({ rulings: { section: 'Decisions' } }).rulings).toEqual({ section: 'Decisions', allowedSigners: '.github/allowed_signers' });
    expect(parseConfig({ rulings: { allowedSigners: 'SIGNERS' } }).rulings).toEqual({ section: 'Rulings', allowedSigners: 'SIGNERS' });
    expect(parseConfig({ rulings: {} }).rulings).toEqual(DEFAULT_CONFIG.rulings);
  });

  it('reads dependencies, context, assertions and probes', () => {
    expect(parseConfig({ dependencies: { manifests: ['package.json'] } }).dependencies.manifests).toEqual(['package.json']);
    expect(parseConfig({ dependencies: { manifests: [] } }).dependencies.manifests).toEqual([]);
    expect(parseConfig({ dependencies: {} }).dependencies).toEqual(DEFAULT_CONFIG.dependencies);
    expect(parseConfig({ context: { budget: 1 } }).context.budget).toBe(1);
    expect(parseConfig({ context: {} }).context).toEqual(DEFAULT_CONFIG.context);
    expect(parseConfig({ assertions: { premises: ['Before'] } }).assertions.premises).toEqual(['Before']);
    expect(parseConfig({ assertions: {} }).assertions).toEqual(DEFAULT_CONFIG.assertions);
    expect(parseConfig({ probes: { runs: 5 } }).probes).toEqual({ runs: 5, timeout: 600 });
    expect(parseConfig({ probes: { timeout: 30 } }).probes).toEqual({ runs: 2, timeout: 30 });
    expect(parseConfig({ probes: { runs: 1, timeout: 1 } }).probes).toEqual({ runs: 1, timeout: 1 });
  });

  it('reads a tool command, and null as "find it"', () => {
    const config = parseConfig({ tools: { 'spec-brief': ['node', 'x.js'], 'spec-guard': null } });
    expect(config.tools).toEqual({ 'spec-brief': ['node', 'x.js'], 'spec-graph': null, 'spec-guard': null });
    expect(parseConfig({ tools: { 'spec-graph': ['spec-graph'] } }).tools['spec-graph']).toEqual(['spec-graph']);
    // The defaults are not shared with the configuration that changed them.
    expect(DEFAULT_CONFIG.tools['spec-brief']).toBeNull();
  });
});

describe('the file as text', () => {
  it('reads past a byte order mark, as spec-brief and spec-graph do, and refuses what is not JSON, naming the file', () => {
    const mark = String.fromCharCode(0xfeff);
    expect(configFromText(`${mark}{ "base": "trunk" }\n`).base).toBe('trunk');
    expect(configFromText('{ "outOfScope": "deny" }').outOfScope).toBe('deny');
    expect(() => configFromText(`${mark}${mark}{}`)).toThrow(/^\.spec-harness\.json is not valid JSON: /);
    expect(() => configFromText('{', 'custom.json')).toThrow(ConfigError);
    expect(() => configFromText('{', 'custom.json')).toThrow(/^custom\.json is not valid JSON: /);
    expect(() => configFromText('[]', 'custom.json')).toThrow(/^custom\.json must hold a JSON object$/);
  });
});

describe('every refusal', () => {
  it('refuses what is not an object, naming the file', () => {
    expect(refusal([])).toBe('.spec-harness.json must hold a JSON object');
    expect(refusal(null)).toBe('.spec-harness.json must hold a JSON object');
    expect(refusal('x', 'custom.json')).toBe('custom.json must hold a JSON object');
  });

  it('refuses an unknown key at every level, listing the keys there are', () => {
    expect(refusal({ outofscope: 'warn' })).toBe(
      '.spec-harness.json: unknown key "outofscope"; the keys are $schema, branches, outOfScope, base, rulings, dependencies, context, assertions, probes, tools, turnReport, protectHarness, writingTools',
    );
    expect(refusal({ rulings: { signers: 'x' } })).toBe('.spec-harness.json: "rulings": unknown key "signers"; the keys are section, allowedSigners');
    expect(refusal({ dependencies: { manifest: [] } })).toBe('.spec-harness.json: "dependencies": unknown key "manifest"; the keys are manifests');
    expect(refusal({ context: { limit: 5 } })).toBe('.spec-harness.json: "context": unknown key "limit"; the keys are budget');
    expect(refusal({ assertions: { goals: [] } })).toBe('.spec-harness.json: "assertions": unknown key "goals"; the keys are premises');
    expect(refusal({ probes: { retries: 1 } })).toBe('.spec-harness.json: "probes": unknown key "retries"; the keys are runs, timeout');
    expect(refusal({ tools: { 'spec-lint': ['x'] } })).toBe(
      '.spec-harness.json: "tools": unknown key "spec-lint"; the keys are spec-brief, spec-graph, spec-guard',
    );
  });

  it('refuses branches that are not a non-empty list of usable templates', () => {
    const list = '.spec-harness.json: "branches" must be a non-empty list of templates';
    expect(refusal({ branches: [] })).toBe(list);
    expect(refusal({ branches: 'brief/{id}' })).toBe(list);
    expect(refusal({ branches: [7] })).toBe(list);
    expect(refusal({ branches: ['brief/{id}', 'brief/'] })).toBe('.spec-harness.json: "branches": "brief/" must contain {id} exactly once');
    expect(refusal({ branches: ['{id}-x'] })).toContain('must end with {id}');
  });

  it('refuses an outOfScope it does not know', () => {
    expect(refusal({ outOfScope: 'block' })).toBe('.spec-harness.json: "outOfScope" must be "warn", "ask" or "deny"');
    expect(refusal({ outOfScope: null })).toBe('.spec-harness.json: "outOfScope" must be "warn", "ask" or "deny"');
  });

  it('refuses a base that is empty or not a string', () => {
    expect(refusal({ base: '' })).toBe('.spec-harness.json: "base" must be a non-empty string');
    expect(refusal({ base: '  ' })).toBe('.spec-harness.json: "base" must be a non-empty string');
    expect(refusal({ base: 3 })).toBe('.spec-harness.json: "base" must be a non-empty string');
  });

  it('refuses a section that is not an object, and each of its values', () => {
    for (const key of ['rulings', 'dependencies', 'context', 'assertions', 'probes', 'tools']) {
      expect(refusal({ [key]: [] })).toBe(`.spec-harness.json: "${key}" must be an object`);
      expect(refusal({ [key]: 'x' })).toBe(`.spec-harness.json: "${key}" must be an object`);
    }
    expect(refusal({ rulings: { section: '' } })).toBe('.spec-harness.json: "rulings.section" must be a non-empty string');
    expect(refusal({ rulings: { allowedSigners: 1 } })).toBe('.spec-harness.json: "rulings.allowedSigners" must be a non-empty string');
    expect(refusal({ dependencies: { manifests: 'package.json' } })).toBe('.spec-harness.json: "dependencies.manifests" must be a list of file names');
    expect(refusal({ dependencies: { manifests: [1] } })).toBe('.spec-harness.json: "dependencies.manifests" must be a list of file names');
    expect(refusal({ assertions: { premises: 'Premises' } })).toBe('.spec-harness.json: "assertions.premises" must be a list of section names');
  });

  it('refuses numbers that are not whole and at least 1', () => {
    expect(refusal({ context: { budget: 0 } })).toBe('.spec-harness.json: "context.budget" must be a whole number of at least 1');
    expect(refusal({ context: { budget: 1.5 } })).toBe('.spec-harness.json: "context.budget" must be a whole number of at least 1');
    expect(refusal({ context: { budget: '100' } })).toBe('.spec-harness.json: "context.budget" must be a whole number of at least 1');
    expect(refusal({ probes: { runs: -1 } })).toBe('.spec-harness.json: "probes.runs" must be a whole number of at least 1');
    expect(refusal({ probes: { timeout: null } })).toBe('.spec-harness.json: "probes.timeout" must be a whole number of at least 1');
  });

  it('refuses a tool command that is not a list with a first word, suggesting the form that runs on every host', () => {
    // node and the script: npx is a shim Windows cannot start without a shell, and siblings never run through one.
    const message =
      '.spec-harness.json: "tools.spec-brief" must be a command as a list, such as ["node", "node_modules/@spec-family/spec-brief/bin/spec-brief.js"], or null';
    expect(refusal({ tools: { 'spec-brief': [] } })).toBe(message);
    expect(refusal({ tools: { 'spec-brief': ['  ', 'x'] } })).toBe(message);
    expect(refusal({ tools: { 'spec-brief': 'node x.js' } })).toBe(message);
    expect(refusal({ tools: { 'spec-brief': [1] } })).toBe(message);
    expect(refusal({ tools: { 'spec-guard': [] } })).toBe(
      '.spec-harness.json: "tools.spec-guard" must be a command as a list, such as ["node", "node_modules/@spec-family/spec-guard/bin/spec-guard.js"], or null',
    );
  });
});

describe('the report at the end of a turn', () => {
  it('is off unless the configuration turns it on', () => {
    expect(DEFAULT_CONFIG.turnReport).toBe(false);
    expect(parseConfig({}).turnReport).toBe(false);
    expect(parseConfig({ turnReport: null }).turnReport).toBe(false);
    expect(parseConfig({ turnReport: false }).turnReport).toBe(false);
    expect(parseConfig({ turnReport: true }).turnReport).toBe(true);
  });

  it('is turned on by true alone', () => {
    for (const value of ['true', 1, 0, 'yes', {}, []]) expect(refusal({ turnReport: value }), JSON.stringify(value)).toBe('.spec-harness.json: "turnReport" must be true or false');
    expect(refusal({ turnreport: true })).toContain('the keys are $schema, branches, outOfScope, base, rulings, dependencies, context, assertions, probes, tools, turnReport, protectHarness, writingTools');
  });
});

describe('the tools writingTools names', () => {
  const NAMED = '.spec-harness.json: "writingTools" must be an object, each key a tool\'s name and its value the fields that name the files the tool writes';
  const unnamed = (name: string): string => `.spec-harness.json: "writingTools" names ${JSON.stringify(name)}, which is no tool's name: one is 1 to 128 letters, digits, "_", "." and "-"`;
  const fieldsOf = (name: string): string =>
    `.spec-harness.json: "writingTools.${name}" must be a list of the fields of its input that name the files it writes, each once and none empty, such as ["path"]`;

  it('are none unless the configuration names some', () => {
    expect(DEFAULT_CONFIG.writingTools).toEqual({});
    expect(parseConfig({}).writingTools).toEqual({});
    expect(parseConfig({ writingTools: {} }).writingTools).toEqual({});
  });

  it('are each tool by its exact name, with the fields it names, as written', () => {
    const tools = { mcp__fs__write_file: ['path'], 'mcp__fs__move_file': ['source', 'destination'], 'mcp.server-1.write': ['file'], [`m${'x'.repeat(127)}`]: ['p'], A: ['to'] };
    expect(parseConfig({ writingTools: tools }).writingTools).toEqual(tools);
    expect(parseConfig({ writingTools: tools }, 'x.json').writingTools).toEqual(tools);
  });

  it('keep a name every object answers to as an entry of its own, which is read as written', () => {
    const read = configFromText('{ "writingTools": { "__proto__": ["path"], "constructor": ["to"] } }').writingTools;
    expect(Object.keys(read)).toEqual(['__proto__', 'constructor']);
    expect(Object.hasOwn(read, '__proto__')).toBe(true);
    expect(Object.getPrototypeOf(read)).toBe(Object.prototype);
    expect(read['__proto__']).toEqual(['path']);
    expect(read['constructor']).toEqual(['to']);
  });

  it('are an object, naming the file', () => {
    for (const value of [null, [], 'x', 1, true, [['mcp__a', ['path']]]]) expect(refusal({ writingTools: value }), JSON.stringify(value)).toBe(NAMED);
    expect(refusal({ writingTools: [] }, 'x.json')).toBe(NAMED.replace('.spec-harness.json', 'x.json'));
  });

  it('refuse a name no tool has, naming the file', () => {
    for (const name of ['', 'a b', '*x', 'x*', 'a/b', 'a|b', 'a,b', '^a', 'a$', 'a+b', 'a(b)', ' a', 'a\n', 'x'.repeat(129)]) {
      expect(refusal({ writingTools: { [name]: ['path'] } }), JSON.stringify(name)).toBe(unnamed(name));
    }
    expect(refusal({ writingTools: { 'a b': ['path'] } }, 'x.json')).toBe(unnamed('a b').replace('.spec-harness.json', 'x.json'));
  });

  it("refuse each tool some hook reads already, or that writes no file, which is read the agent's own way", () => {
    for (const name of BUILT_IN_TOOLS) {
      expect(refusal({ writingTools: { [name]: ['path'] } }), name).toBe(
        `.spec-harness.json: "writingTools" names ${name}, a tool of an agent's own that the hook reads already or that writes no file: writingTools names the tools no hook reads a path from, such as an MCP server's`,
      );
    }
    expect(refusal({ writingTools: { Edit: ['path'] } }, 'x.json')).toMatch(/^x\.json: "writingTools" names Edit, /);
    // A name is matched by its case, as each agent matches it.
    expect(parseConfig({ writingTools: { edit_file: ['path'], EDIT: ['path'], Bash2: ['path'] } }).writingTools).toEqual({ edit_file: ['path'], EDIT: ['path'], Bash2: ['path'] });
  });

  it('refuse fields that are not a list of distinct names, naming the file and the tool', () => {
    for (const fields of ['path', [], [''], ['path', ''], ['path', 'path'], [1], ['path', 1], null, {}, { 0: 'path' }, true]) {
      expect(refusal({ writingTools: { mcp__fs__write: fields } }), JSON.stringify(fields)).toBe(fieldsOf('mcp__fs__write'));
    }
    expect(refusal({ writingTools: { mcp__fs__write: [] } }, 'x.json')).toBe(fieldsOf('mcp__fs__write').replace('.spec-harness.json', 'x.json'));
    // Each tool is read, the first that is wrong said.
    expect(refusal({ writingTools: { mcp__a: ['path'], mcp__b: 'path', mcp__c: [] } })).toBe(fieldsOf('mcp__b'));
  });

  it("hold every tool a hook reads a path from, by each agent's name, and Claude Code's that read", () => {
    const lists = { WRITING_TOOLS, CALLABLE_TOOLS, READING_TOOLS, COPILOT_WRITING_TOOLS, CURSOR_WRITING_TOOLS, GEMINI_WRITING_TOOLS, DEVIN_WRITING_TOOLS, codex: ['apply_patch', 'Bash'] };
    for (const [list, tools] of Object.entries(lists)) {
      for (const tool of tools) expect(BUILT_IN_TOOLS, `${list}: ${tool}`).toContain(tool);
    }
    // And nothing else: each is one of them.
    expect([...new Set(Object.values(lists).flat())].sort()).toEqual([...BUILT_IN_TOOLS].sort());
  });
});
