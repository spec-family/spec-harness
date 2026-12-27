import { readdirSync, readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { parse as babelParse } from '@babel/parser';
import { describe, expect, it } from 'vitest';

import {
  AGENT_HOOKS,
  GUARD_HOOK,
  mergeAgentHooks,
  mergeClaudeSettings,
  mergeCodexHooks,
  mergeMcp,
  mergeSpecBrief,
  mergeSpecGraph,
  withOnFailure,
  withPassOver,
  withSessionStart,
  withTurnReport,
} from '../src/configure.js';
import * as index from '../src/index.js';
import * as shapes from '../src/shape.js';
import { AGENT_FILES, CODEX, isRecord, JsonFile, kindChange, MCP, SETTINGS, SPEC_BRIEF, SPEC_GRAPH, UnreadShape, type Path } from '../src/shape.js';

// Beside tests/unit, not in it: finding every merge reads src/ from the disk,
// which the unit suite never does (tests/source.test.ts).

type Json = Record<string, unknown>;

/**
 * One run of a merge: the file it writes, a seed it writes to, and the
 * merge called as setup.ts calls it. A path in `sets` is one the merge
 * writes its own value to whatever a person wrote there, with why; the
 * kind check still holds it.
 */
interface Run {
  readonly label: string;
  readonly file: JsonFile;
  readonly seed: Json;
  readonly run: (current: Json) => Json | null;
  /** The paths beyond its seed the run reads or writes, so that a trace that loses a read fails. */
  readonly reaches: readonly Path[];
  readonly sets?: { readonly at: (path: Path) => boolean; readonly reason: string };
}

const BLOCKED = { at: (path: Path) => path.at(-1) === 'onFailure' && path[0] === 'hooks', reason: '--block-on-failure asks for "block" on every guard hook' };

/** The line of 0.24.0 to 0.30.0 for an agent that names no project's directory. */
const lineThroughGit = (agent: string): string => `node "$(git rev-parse --show-toplevel)/node_modules/@spec-family/spec-harness/bin/spec-harness.js" hook ${agent}`;

/** A guard hook as 0.26.0 wrote it, before GitHub Copilot's pass-over. */
const BARE_GUARD: Json = Object.fromEntries(Object.entries(GUARD_HOOK).filter(([key]) => key !== 'bash' && key !== 'powershell'));

/** A person's settings: a hook of their own under the events init writes, and keys init never reads. */
const PERSON_SETTINGS: Json = {
  permissions: { allow: ['Bash(ls)'], deny: [] },
  hooks: {
    PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo', timeout: 5 }] }],
    Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }],
  },
  model: 'x',
};

const guardedSettings = (): Json => mergeClaudeSettings(clone(PERSON_SETTINGS))!;

/**
 * Every merge init runs, each with the runs that write. The discovery below
 * holds this list to the source: a merge added to src/ fails until a run of
 * it is here, or a reason it is none.
 */
const SCENARIOS: Readonly<Record<string, readonly Run[]>> = {
  mergeClaudeSettings: [{ label: 'a person\'s settings', file: SETTINGS, seed: PERSON_SETTINGS, reaches: [['hooks', 'PostToolUse'], ['hooks', 'PreToolUse', 0, 'hooks', 0, 'args'], ['hooks', 'SessionStart']], run: (current) => mergeClaudeSettings(current) }],
  withSessionStart: [
    {
      label: 'the guard written',
      file: SETTINGS,
      seed: guardedSettings(),
      reaches: [['hooks', 'PostToolUse', 0, 'hooks', 0, 'onFailure'], ['hooks', 'PreToolUse', 0, 'hooks', 0, 'args'], ['hooks', 'PreToolUse', 1, 'hooks', 0, 'onFailure'], ['hooks', 'SessionStart']],
      run: (current) => withSessionStart(current, () => false),
    },
  ],
  withOnFailure: [{ label: 'the guard written', file: SETTINGS, seed: guardedSettings(), reaches: [['hooks', 'PostToolUse', 0, 'hooks', 0, 'onFailure'], ['hooks', 'PreToolUse', 1, 'hooks', 0, 'onFailure'], ['hooks', 'SessionStart']], run: withOnFailure, sets: BLOCKED }],
  withPassOver: [
    {
      label: "a guard without Copilot's pass-over",
      file: SETTINGS,
      seed: { ...PERSON_SETTINGS, hooks: { PreToolUse: [{ matcher: 'Edit', hooks: [BARE_GUARD, { type: 'command', command: 'echo' }] }], PostToolUse: [{ hooks: [BARE_GUARD] }] } },
      reaches: [
        ['hooks', 'PostToolUse', 0, 'hooks', 0, 'bash'],
        ['hooks', 'PostToolUse', 0, 'hooks', 0, 'powershell'],
        ['hooks', 'PreToolUse', 0, 'hooks', 0, 'bash'],
        ['hooks', 'PreToolUse', 0, 'hooks', 0, 'powershell'],
        ['hooks', 'SessionStart'],
        ['hooks', 'Stop'],
      ],
      run: withPassOver,
    },
  ],
  withTurnReport: [{ label: 'a person\'s turn-end hook', file: SETTINGS, seed: PERSON_SETTINGS, reaches: [['hooks', 'Stop', 0, 'hooks', 0, 'args']], run: (current) => withTurnReport(current, () => false) }],
  mergeMcp: [{ label: 'a server of their own', file: MCP, seed: { mcpServers: { other: { command: 'x', args: ['y'], env: { A: '1' } } }, inputs: [] }, reaches: [['mcpServers', 'spec-harness']], run: mergeMcp }],
  mergeCodexHooks: [
    {
      label: 'a hook of their own',
      file: CODEX,
      seed: { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo' }] }], Stop: [] } },
      reaches: [],
      run: (current) => mergeCodexHooks(current, ['Edit']),
    },
    {
      label: 'the lines an earlier init wrote',
      file: CODEX,
      seed: { hooks: { PreToolUse: [{ matcher: 'apply_patch', hooks: [{ type: 'command', command: lineThroughGit('codex'), commandWindows: 'node node_modules/@spec-family/spec-harness/bin/spec-harness.js hook codex', timeout: 90 }] }], Stop: [] } },
      reaches: [
        ['hooks', 'PreToolUse', 0, 'command'],
        ['hooks', 'PreToolUse', 0, 'commandWindows'],
        ['hooks', 'PreToolUse', 0, 'hooks', 0, 'hooks'],
      ],
      run: (current) => mergeCodexHooks(current),
    },
  ],
  mergeAgentHooks: AGENT_HOOKS.flatMap((hooks) =>
    [
      { label: hooks.name, command: 'echo', reads: ['hooks'] },
      { label: `${hooks.name}, the line an earlier init wrote`, command: lineThroughGit(hooks.agent), reads: ['hooks', 'commandWindows'] },
    ].map(({ label, command, reads }) => {
      const listed = { [hooks.event]: [{ command, matcher: 'x' }], other: [1] };
      return {
        label,
        file: AGENT_FILES[hooks.agent],
        seed: hooks.under === null ? { ...listed, extra: { a: 1 } } : { version: 1, [hooks.under]: listed },
        reaches: reads.map((key) => [...(hooks.under === null ? [] : [hooks.under]), hooks.event, 0, key]),
        run: (current: Json) => mergeAgentHooks(current, hooks),
      };
    }),
  ),
  mergeSpecBrief: [
    {
      label: 'a plugin of their own, and a null base',
      file: SPEC_BRIEF,
      seed: { $schema: 'x', briefs: 'docs/briefs', plugins: ['other', { module: 'm', options: { a: [1] } }], archiving: { base: null, archive: 'docs/archive' } },
      reaches: [],
      run: (current) => mergeSpecBrief(current, 'main'),
    },
  ],
  mergeSpecGraph: [
    { label: 'a pattern of their own', file: SPEC_GRAPH, seed: { historyPatterns: ['docs/old/**'], rules: { a: [1] } }, reaches: [], run: (current) => mergeSpecGraph(current, 'docs/archive/**') },
  ],
};

/** What src/ exports that a discovery of merges finds, or src/index.ts exports, and is no merge: each with why. */
const NOT_A_MERGE: Readonly<Record<string, string>> = {
  withWritingTools: 'a matcher with the writing tools added, a string; it reads no document',
  graphReadsBriefs: "a read: whether spec-graph's configuration covers the briefs; it returns a boolean",
  withBudget: 'a time bound on work',
  mergeBase: "git's merge base of two commits",
  withWorktree: 'a temporary worktree for work, always removed',
  main: 'the command line; init writes through setup.ts, whose every configuration passes Checked.write',
  run: 'the command line, as main runs it',
  version: "the package's version",
  UsageError: 'an error class',
  SiblingOutputError: 'an error class',
  ConfigError: 'an error class',
  audit: 'judges a round from facts gathered; writes nothing',
  describeMeasured: 'words for an audit',
  briefIdFromBranch: 'reads a branch name',
  briefIdsFromBranch: 'reads a branch name',
  idFromBranch: 'reads a branch name',
  sameId: 'compares two ids',
  templateError: 'checks a branch template',
  findActive: "picks the active brief from spec-brief's answer",
  parseBriefList: "reads spec-brief's answer",
  parseConfig: "reads spec-harness's configuration; init writes it through Checked.write",
  renderContext: 'the context packet, as text',
  formatFindings: 'findings, as text',
  formatGithub: 'findings, as GitHub annotations',
  formatGitlab: 'findings, as GitLab Code Quality',
  formatSarif: 'findings, as SARIF',
  decide: "the guard's decision",
  claudeResponse: "the hook's answer, in Claude Code's language",
  gitResponse: "the hook's answer, in git's",
  parseClaudeHook: "reads Claude Code's hook input",
  readJUnit: 'reads a JUnit report',
  diffManifest: 'compares two manifests',
  ecosystemOf: "names a manifest's ecosystem",
  manifestMatcher: 'matches manifest paths',
  readManifest: 'reads a manifest',
  readManifestNames: 'reads the dependency names of a manifest',
  classify: "classifies a probe's run",
  readProbes: 'reads the probe set',
  renderEvidence: "a probe's evidence, as text",
  verdictOf: "a probe's verdict",
  createReader: 'reads documents',
  addRulingRow: "a ruling row added to the rulings document's text, which the harness writes and a person signs",
  nextId: 'the next escalation id',
  pathsOf: 'the paths a ruling names',
  readRulings: 'reads the rulings document',
  renderMemo: 'a ruling memo, as text',
  renderRow: 'a ruling row, as text',
  buildContext: 'gathers the context packet',
  checkPaths: 'judges paths against the brief',
  checkRulings: "checks rulings; writes the harness's own state through the writers tests/source.test.ts lists",
  raiseEscalation: "writes an escalation request, the harness's own state",
  recordRuling: 'writes a ruling row, which the harness writes and a person signs',
  resolveBase: 'names the base branch',
  runAudit: 'runs the audit',
  mcpServer: "the server entry init writes, made whole from the project's directory; it reads no document",
};

function clone<T>(value: T): T {
  return structuredClone(value);
}

const key = (path: Path): string => JSON.stringify(path);

function at(document: unknown, path: Path): unknown {
  return path.reduce<unknown>((value, step) => (isRecord(value) || Array.isArray(value) ? (value as Record<string | number, unknown>)[step] : undefined), document);
}

function injected(seed: Json, path: Path, value: unknown): Json {
  const copy = clone(seed);
  const parent = at(copy, path.slice(0, -1)) as Record<string | number, unknown>;
  parent[path.at(-1)!] = clone(value);
  return copy;
}

/** The value injected is all there at its path: each key of an object and each item of a list where it was, the merge's own beside them. */
function keeps(value: unknown, written: unknown): boolean {
  if (Array.isArray(value)) return Array.isArray(written) && written.length >= value.length && value.every((item, index) => keeps(item, written[index]));
  if (isRecord(value)) return isRecord(written) && Object.keys(value).every((name) => Object.hasOwn(written, name) && keeps(value[name], written[name]));
  return Object.is(value, written);
}

/**
 * The seed behind a Proxy that records what a merge reads of it: the
 * string keys of an object, as `get`, `has` and `ownKeys` read them, there
 * or not, and the indices of a list that are there. It records no length,
 * no method and no Symbol, and wraps each value it returns, so a read
 * below is recorded at its own path. It records only while `live` says so.
 */
function traced(value: unknown, path: Path, reads: Map<string, Path>, live: () => boolean): unknown {
  const note = (at: Path): void => {
    if (live()) reads.set(key(at), at);
  };
  if (Array.isArray(value)) {
    return new Proxy(value, {
      get(target, name, receiver) {
        if (typeof name !== 'string' || !/^\d+$/.test(name) || Number(name) >= target.length) return Reflect.get(target, name, receiver);
        note([...path, Number(name)]);
        return traced(target[Number(name)], [...path, Number(name)], reads, live);
      },
    });
  }
  if (!isRecord(value)) return value;
  const named = (target: Json, name: string | symbol): name is string => typeof name === 'string' && (Object.hasOwn(target, name) || !(name in Object.prototype || name === 'toJSON'));
  return new Proxy(value, {
    get(target, name, receiver) {
      if (!named(target, name)) return Reflect.get(target, name, receiver);
      note([...path, name]);
      return Object.hasOwn(target, name) ? traced(target[name], [...path, name], reads, live) : undefined;
    },
    has(target, name) {
      if (named(target, name)) note([...path, name]);
      return Reflect.has(target, name);
    },
    ownKeys(target) {
      for (const name of Object.keys(target)) note([...path, name]);
      return Reflect.ownKeys(target);
    },
  });
}

/** The paths where `written` differs from `seed`, the highest of each: a key added or gone, a value changed, a list of another length. */
function differs(seed: unknown, written: unknown, path: Path, found: Map<string, Path>): void {
  if (isRecord(seed) && isRecord(written)) {
    for (const name of new Set([...Object.keys(seed), ...Object.keys(written)])) {
      if (Object.hasOwn(seed, name) && Object.hasOwn(written, name)) differs(seed[name], written[name], [...path, name], found);
      else found.set(key([...path, name]), [...path, name]);
    }
    return;
  }
  if (Array.isArray(seed) && Array.isArray(written)) {
    for (let index = 0; index < Math.min(seed.length, written.length); index++) differs(seed[index], written[index], [...path, index], found);
    if (seed.length !== written.length) found.set(key(path), path);
    return;
  }
  if (!isDeepStrictEqual(seed, written)) found.set(key(path), path);
}

/** The paths a run reads of its seed, and where what it writes differs from it. */
function candidates({ seed, run }: Run): Path[] {
  const reads = new Map<string, Path>();
  let live = true;
  const written = run(traced(clone(seed), [], reads, () => live) as Json);
  live = false;
  expect(written, 'a run writes its seed').not.toBeNull();
  differs(seed, JSON.parse(JSON.stringify(written)), [], reads);
  return [...reads.values()].filter((path) => path.length > 0);
}

/** Every path of a document below its root: each value's, and each of its entries'. */
function pathsOf(value: unknown, path: Path): Path[] {
  const below = Array.isArray(value) ? value.map((item, index) => pathsOf(item, [...path, index])) : isRecord(value) ? Object.entries(value).map(([name, item]) => pathsOf(item, [...path, name])) : [];
  return [...(path.length > 0 ? [path] : []), ...below.flat()];
}

const INJECTED: readonly unknown[] = ['x', 3, true, null, ['x'], { x: 1 }];

/** Whether `path` is `above` or under it. */
const under = (path: Path, above: Path): boolean => isDeepStrictEqual(path.slice(0, above.length), above);

/** Whether a refusal above `path` is an item shape's of the file, which refuses the whole entry or list it reads (§4), at or under the path the file declares it at. */
const itemAbove = (file: JsonFile, refused: Path, path: Path): boolean => under(path, refused) && file.items.some((item) => under(refused, item.path));

/** How a run kept what a person wrote: it wrote nothing, threw, kept the value, set its own value where it says why, or filled a null its file allows. */
type Kept = 'nothing' | 'refused' | 'kept' | 'set' | 'filled';

/** How a run of a merge on `current`, with `value` at `path`, keeps what was there, or what it lost. */
function outcome(scenario: Run, current: Json, path: Path, value: unknown): { readonly kept: Kept } | { readonly lost: string } {
  let written: Json | null;
  try {
    written = scenario.run(current);
  } catch (error) {
    if (error instanceof UnreadShape && (under(error.path, path) || itemAbove(scenario.file, error.path, path))) return { kept: 'refused' };
    return { lost: `threw ${String(error)}` };
  }
  if (written === null) return { kept: 'nothing' };
  const changed = kindChange(scenario.file, current, written);
  if (changed !== null) return { lost: `changed a kind: ${changed.message}` };
  const there = at(written, path);
  if (keeps(value, there)) return { kept: 'kept' };
  if (scenario.sets?.at(path) === true) return { kept: 'set' };
  const filled = scenario.file.allow.some((allowance) => allowance.change === 'null-filled' && isDeepStrictEqual(allowance.path, path) && value === null);
  return filled ? { kept: 'filled' } : { lost: `wrote ${JSON.stringify(there)}` };
}

describe('every merge init runs', () => {
  it('is found in src/ and in what src/index.ts exports, and is a scenario here or no merge, with a reason', () => {
    const found = new Set<string>();
    for (const path of sources()) {
      for (const name of mergesIn(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'))) found.add(name);
    }
    for (const [name, value] of Object.entries(index)) {
      if (typeof value === 'function') found.add(name);
    }
    const scenarios = Object.keys(SCENARIOS);
    expect(scenarios.filter((name) => name in NOT_A_MERGE)).toEqual([]);
    expect([...found].sort()).toEqual([...scenarios, ...Object.keys(NOT_A_MERGE)].sort());
    expect(Object.values(NOT_A_MERGE).every((reason) => reason.length > 0)).toBe(true);
  });

  it('finds a merge by its name, or by a first parameter of a JSON object, by any local name of the type', () => {
    const source = [
      'type Json = Record<string, unknown>;',
      'type Settings = Json;',
      'type Other = Record<string, string>;',
      'export function mergeA(x: string) {}',
      'export const withB = (x: number) => x;',
      'export function c(current: Json) {}',
      'export function d(current: Settings, x: number) {}',
      'export function e(current: Readonly<Json>) {}',
      'export function f(current: Other) {}',
      'export function merger() {}',
      'function mergeG(current: Json) {}',
      'export const h = 3;',
      'export async function withI() {}',
    ].join('\n');
    expect(mergesIn(source).sort()).toEqual(['c', 'd', 'e', 'mergeA', 'withB', 'withI']);
  });

  it("loses nothing a person wrote at any path it reads or writes: it writes nothing, keeps the value, or throws an UnreadShape at or under the path", () => {
    const losses: string[] = [];
    const reached = new Map<string, Set<Kept>>();
    for (const [name, scenarios] of Object.entries(SCENARIOS)) {
      for (const scenario of scenarios) {
        const paths = candidates(scenario);
        const ways = new Set<Kept>();
        reached.set(`${name}, ${scenario.label}`, ways);
        for (const path of paths) {
          for (const value of INJECTED) {
            const found = outcome(scenario, injected(scenario.seed, path, value), path, value);
            if ('lost' in found) losses.push(`${name}, ${scenario.label}: ${JSON.stringify(value)} at ${key(path)} ${found.lost}`);
            else ways.add(found.kept);
          }
        }
      }
    }
    expect(losses).toEqual([]);
    // Every run keeps a value injected and refuses one, but where this says why it refuses none; a path a run sets, and a null its file fills, is reached where it is declared.
    const NEVER_REFUSED: Readonly<Record<string, string>> = {
      withPassOver: 'it writes only into a guard hook with neither "bash" nor "powershell", the two keys it adds, so no value of a person\'s stands where it writes',
    };
    const declared = Object.entries(SCENARIOS).flatMap(([name, scenarios]) =>
      scenarios.map((scenario) => {
        const filled = scenario.file.allow.some((allowance) => allowance.change === 'null-filled');
        const ways: Kept[] = ['kept', ...(name in NEVER_REFUSED ? [] : ['refused' as const]), ...(scenario.sets === undefined ? [] : ['set' as const]), ...(filled ? ['filled' as const] : [])];
        return `${name}, ${scenario.label}: ${ways.sort().join(' ')}`;
      }),
    );
    expect([...reached].map(([name, ways]) => `${name}: ${[...ways].filter((way) => way !== 'nothing').sort().join(' ')}`)).toEqual(declared);
  });

  it('reaches every path of its seed, as the kind check walks it, and beyond the seed the paths each run lists', () => {
    for (const [name, scenarios] of Object.entries(SCENARIOS)) {
      for (const scenario of scenarios) {
        const expected = [...pathsOf(scenario.seed, []), ...scenario.reaches].map(key).sort();
        expect(candidates(scenario).map(key).sort(), `${name}, ${scenario.label}`).toEqual(expected);
      }
    }
  });

  it('refuses each sample of each item shape a file declares, at the path the shape names, in every scenario that writes the file', () => {
    /** Where each declared item shape refuses its samples. A declared shape not listed here fails. */
    const REFUSED_AT: Readonly<Record<string, Path>> = {
      'spec-brief ["plugins"]': ['plugins', 0],
      'spec-graph ["historyPatterns"]': ['historyPatterns'],
    };
    const files = Object.values(shapes).flatMap((value) => (value instanceof JsonFile ? [value] : isRecord(value) ? Object.values(value).filter((file) => file instanceof JsonFile) : []));
    const declared = files.flatMap((file) => file.items.map((item) => ({ file, item, name: `${file.reader} ${key(item.path)}` })));
    expect(declared.map(({ name }) => name).sort()).toEqual(Object.keys(REFUSED_AT).sort());
    for (const { file, item, name } of declared) {
      const scenarios = Object.values(SCENARIOS)
        .flat()
        .filter((scenario) => scenario.file === file);
      expect(scenarios.length, `${name} is reached`).toBeGreaterThan(0);
      expect(item.shape.refuses.length).toBeGreaterThan(0);
      for (const scenario of scenarios) {
        for (const sample of item.shape.refuses) {
          let thrown: unknown = null;
          try {
            scenario.run(injected(scenario.seed, item.path, sample));
          } catch (error) {
            thrown = error;
          }
          expect(thrown, `${name}: ${JSON.stringify(sample)}`).toBeInstanceOf(UnreadShape);
          expect((thrown as UnreadShape).path, `${name}: ${JSON.stringify(sample)}`).toEqual(REFUSED_AT[name]);
        }
      }
    }
  });

  it('records the reads of a merge, there or not, and the indices of a list that are there, and nothing else', () => {
    const reads = new Map<string, Path>();
    const seed = traced({ a: { b: [1, { c: 2 }] }, d: 'x' }, [], reads, () => true) as Json;
    const a = seed['a'] as Json;
    const list = a['b'] as unknown[];
    void list.length;
    void list[1];
    void list[5];
    void ('e' in seed);
    void seed['toString'];
    void Object.keys(a);
    void String(seed);
    expect([...reads.keys()].sort()).toEqual(['["a","b",1]', '["a","b"]', '["a"]', '["e"]'].sort());
    expect(isDeepStrictEqual(JSON.parse(JSON.stringify(seed)), { a: { b: [1, { c: 2 }] }, d: 'x' })).toBe(true);
  });
});

/** The sources in src/, the vendored copies left out: they hold no merge of init's. */
function sources(): string[] {
  return readdirSync(new URL('../src', import.meta.url), { recursive: true, encoding: 'utf8' })
    .map((path) => posix.join('src', path.replaceAll('\\', '/')))
    .filter((path) => path.endsWith('.ts') && !path.startsWith('src/vendor/'));
}

interface AstNode {
  readonly type: string;
  readonly [key: string]: unknown;
}

const isNode = (value: unknown): value is AstNode => typeof value === 'object' && value !== null && typeof (value as { type?: unknown }).type === 'string';

/**
 * The exported functions of a source, and its exported `const` functions,
 * that a merge would be: one named merge or with and a capital, or one
 * whose first parameter is a JSON object, `Json` or a local name of it,
 * read as given or as Readonly.
 */
function mergesIn(source: string): string[] {
  const body = (babelParse(source, { sourceType: 'module', plugins: ['typescript'] }).program as unknown as AstNode)['body'] as AstNode[];
  const aliases = new Set(['Json']);
  const isJson = (type: unknown): boolean => {
    if (!isNode(type) || type.type !== 'TSTypeReference' || !isNode(type['typeName'])) return false;
    const name = String(type['typeName']['name']);
    const parameters = isNode(type['typeArguments']) ? (type['typeArguments']['params'] as AstNode[]) : [];
    if (name === 'Readonly') return isJson(parameters[0]);
    if (name === 'Record') return parameters[0]?.type === 'TSStringKeyword' && parameters[1]?.type === 'TSUnknownKeyword';
    return aliases.has(name);
  };
  for (const statement of body) {
    if (statement.type === 'TSTypeAliasDeclaration' && isJson(statement['typeAnnotation'])) aliases.add(String((statement['id'] as AstNode)['name']));
  }
  const merges: string[] = [];
  const consider = (name: string, fn: AstNode): void => {
    const first = (fn['params'] as AstNode[])[0];
    const annotation = isNode(first?.['typeAnnotation']) ? first['typeAnnotation']['typeAnnotation'] : null;
    if (/^(merge|with)[A-Z]/.test(name) || isJson(annotation)) merges.push(name);
  };
  for (const statement of body) {
    const declaration = statement.type === 'ExportNamedDeclaration' && isNode(statement['declaration']) ? statement['declaration'] : null;
    if (declaration?.type === 'FunctionDeclaration') consider(String((declaration['id'] as AstNode)['name']), declaration);
    if (declaration?.type !== 'VariableDeclaration') continue;
    for (const declarator of declaration['declarations'] as AstNode[]) {
      const init = declarator['init'];
      if (isNode(init) && (init.type === 'ArrowFunctionExpression' || init.type === 'FunctionExpression')) consider(String((declarator['id'] as AstNode)['name']), init);
    }
  }
  return merges;
}
