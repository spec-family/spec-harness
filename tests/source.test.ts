import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parse as babelParse } from '@babel/parser';
import { describe, expect, it } from 'vitest';

import { minimumsOf } from '../scripts/minimum-siblings.js';
import { pluginDrift, releaseOf } from '../scripts/release.js';
import { ConfigError, parseConfig, SIBLINGS } from '../src/config.js';
import { GUARD_HOOK, mcpServer, mergeClaudeSettings, mergeMcp, PROJECT_DIR, PROJECT_DIR_OR_HERE, withSessionStart } from '../src/configure.js';
import { refusal } from '../src/usage.js';
import { scanMarkdown } from '../src/vendor/spec-core/markdown/index.js';
import { CLAUDE_CODE_MINIMUM, MINIMUM_VERSIONS } from '../src/versions.js';
import { parseOptions } from '../src/workspace.js';
import { PREFIX, VARIABLES } from './temporary.js';

/**
 * Claims the repository makes about itself, checked rather than trusted. This
 * suite is not the unit suite, so it may read the disk and ask git.
 */

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const text = (path: string): string => readFileSync(join(ROOT, path), 'utf8');
const json = (path: string): Record<string, unknown> => JSON.parse(text(path)) as Record<string, unknown>;

function* walk(directory: string): Generator<string> {
  for (const entry of readdirSync(join(ROOT, directory), { withFileTypes: true })) {
    const path = `${directory}/${entry.name}`;
    if (entry.isDirectory()) yield* walk(path);
    else yield path;
  }
}

/** The harness's own source: everything in src/ but the vendored spec-core copies. */
const sources = [...walk('src')].filter((path) => path.endsWith('.ts') && !path.startsWith('src/vendor/'));

function importsOf(path: string): string[] {
  const source = text(path);
  return [...source.matchAll(/(?:\bfrom\s+|\bimport\s*\(\s*|^\s*import\s+)'([^']+)'/gm)].map((match) => match[1] as string);
}

describe('dependencies', () => {
  it('has no runtime dependency', () => {
    const pkg = json('package.json');
    expect(pkg['dependencies'] ?? {}).toEqual({});
    expect(pkg['optionalDependencies']).toBeUndefined();
    expect(pkg['bundleDependencies'] ?? pkg['bundledDependencies']).toBeUndefined();
  });

  it('asks npm for the siblings at the minimums the code holds them to, spec-brief alone required', () => {
    const pkg = json('package.json');
    expect(pkg['peerDependencies']).toEqual(Object.fromEntries(SIBLINGS.map((name) => [`@spec-family/${name}`, `>=${MINIMUM_VERSIONS[name]}`])));
    // A missing spec-graph or spec-guard is reported, never required (ADR-0002).
    expect(pkg['peerDependenciesMeta']).toEqual({ '@spec-family/spec-graph': { optional: true }, '@spec-family/spec-guard': { optional: true } });
  });

  it('has a minimum for each sibling the suite installs, for CI to run the suite at (ADR-0011)', () => {
    // spec-brief and spec-guard are run for real. spec-graph is a script that
    // stands in for it in every test, so there is none to install at either end.
    expect(minimumsOf(json('package.json')['devDependencies'] as Record<string, string>, MINIMUM_VERSIONS)).toEqual(
      (['spec-brief', 'spec-guard'] as const).map((name) => ({ name: `@spec-family/${name}`, version: MINIMUM_VERSIONS[name] })),
    );
  });

  it('has CI install those minimums, check that they are what is installed, and only then run the suite', () => {
    const job = (text('.github/workflows/ci.yml').split('\n  minimum:\n')[1] ?? '').split(/\n  [a-z-]+:\n/)[0] as string;
    const steps = ['specs="$(node scripts/minimum-siblings.ts)"', 'npm install --no-save $specs', 'node scripts/minimum-siblings.ts --installed', 'run: npm test'];
    const found = steps.map((step) => job.indexOf(`${step}\n`));
    expect(found.every((at) => at !== -1), job).toBe(true);
    expect(found).toEqual([...found].sort((a, b) => a - b));
  });

  it('imports nothing but its own modules and Node\'s', () => {
    expect(sources.length).toBeGreaterThan(20);
    const outside = sources.flatMap((path) => importsOf(path).filter((specifier) => !specifier.startsWith('./') && !specifier.startsWith('node:')).map((s) => `${path}: ${s}`));
    expect(outside).toEqual([]);
  });

  it('never imports a sibling tool, which it runs through its command line', () => {
    const everywhere = [...walk('src'), ...walk('tests')].filter((path) => /\.(?:ts|js|mjs)$/.test(path));
    const offenders = everywhere.filter((path) => importsOf(path).some((specifier) => specifier.includes('@spec-family/')));
    expect(offenders).toEqual([]);
  });

  it('reaches the vendored spec-core copies only through their index modules', () => {
    const deep = sources.flatMap((path) =>
      importsOf(path)
        .filter((specifier) => specifier.includes('vendor/spec-core/') && !/vendor\/spec-core\/[a-z]+\/index\.js$/.test(specifier))
        .map((specifier) => `${path}: ${specifier}`),
    );
    expect(deep).toEqual([]);
  });
});

describe('no shell', () => {
  it('starts git and the siblings with an argument vector, never through a shell', () => {
    for (const path of ['src/siblings.ts', 'src/git.ts', 'src/host.ts']) {
      const source = text(path);
      expect(source, path).not.toMatch(/shell:\s*true/);
      // exec and spawn with shell: true read a line as shell syntax; RegExp#exec is not a process.
      expect(source, path).not.toMatch(/(?<![.\w])(?:exec|execSync|spawn|spawnSync)\(/);
      expect(source, path).toMatch(/\bexecFile\(/);
    }
  });
});

/** A node of a source Babel parsed, as far as these tests read one. */
interface AstNode {
  readonly type: string;
  readonly loc: { readonly start: { readonly line: number } };
  readonly [key: string]: unknown;
}

const isNode = (value: unknown): value is AstNode => typeof value === 'object' && value !== null && typeof (value as { type?: unknown }).type === 'string';

/** The keys of a node that hold no code: its comments, among them, are no nodes here. */
const NOT_CODE = new Set(['comments', 'leadingComments', 'trailingComments', 'innerComments', 'loc', 'extra']);

/** Each node of a parsed source, with the nodes it stands in, outermost first. */
function* nodesOf(node: AstNode, around: readonly AstNode[] = []): Generator<{ readonly node: AstNode; readonly around: readonly AstNode[] }> {
  yield { node, around };
  const inner = [...around, node];
  for (const [key, value] of Object.entries(node)) {
    if (NOT_CODE.has(key)) continue;
    for (const child of Array.isArray(value) ? value : [value]) if (isNode(child)) yield* nodesOf(child, inner);
  }
}

/**
 * The name of the function declaration or class method a node stands in,
 * nearest first, or `(module)`. A method is named with its class, as
 * `Checked.of`: src/shape.ts reads and writes JSON in static methods.
 */
function declaredIn(around: readonly AstNode[]): string {
  const index = around.findLastIndex((node) => node.type === 'FunctionDeclaration' || node.type === 'ClassMethod');
  const declaration = around[index];
  if (declaration === undefined) return '(module)';
  if (declaration.type === 'FunctionDeclaration') return String((declaration['id'] as AstNode)['name']);
  const owner = around.slice(0, index).findLast((node) => node.type === 'ClassDeclaration');
  const name = owner === undefined ? '(class)' : String((owner['id'] as AstNode)['name']);
  return `${name}.${String((declaration['key'] as AstNode)['name'])}`;
}

type Parsed = (source: string) => AstNode;

/**
 * The parser Stryker reads a source with, declared as this suite's own, so
 * that a Stryker that stops bringing it leaves this test its parser. It
 * fails closed: a source it cannot read throws, and one read as an empty
 * program finds no parse, which the lists below, never empty, refuse. The
 * program comes with the comments of its file, which `comments` holds.
 */
const parser = async (): Promise<Parsed> => (source) => {
  const { program, comments } = babelParse(source, { sourceType: 'module', plugins: ['typescript'] });
  return { ...program, comments } as unknown as AstNode;
};

/**
 * Each place a source reaches `JSON` for anything but to write it, by the
 * function declaration it stands in: `JSON.parse` called or not, `JSON['parse']`
 * in any quotes, `JSON` taken apart or named again, and `JSON` handed on.
 * Read from the parsed source, so a comment or a string that names it is no
 * place, and any spacing is one.
 */
function jsonReached(parse: Parsed, source: string): string[] {
  const places: string[] = [];
  for (const { node, around } of nodesOf(parse(source))) {
    if (node.type !== 'Identifier' || node['name'] !== 'JSON') continue;
    const parent = around.at(-1);
    const property = parent?.['property'];
    const writes = parent !== undefined && parent.type.endsWith('MemberExpression') && parent['object'] === node && parent['computed'] === false && isNode(property) && property['name'] === 'stringify';
    if (!writes) places.push(declaredIn(around));
  }
  return places;
}

/**
 * Each reference to `name`, an export of `src/fs.ts`, by the function
 * declaration it stands in: under the name each import binds it to, and
 * under its own, outside its definition and the imports.
 */
function referencesTo(parse: Parsed, path: string, name: string): string[] {
  const program = parse(text(path));
  const names = new Set([name]);
  for (const statement of program['body'] as AstNode[]) {
    if (statement.type !== 'ImportDeclaration') continue;
    for (const specifier of statement['specifiers'] as AstNode[]) {
      const imported = specifier['imported'];
      if (specifier.type === 'ImportSpecifier' && isNode(imported) && (imported['name'] ?? imported['value']) === name) names.add(String((specifier['local'] as AstNode)['name']));
    }
  }
  const places: string[] = [];
  for (const { node, around } of nodesOf(program)) {
    if (node.type !== 'Identifier' || !names.has(String(node['name']))) continue;
    const parent = around.at(-1);
    if (parent?.type === 'ImportSpecifier' || (parent?.type === 'FunctionDeclaration' && parent['id'] === node)) continue;
    places.push(declaredIn(around));
  }
  return places;
}

const counted = (places: readonly string[]): Record<string, number> => {
  const counts: Record<string, number> = {};
  for (const place of places) counts[place] = (counts[place] ?? 0) + 1;
  return counts;
};

describe("siblings' output, parsed in the gate alone (ADR-0002, amended 2026-12-20)", () => {
  /**
   * Every parse of JSON in the harness's source, by file and function
   * declaration, with how many it holds and why it reads no sibling's
   * output. A parse outside the list, or one more inside a function listed,
   * fails until it is listed here with its reason.
   */
  const PARSES: Readonly<Record<string, readonly [number, string]>> = {
    'src/answers.ts readForeign': [1, 'the gate: every document a sibling prints'],
    'src/siblings.ts declaredVersion': [1, "a package.json's version, npm's format, which only checkVersion reads, as semver"],
    'src/round.ts pluginFile': [1, "the harness's own installed manifest, for the file its plugin export names"],
    'src/fs.ts keptAnswer': [1, "the harness's own envelope of a kept answer, whose text goes to the gate"],
    'src/fs.ts readJsonFile': [1, 'configuration and settings files a person or init writes; its callers are counted below'],
    'src/shape.ts Checked.of': [2, "the bytes Snapshot.read read of a file init writes, parsed again so that the check never reads an object a merge could change, and the text it is to write, which is what the check compares"],
    'src/config.ts configFromText': [1, "the harness's configuration"],
    'src/hooks.ts otherAgent': [1, 'a hook payload'],
    'src/hooks.ts parseClaudeHook': [1, 'a hook payload'],
    'src/hooks.ts parseCodexHook': [1, 'a hook payload'],
    'src/hooks.ts parseCopilotHook': [2, 'a hook payload, and the tool arguments it carries as text'],
    'src/hooks.ts questionOf': [1, 'a hook payload'],
    'src/hooks.ts toolInput': [1, 'the tool arguments a hook payload carries as text'],
    'src/hooks.ts warningsKept': [1, "the harness's own record of a call's warnings"],
    'src/manifests.ts readNpm': [1, 'a package manifest the round changed'],
    'src/measure.ts meaning': [1, "spec-brief's configuration, compared by what it says"],
    'src/round.ts listEscalations': [1, "the harness's own escalation request"],
    'src/workspace.ts version': [1, "the harness's own package.json"],
  };

  /**
   * Every caller of `readJsonObject`, a parse under another name, with how
   * many calls it makes and what it reads: files a person or init writes,
   * which carry no version, never a sibling's command line.
   */
  const READ_JSON_OBJECT: Readonly<Record<string, readonly [number, string]>> = {
    'src/cli.ts doctorCommand': [1, "another agent's hooks file, for whether it runs the guard"],
    'src/round.ts specBriefPlugin': [1, "spec-brief's configuration, for the plugins it loads"],
    'src/round.ts pluginsRoot': [1, "Claude Code's record of the marketplaces it fetched"],
    'src/round.ts pluginScripts': [1, "a cached plugin's hooks and MCP files"],
    'src/round.ts claudeSettings': [1, "Claude Code's settings files"],
    'src/round.ts claudeCodeWiring': [1, "the project's .mcp.json"],
    'src/setup.ts plan': [1, 'package.json, for whether spec-graph reads its configuration from a key there, which init does not edit; as readJson'],
  };

  /** Every caller of `readJsonFile`, the one parse of a file a person or init writes, and what it reads. */
  const READ_JSON_FILE: Readonly<Record<string, readonly [number, string]>> = {
    'src/fs.ts readJsonObject': [1, 'the object alone, for every caller counted above'],
    'src/shape.ts Snapshot.read': [1, 'a file init writes, with the bytes its check compares'],
  };

  it('reach JSON in each spelling of a parse, and are not misled by a comment, a string or spacing', async () => {
    const parse = await parser();
    const source = [
      'function called(t: string) { return JSON.parse(t); }',
      'function uncalled(ts: string[]) { return ts.map(JSON . parse); }',
      'function indexed(t: string) { return [JSON[\'parse\'](t), JSON [ "parse" ] (t), JSON[`parse`](t)]; }',
      'function takenApart(t: string) { const { parse } = JSON; return parse(t); }',
      'function namedAgain(t: string) { const j = JSON; return j.parse(t); }',
      'function handedOn(t: string) { return Reflect.get(JSON, "parse")(t); }',
      'function optional(t: string) { return JSON?.parse(t); }',
      'function writes(v: unknown) { return JSON.stringify(v); }',
      '// JSON.parse(t) in a comment',
      'function said() { /* JSON.parse */ return "JSON.parse(t)" + `${"JSON"}`; }',
      'const atTop = JSON.parse("1");',
      'class Kept { static of(t: string) { return JSON.parse(t); } read(t: string) { return [1].map(() => JSON.parse(t)); } }',
    ].join('\n');
    expect(counted(jsonReached(parse, source))).toEqual({ called: 1, uncalled: 1, indexed: 3, takenApart: 1, namedAgain: 1, handedOn: 1, optional: 1, '(module)': 1, 'Kept.of': 1, 'Kept.read': 1 });
  });

  it('parse JSON only in the gate, and where the list says why it is no sibling\'s output, as many times as it says', async () => {
    const parse = await parser();
    const found = counted(sources.flatMap((path) => jsonReached(parse, text(path)).map((within) => `${path} ${within}`)));
    expect(found).toEqual(Object.fromEntries(Object.entries(PARSES).map(([place, [count]]) => [place, count])));
  });

  it("read JSON through readJsonObject only where the list says why, under whatever name the import binds it", async () => {
    const parse = await parser();
    const found = counted(sources.flatMap((path) => referencesTo(parse, path, 'readJsonObject').map((within) => `${path} ${within}`)));
    expect(found).toEqual(Object.fromEntries(Object.entries(READ_JSON_OBJECT).map(([place, [count]]) => [place, count])));
    // The bound name is read: setup.ts calls it as readJson.
    expect(text('src/setup.ts')).toMatch(/readJsonObject as readJson\b/);
  });

  it('read a file a person or init writes through readJsonFile only where the list says why', async () => {
    const parse = await parser();
    const found = counted(sources.flatMap((path) => referencesTo(parse, path, 'readJsonFile').map((within) => `${path} ${within}`)));
    expect(found).toEqual(Object.fromEntries(Object.entries(READ_JSON_FILE).map(([place, [count]]) => [place, count])));
  });

  it('leave the gate as its readings alone: nothing parsed is exported from answers.ts', async () => {
    expect(Object.keys(await import('../src/answers.js')).sort()).toEqual(['SiblingOutputError', 'foreignVersions', 'readForeign']);
  });
});

/** Every source in src/, the vendored spec-core copies with the rest: a write is a write wherever it stands. */
const allSources = [...walk('src')].filter((path) => /\.[cm]?[jt]s$/.test(path));

/** The specifiers of Node's file system, however a source writes them. */
const FS_SPECIFIERS = new Set(['fs', 'node:fs', 'fs/promises', 'node:fs/promises']);

/** What of Node's file system changes no byte of a file that exists, so any function may call it: at worst a later read or write fails, loudly. */
const UNWRITING = new Set([
  'existsSync',
  'statSync',
  'lstatSync',
  'readFileSync',
  'readdirSync',
  'readlinkSync',
  'realpathSync',
  'accessSync',
  'constants',
  'lstat',
  'stat',
  'readdir',
  'readFile',
  'mkdir',
  'mkdtempSync',
  'chmod',
]);

/** What writes or removes a file, each reached only by a call in the functions WRITERS lists: writeAtomic, fs.ts's, with Node's own. */
const WRITING = new Set(['writeAtomic', 'writeFile', 'rename', 'rm', 'rmSync']);

/** What loads a module past the imports these tests read, so that no source names it. */
const LOADERS = new Set(['require', 'createRequire', 'getBuiltinModule']);

/**
 * The syntax that could name a module and may stand in src/, by the parser's
 * name for it: what of `import`, `export`, `import.meta` and TypeScript's
 * own a source may use. Everything else {@link COULD_NAME_A_MODULE} reads is
 * refused, one a later parser adds among it, until it is listed here on
 * purpose. JavaScript's other syntax names no module; a call does, which
 * LOADERS and ImportExpression read.
 *
 * Left out on purpose:
 * - `import x = require('…')`, `export import` and `import type` of one,
 *   which bring in a whole module past the named imports read below, and
 *   `import x = A.B`, the same node (TSImportEqualsDeclaration);
 * - `declare module '…'`, `declare global` and `namespace`, which say what
 *   a module holds or make one (TSModuleDeclaration);
 * - `export =` and `export as namespace`, CommonJS's and a script's.
 */
const SYNTAX = new Set([
  // Each read below for the module it names: static, re-exported, dynamic, and a type of one.
  ...['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration', 'ImportExpression', 'TSImportType'],
  // What stands in those, an export of the source's own, and import.meta, read below for the one property it may give.
  ...['ImportSpecifier', 'ImportDefaultSpecifier', 'ImportNamespaceSpecifier', 'ExportSpecifier', 'ExportNamespaceSpecifier', 'ExportDefaultDeclaration', 'MetaProperty'],
  // TypeScript's types, which are compiled away, and its operators on a value.
  ...['TSAnyKeyword', 'TSBooleanKeyword', 'TSNeverKeyword', 'TSNullKeyword', 'TSNumberKeyword', 'TSObjectKeyword', 'TSStringKeyword', 'TSSymbolKeyword', 'TSUndefinedKeyword', 'TSUnknownKeyword', 'TSVoidKeyword'],
  ...['TSArrayType', 'TSConditionalType', 'TSFunctionType', 'TSIndexedAccessType', 'TSIntersectionType', 'TSLiteralType', 'TSMappedType', 'TSTupleType', 'TSTypeLiteral', 'TSTypeOperator', 'TSTypePredicate', 'TSTypeQuery', 'TSTypeReference', 'TSUnionType'],
  ...['TSInterfaceBody', 'TSInterfaceDeclaration', 'TSInterfaceHeritage', 'TSMethodSignature', 'TSPropertySignature', 'TSQualifiedName', 'TSTypeAliasDeclaration', 'TSTypeAnnotation', 'TSTypeParameter', 'TSTypeParameterDeclaration', 'TSTypeParameterInstantiation'],
  ...['TSAsExpression', 'TSNonNullExpression', 'TSSatisfiesExpression'],
]);

/** The parser's names for the syntax of modules and for TypeScript's own, in which every form that names a module stands but a call. */
const COULD_NAME_A_MODULE = /^(?:Import|Export|Module|Meta|TS)/;

/**
 * The function a node stands in, nearest first: a function declaration, a
 * class method named with its class, or a function a `const` names, as
 * commands.ts's `measure` is, or `(module)`.
 */
function functionOf(around: readonly AstNode[]): string {
  const index = around.findLastIndex(
    (node) =>
      node.type === 'FunctionDeclaration' ||
      node.type === 'ClassMethod' ||
      (node.type === 'VariableDeclarator' && isNode(node['init']) && ['ArrowFunctionExpression', 'FunctionExpression'].includes(node['init'].type)),
  );
  const declaration = around[index];
  if (declaration === undefined) return '(module)';
  if (declaration.type !== 'ClassMethod') return String((declaration['id'] as AstNode)['name']);
  const owner = around.slice(0, index).findLast((node) => node.type === 'ClassDeclaration');
  const name = owner === undefined ? '(class)' : String((owner['id'] as AstNode)['name']);
  return `${name}.${String((declaration['key'] as AstNode)['name'])}`;
}

/** What one source does with what writes a file: the calls, by function, what it imports of Node's file system, and each reference refused, with where. */
interface Writes {
  readonly calls: readonly string[];
  readonly imports: readonly string[];
  readonly refused: readonly string[];
}

/**
 * Read from the parsed source, so a comment or a string is no reference.
 * A writer is reached by its own name or the name an import binds it to;
 * the one reference that counts is the callee of a call, and any other,
 * an alias, `.bind`, a value handed on or an export, is refused. A module
 * that holds a writer is imported by name alone: a namespace, a default or
 * a dynamic import of it, or a re-export of it, is refused, and so is a
 * loader that reads past the imports.
 *
 * A module reaches a source by a static import, a re-export, a dynamic
 * import of one named in place, or the type of one named so, and by no other
 * syntax: SYNTAX lists what may stand, and the rest is refused by default.
 */
function writesIn(parse: Parsed, path: string, source: string): Writes {
  const program = parse(source);
  const calls: string[] = [];
  const imports: string[] = [];
  const refused: string[] = [];
  const refuse = (node: AstNode, around: readonly AstNode[], what: string): void => {
    refused.push(`${path}:${node.loc.start.line} ${functionOf(around)}: ${what}`);
  };
  const ownFs = (specifier: unknown): boolean => typeof specifier === 'string' && specifier.startsWith('.') && /^src\/fs(\.[cm]?[jt]s)?$/.test(posix.join(posix.dirname(path), specifier));
  const holdsWriter = (specifier: unknown): boolean => (typeof specifier === 'string' && FS_SPECIFIERS.has(specifier)) || ownFs(specifier);
  /** The module a string names in place, or `null` for anything else. */
  const names = (specifier: unknown): string | null => (isNode(specifier) && specifier.type === 'StringLiteral' ? String(specifier['value']) : null);
  /** Whether it is one of the harness beside the source, or a built-in, and holds no writer. */
  const reachable = (literal: string | null): boolean => literal !== null && ((literal.startsWith('./') && !ownFs(literal)) || (literal.startsWith('node:') && !FS_SPECIFIERS.has(literal)));
  // A comment is no code, but TypeScript reads one that starts so as a directive, which names a file or a module.
  for (const comment of program['comments'] as AstNode[]) if (comment.type === 'CommentLine' && /^\/\s*</.test(String(comment['value']))) refuse(comment, [], `//${String(comment['value'])}`);
  // The local names of a writer, each with the writer it names.
  const writers = new Map<string, string>([['writeAtomic', 'writeAtomic']]);
  for (const statement of program['body'] as AstNode[]) {
    const from = isNode(statement['source']) ? statement['source']['value'] : undefined;
    if (!holdsWriter(from)) continue;
    if (statement.type === 'ExportAllDeclaration' || statement.type === 'ExportNamedDeclaration') {
      // A name re-exported is read below as any other reference; a whole module re-exported hands on every writer it holds.
      const whole = statement.type === 'ExportAllDeclaration' || (statement['specifiers'] as AstNode[]).some((specifier) => specifier.type !== 'ExportSpecifier');
      if (statement['exportKind'] !== 'type' && (FS_SPECIFIERS.has(String(from)) || whole)) refuse(statement, [], `a re-export of ${String(from)}`);
      continue;
    }
    if (statement.type !== 'ImportDeclaration' || statement['importKind'] === 'type') continue;
    for (const specifier of statement['specifiers'] as AstNode[]) {
      if (specifier['importKind'] === 'type') continue;
      if (specifier.type !== 'ImportSpecifier') {
        refuse(specifier, [], `${specifier.type === 'ImportNamespaceSpecifier' ? 'a namespace' : 'a default'} import of ${String(from)}`);
        continue;
      }
      const imported = specifier['imported'] as AstNode;
      const name = String(imported['name'] ?? imported['value']);
      if (FS_SPECIFIERS.has(String(from))) imports.push(name);
      if (WRITING.has(name) && (name === 'writeAtomic') === ownFs(from)) writers.set(String((specifier['local'] as AstNode)['name']), name);
    }
  }
  for (const { node, around } of nodesOf(program)) {
    const parent = around.at(-1);
    if (COULD_NAME_A_MODULE.test(node.type) && !SYNTAX.has(node.type)) refuse(node, around, node.type);
    if (node.type === 'ImportExpression' || node.type === 'TSImportType') {
      const literal = names(node['source']);
      if (!reachable(literal)) refuse(node, around, `${node.type === 'TSImportType' ? 'the type ' : ''}import(${literal ?? 'a computed specifier'})`);
      continue;
    }
    // import.meta gives a source its own address, and import.meta.resolve another module's.
    if (node.type === 'MetaProperty' && !(parent?.type === 'MemberExpression' && parent['computed'] === false && (parent['property'] as AstNode)['name'] === 'url')) refuse(node, around, 'import.meta but for its url');
    if (node.type === 'StringLiteral' && LOADERS.has(String(node['value'])) && parent?.['computed'] === true && parent['property'] === node) refuse(node, around, `[${String(node['value'])}]`);
    if (node.type !== 'Identifier') continue;
    // An import or an export names its binding twice where it renames none: the local name is the one read.
    if ((parent?.type === 'ImportSpecifier' || parent?.type === 'ExportSpecifier') && parent['local'] !== node) continue;
    const name = String(node['name']);
    if (LOADERS.has(name)) refuse(node, around, name);
    const writer = writers.get(name);
    if (writer === undefined || parent === undefined || parent.type === 'ImportSpecifier') continue;
    if (parent.type === 'FunctionDeclaration' && parent['id'] === node && path === 'src/fs.ts' && name === 'writeAtomic') continue;
    // A key or a property of that name is another thing that shares it, but for writeAtomic, which nothing else is named.
    const keyed = (parent.type === 'ObjectProperty' && parent['key'] === node && parent['shorthand'] !== true) || (parent.type.endsWith('MemberExpression') && parent['property'] === node);
    if (keyed && parent['computed'] !== true && writer !== 'writeAtomic') continue;
    if (parent.type === 'CallExpression' && parent['callee'] === node) calls.push(`${path} ${functionOf(around)} ${writer}`);
    else refuse(node, around, `${name}, not called`);
  }
  return { calls, imports, refused };
}

/**
 * What one source does that the lists below do not allow: a refused
 * reference, a call of a writer in a function not listed for it, and a
 * name of Node's file system the source does not have listed.
 */
function unlisted(found: Writes, path: string, allowed: Readonly<Record<string, readonly string[]>>, writers: Readonly<Record<string, unknown>>): string[] {
  const listed = new Set(allowed[path] ?? []);
  return [
    ...found.refused,
    ...found.calls.filter((call) => !(call in writers)).map((call) => `${call}, not listed`),
    ...found.imports.filter((name) => !listed.has(name) || !(UNWRITING.has(name) || WRITING.has(name))).map((name) => `${path} imports ${name}, not listed`),
  ];
}

describe('the writes of a file, one sink for every configuration, and the rest listed', () => {
  /**
   * Every call of what writes or removes a file, by file, function and
   * writer, with how many it makes and why it is not a configuration a
   * person writes: those reach the disk through Checked.write alone, after
   * the check of src/shape.ts. A call outside the list, or one more inside
   * a function listed, fails until it is listed here with its reason.
   */
  const WRITERS: Readonly<Record<string, readonly [number, string]>> = {
    'src/shape.ts Checked.write writeAtomic': [1, 'every JSON configuration init writes, checked against the bytes plan read of it'],
    'src/setup.ts writeGitHook writeAtomic': [1, "git's pre-commit hook, a shell script init writes whole"],
    'src/round.ts checkRulings writeAtomic': [1, 'the allowed signers of the base branch, in the harness state, for git to verify a ruling against'],
    'src/round.ts raiseEscalation writeAtomic': [1, 'a new escalation request, in the harness state'],
    'src/round.ts recordRuling writeAtomic': [1, 'a ruling row in the rulings document, which the harness writes and a person signs'],
    'src/round.ts recordRuling rm': [1, 'the escalation request the ruling retires, in the harness state'],
    'src/measure.ts briefsAt writeAtomic': [1, "spec-brief's configuration as the base has it, less its plugins, in a temporary worktree the audit made"],
    'src/fs.ts keepCall writeAtomic': [1, "a call the hook keeps, in the harness's own state"],
    'src/fs.ts keepCall rm': [1, "a kept call past its life, in the harness's own state"],
    'src/fs.ts takeCall rm': [1, "a kept call, taken, in the harness's own state"],
    'src/fs.ts keepAnswer writeAtomic': [1, "a sibling's answer the harness keeps, in its own state"],
    'src/fs.ts keepAnswer rm': [1, "a kept answer past its life, in the harness's own state"],
    'src/fs.ts writeAtomic writeFile': [1, 'the sink itself: a temporary file beside the target'],
    'src/fs.ts writeAtomic rename': [1, 'the sink itself: the temporary file renamed over the target'],
    'src/commands.ts measure writeFile': [1, "a probe's files, in a temporary worktree"],
    'src/commands.ts runProbe rm': [1, "a probe's report left from a run before, in a temporary worktree"],
    'src/sandbox.ts discard rmSync': [1, 'a sandbox the harness made, and removes whole'],
  };

  /** What each source imports of Node's file system, every name of it in UNWRITING or WRITING. A source not listed imports none. */
  const FS_IMPORTS: Readonly<Record<string, readonly string[]>> = {
    'src/commands.ts': ['existsSync', 'mkdir', 'readFile', 'rm', 'writeFile'],
    'src/fs.ts': ['existsSync', 'lstatSync', 'readdirSync', 'readFileSync', 'readlinkSync', 'realpathSync', 'statSync', 'lstat', 'mkdir', 'readdir', 'readFile', 'rename', 'rm', 'stat', 'writeFile'],
    'src/host.ts': ['existsSync', 'statSync'],
    'src/marks.ts': ['lstatSync', 'readdirSync', 'statSync'],
    'src/measure.ts': ['mkdir'],
    'src/round.ts': ['existsSync', 'readFileSync', 'realpathSync', 'readdir', 'readFile', 'rm'],
    'src/sandbox.ts': ['mkdtempSync', 'rmSync'],
    'src/server.ts': ['readFileSync'],
    'src/setup.ts': ['accessSync', 'constants', 'existsSync', 'statSync', 'chmod', 'mkdir', 'readFile'],
    'src/siblings.ts': ['existsSync', 'readFileSync'],
    'src/workspace.ts': ['readFileSync'],
  };

  const judged = async (path: string, source: string): Promise<{ found: Writes; refused: string[] }> => {
    const found = writesIn(await parser(), path, source);
    return { found, refused: unlisted(found, path, FS_IMPORTS, WRITERS) };
  };

  it('refuse every way to writeAtomic but a call in a function listed', async () => {
    const lines = [
      "import { writeAtomic, writeAtomic as put, isFile } from './fs.js';",
      'function alias() { const w = writeAtomic; return w; }',
      'function bound() { return writeAtomic.bind(null, "a"); }',
      'function handedOn(f: (a: string, b: string) => Promise<void>) { return [writeAtomic].map(() => f); }',
      'function renamed() { return put("a", "b"); }',
      'export { writeAtomic as written };',
      'export { put };',
      'async function keepCall() { await writeAtomic("a", "b"); await put("a", "b"); return isFile("a"); }',
      '// writeAtomic(a, b) in a comment',
      'function said() { return "writeAtomic(a, b)"; }',
    ];
    const { found, refused } = await judged('src/fs.ts', lines.join('\n'));
    expect(found.calls).toEqual(['src/fs.ts renamed writeAtomic', 'src/fs.ts keepCall writeAtomic', 'src/fs.ts keepCall writeAtomic']);
    expect(refused).toEqual([
      'src/fs.ts:2 alias: writeAtomic, not called',
      'src/fs.ts:3 bound: writeAtomic, not called',
      'src/fs.ts:4 handedOn: writeAtomic, not called',
      'src/fs.ts:6 (module): writeAtomic, not called',
      'src/fs.ts:7 (module): put, not called',
      'src/fs.ts renamed writeAtomic, not listed',
    ]);
    // Re-exported, or taken from a module by any route but a named import.
    const routes = [
      "export * from './fs.js';",
      "export { writeAtomic } from './fs.js';",
      "export * as moved from '../src/fs.js';",
      "import * as fs from './fs.js';",
      "import fsDefault from './fs.js';",
      "async function late() { return (await import('./fs.js')).writeAtomic; }",
      "import { isFile } from './fs.js';",
      "export { isFile } from './fs.js';",
    ];
    expect((await judged('src/round.ts', routes.join('\n'))).refused).toEqual([
      'src/round.ts:1 (module): a re-export of ./fs.js',
      'src/round.ts:3 (module): a re-export of ../src/fs.js',
      'src/round.ts:4 (module): a namespace import of ./fs.js',
      'src/round.ts:5 (module): a default import of ./fs.js',
      'src/round.ts:2 (module): writeAtomic, not called',
      'src/round.ts:6 late: import(./fs.js)',
      'src/round.ts:6 late: writeAtomic, not called',
    ]);
    // A specifier is read from where the source stands: the vendored copies' ./fs.js is another module, and a source one folder down reaches fs.ts by ../.
    expect((await judged('src/vendor/spec-core/x.ts', routes[3]!)).refused).toEqual([]);
    expect((await judged('src/sub/x.ts', "import * as fs from '../fs';")).refused).toEqual(['src/sub/x.ts:1 (module): a namespace import of ../fs']);
    expect((await judged('src/x.ts', "const late = () => import('./fs.ts');")).refused).toEqual(['src/x.ts:1 late: import(./fs.ts)']);
  });

  it("refuse Node's file system but by a name listed for the source, and a writer of it but by a call in a function listed", async () => {
    const lines = [
      "import { readFile, rm, rm as remove, type Stats } from 'node:fs/promises';",
      "import type { WriteStream } from 'node:fs';",
      'async function recordRuling(f: string) { await rm(f); }',
      'async function elsewhere(f: string) { await remove(f); const r = rm; return [r, { rm: 1 }.rm, readFile]; }',
    ];
    expect((await judged('src/round.ts', lines.join('\n'))).refused).toEqual([
      'src/round.ts:4 elsewhere: rm, not called',
      'src/round.ts elsewhere rm, not listed',
    ]);
    // Names no source has listed, and a source that has none listed.
    const more = ["import { open, cp } from 'node:fs/promises';", "import { rmSync } from 'fs';", 'function discard(d: string) { rmSync(d); }'];
    expect((await judged('src/round.ts', more.join('\n'))).refused).toEqual([
      'src/round.ts discard rmSync, not listed',
      'src/round.ts imports open, not listed',
      'src/round.ts imports cp, not listed',
      'src/round.ts imports rmSync, not listed',
    ]);
    expect((await judged('src/sandbox.ts', more[2]!)).refused).toEqual([]);
    expect((await judged('src/guard.ts', "import { existsSync } from 'node:fs';")).refused).toEqual(['src/guard.ts imports existsSync, not listed']);
    // A name in no tier is refused even where a source lists it.
    expect(unlisted({ calls: [], imports: ['truncate'], refused: [] }, 'src/x.ts', { 'src/x.ts': ['truncate'] }, {})).toEqual(['src/x.ts imports truncate, not listed']);
  });

  it("refuse Node's file system by any route but a named import, and pass a dynamic import of a module of the harness or of another built-in", async () => {
    const lines = [
      "import * as fs from 'node:fs';",
      "import fsDefault from 'fs/promises';",
      "export { writeFile } from 'node:fs/promises';",
      "export * from 'fs';",
      "export type { Stats } from 'node:fs';",
      "async function dynamic() { return [await import('node:fs'), await import(\"fs\"), await import(`node:fs/promises`), await import('fs/' + 'promises')]; }",
      "async function computed(name: string) { return import(['node', 'fs'].join(':') + name); }",
      "async function passes() { const { createHash } = await import('node:crypto'); return [createHash, await import('./guard.js')]; }",
      "async function parent() { return import('../outside.js'); }",
      "import { createRequire } from 'node:module';",
      'function loaders() { return [require("fs"), createRequire(import.meta.url), process.getBuiltinModule("fs"), process["getBuiltinModule"]]; }',
      "function said() { return { section: 'require' }; }",
    ];
    expect((await judged('src/round.ts', lines.join('\n'))).refused).toEqual([
      'src/round.ts:1 (module): a namespace import of node:fs',
      'src/round.ts:2 (module): a default import of fs/promises',
      'src/round.ts:3 (module): a re-export of node:fs/promises',
      'src/round.ts:4 (module): a re-export of fs',
      'src/round.ts:6 dynamic: import(node:fs)',
      'src/round.ts:6 dynamic: import(fs)',
      'src/round.ts:6 dynamic: import(a computed specifier)',
      'src/round.ts:6 dynamic: import(a computed specifier)',
      'src/round.ts:7 computed: import(a computed specifier)',
      'src/round.ts:9 parent: import(../outside.js)',
      'src/round.ts:10 (module): createRequire',
      'src/round.ts:11 loaders: require',
      'src/round.ts:11 loaders: createRequire',
      'src/round.ts:11 loaders: getBuiltinModule',
      'src/round.ts:11 loaders: [getBuiltinModule]',
    ]);
  });

  it('refuse every other syntax that names a module, and pass the forms src/ uses', async () => {
    const refusals: readonly (readonly [source: string, refused: readonly string[]])[] = [
      ["import fs = require('node:fs');", ['(module): TSImportEqualsDeclaration', '(module): TSExternalModuleReference']],
      ["export import fs = require('node:fs');", ['(module): TSImportEqualsDeclaration', '(module): TSExternalModuleReference']],
      ["import type fs = require('node:fs');", ['(module): TSImportEqualsDeclaration', '(module): TSExternalModuleReference']],
      // No writer in it, and refused all the same: the form is, not the module.
      ["import guard = require('./guard.js');", ['(module): TSImportEqualsDeclaration', '(module): TSExternalModuleReference']],
      ['import Stats = fs.Stats;', ['(module): TSImportEqualsDeclaration']],
      ["declare module 'node:fs' { export const x: number; }", ['(module): TSModuleDeclaration', '(module): TSModuleBlock']],
      ["declare module 'outside';", ['(module): TSModuleDeclaration']],
      ['declare global { const x: number; }', ['(module): TSModuleDeclaration', '(module): TSModuleBlock']],
      ['namespace Inner { export const x = 1; }', ['(module): TSModuleDeclaration', '(module): TSModuleBlock']],
      ['const fs = 1; export = fs;', ['(module): TSExportAssignment']],
      ['export as namespace harness;', ['(module): TSNamespaceExportDeclaration']],
      ['/// <reference types="node" />', ['(module): /// <reference types="node" />']],
      ['///<amd-dependency path="fs" name="fs" />', ['(module): ///<amd-dependency path="fs" name="fs" />']],
      ["type Fs = typeof import('node:fs');", ['(module): the type import(node:fs)']],
      ["type Own = import('./fs.js').FileText;", ['(module): the type import(./fs.js)']],
      ["type Outside = import('outside').Thing;", ['(module): the type import(outside)']],
      ["const at = import.meta.resolve('node:fs');", ['(module): import.meta but for its url']],
      ["const at = import.meta['resolve'];", ['(module): import.meta but for its url']],
      ['const meta = import.meta;', ['(module): import.meta but for its url']],
      ['const { resolve } = import.meta;', ['(module): import.meta but for its url']],
      // TypeScript's syntax that names no module is refused too until it is listed.
      ['enum Colour { Red }', ['(module): TSEnumDeclaration', '(module): TSEnumBody', '(module): TSEnumMember']],
    ];
    for (const [source, refused] of refusals) expect((await judged('src/round.ts', source)).refused, source).toEqual(refused.map((what) => `src/round.ts:1 ${what}`));
    // The parser reads no import in a phase of its own, so a source with one fails every test here.
    for (const source of ["import defer * as fs from 'node:fs';", "import source fs from 'node:fs';", "const fs = import.defer('node:fs');"]) await expect(judged('src/round.ts', source), source).rejects.toThrow(SyntaxError);

    const passes = [
      "import { spawn } from 'node:child_process';",
      "import guard, { decide } from './guard.js';",
      "import * as posix from 'node:path/posix';",
      "import type { Stats } from 'node:fs';",
      "export { decide } from './guard.js';",
      "export * from './guard.js';",
      "export * as configure from './configure.js';",
      'export default function plugin(): void {}',
      "const late = () => import('./guard.js');",
      "type Late = Pick<typeof import('./guard.js'), 'decide'>;",
      "const at = new URL('../dist/plugin.js', import.meta.url);",
      '// <reference types="node" /> with two slashes is a comment, and so is this one /// <reference />',
      '/* / <reference types="node" /> */',
      "const said = 'import fs = require(\"node:fs\")';",
    ];
    for (const source of passes) expect((await judged('src/round.ts', source)).refused, source).toEqual([]);
  });

  it('write a file only where the lists say why, as many times as they say, and import of fs only the names listed', async () => {
    const parse = await parser();
    const found = allSources.map((path) => ({ path, writes: writesIn(parse, path, text(path)) }));
    expect(found.flatMap(({ path, writes }) => unlisted(writes, path, FS_IMPORTS, WRITERS))).toEqual([]);
    expect(counted(found.flatMap(({ writes }) => writes.calls))).toEqual(Object.fromEntries(Object.entries(WRITERS).map(([place, [count]]) => [place, count])));
    const imported = Object.fromEntries(found.filter(({ writes }) => writes.imports.length > 0).map(({ path, writes }) => [path, [...writes.imports].sort()]));
    expect(imported).toEqual(Object.fromEntries(Object.entries(FS_IMPORTS).map(([path, names]) => [path, [...names].sort()])));
    // The vendored copies are read with the rest.
    expect(allSources.filter((path) => path.startsWith('src/vendor/')).length).toBeGreaterThan(0);
  });
});

describe('the tree', () => {
  /**
   * Every file the repository holds or is about to: tracked, or untracked and
   * not ignored, so node_modules, dist, coverage and reports are left out by
   * the .gitignore that leaves them out of commits.
   */
  const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8' })
    .split('\u0000')
    .filter((path) => path !== '' && existsSync(join(ROOT, path)));

  it('has LF line endings and no other control character', () => {
    for (const expected of ['README.md', 'src/cli.ts', 'tests/source.test.ts', 'bin/spec-harness.js', 'hooks/hooks.json', '.gitattributes']) {
      expect(files, expected).toContain(expected);
    }
    for (const ignored of ['node_modules/', 'dist/', 'coverage/', 'reports/']) {
      expect(files.filter((path) => path.startsWith(ignored)), ignored).toEqual([]);
    }
    const offenders = files.filter((path) => {
      const content = readFileSync(join(ROOT, path), 'utf8');
      for (let i = 0; i < content.length; i += 1) {
        const code = content.charCodeAt(i);
        if ((code < 32 && code !== 10) || code === 127) return true;
      }
      return false;
    });
    expect(offenders).toEqual([]);
  });
});

describe('the skills', () => {
  const names = readdirSync(join(ROOT, 'skills')).sort();

  it('are the four workflows, under 30,000 characters together (ADR-0009)', () => {
    expect(names).toEqual(['close-round', 'draft-brief', 'run-round', 'split-goal']);
    const total = names.reduce((sum, name) => sum + text(`skills/${name}/SKILL.md`).length, 0);
    expect(total).toBeGreaterThan(0);
    expect(total).toBeLessThan(30_000);
  });

  it('each name themselves and say when to use them in their front matter', () => {
    for (const name of names) {
      const front = /^---\n([\s\S]*?)\n---\n/.exec(text(`skills/${name}/SKILL.md`))?.[1];
      expect(front, name).toBeDefined();
      const fields = Object.fromEntries((front as string).split('\n').map((line) => [line.slice(0, line.indexOf(':')), line.slice(line.indexOf(':') + 1).trim()]));
      expect(fields['name'], name).toBe(name);
      expect(fields['description']?.length ?? 0, name).toBeGreaterThan(40);
    }
  });
});

describe('the plugin', () => {
  const version = json('package.json')['version'];

  it('names itself spec-harness, at the package\'s version', () => {
    const plugin = json('.claude-plugin/plugin.json');
    expect(plugin['name']).toBe('spec-harness');
    expect(plugin['version']).toBe(version);
    const marketplace = json('.claude-plugin/marketplace.json') as { plugins: Record<string, unknown>[] };
    expect(marketplace.plugins).toHaveLength(1);
    // The version is the manifest's alone (scripts/release.ts says why).
    expect(marketplace.plugins[0]).toEqual({ name: 'spec-harness', source: './', description: 'Rounds of agent work under a brief.' });
  });

  it('names what a project installs for it as the harness finds it, at the minimum, and the family as its home', () => {
    // The hooks it brings run the project's install of this package, and spec-brief is found under the same scope alone.
    const plugin = json('.claude-plugin/plugin.json') as { description: string; author: { name: string; url: string }; homepage: string };
    expect(plugin.description).toContain(`@spec-family/spec-harness and @spec-family/spec-brief ${MINIMUM_VERSIONS['spec-brief']} or later installed in the project`);
    expect(plugin.author).toEqual({ name: 'spec-family', url: 'https://github.com/spec-family' });
    expect(plugin.homepage).toBe('https://github.com/spec-family/spec-harness');
    const marketplace = json('.claude-plugin/marketplace.json') as { name: string; owner: unknown };
    // The marketplace's name is half of the plugin's install id, spec-harness@spec-tools, which stays.
    expect(marketplace.name).toBe('spec-tools');
    expect(marketplace.owner).toEqual({ name: 'spec-family', url: 'https://github.com/spec-family' });
  });

  it('runs exactly the hooks init installs, before and after every writing tool, and as every session starts', () => {
    const hooks = json('hooks/hooks.json') as { hooks: Record<string, { matcher?: string; hooks: Record<string, unknown>[] }[]> };
    // The plugin's entries are init's without what has GitHub Copilot pass
    // over them, bash and powershell: Copilot reads no Claude Code plugin
    // (ADR-0012, amended 2026-12-05).
    const forCopilot = (key: string, value: unknown): unknown => (key === 'bash' || key === 'powershell' ? undefined : value);
    const installed: unknown = JSON.parse(JSON.stringify(withSessionStart(mergeClaudeSettings({}) ?? {}, () => false), forCopilot));
    expect(JSON.stringify(withSessionStart(mergeClaudeSettings({}) ?? {}, () => false))).toContain(JSON.stringify({ bash: GUARD_HOOK['bash'], powershell: GUARD_HOOK['powershell'] }).slice(1, -1));
    expect(hooks).toEqual(installed);
    expect(Object.keys(hooks.hooks).sort()).toEqual(['PostToolUse', 'PreToolUse', 'SessionStart']);
    for (const [event, groups] of Object.entries(hooks.hooks)) {
      expect(groups, event).toHaveLength(1);
      // Left out, the matcher of SessionStart is every way a session starts.
      expect(groups[0]?.matcher, event).toBe(event === 'SessionStart' ? undefined : 'Edit|Write|MultiEdit|NotebookEdit');
      expect(groups[0]?.hooks, event).toEqual([JSON.parse(JSON.stringify(GUARD_HOOK, forCopilot))]);
    }
  });

  it('registers the MCP server as init does, naming the project as a plugin names it', () => {
    expect(json('.mcp.json')).toEqual({ mcpServers: { 'spec-harness': mcpServer(PROJECT_DIR) } });
    // A project's own .mcp.json needs a default where the plugin's does not; nothing else differs.
    expect(JSON.stringify(mergeMcp({})).split(PROJECT_DIR_OR_HERE).join(PROJECT_DIR)).toBe(JSON.stringify(json('.mcp.json')));
  });
});

describe('the release', () => {
  const version = json('package.json')['version'] as string;

  it('has notes in the changelog for the version package.json names, so the version cannot be tagged without them', () => {
    expect(releaseOf(`v${version}`, version, text('CHANGELOG.md'))).toMatchObject({ version });
  });

  it('names the repository npm checks a trusted publish against', () => {
    // release.yml stages each version through npm's trusted publishing, with
    // provenance, and npm refuses a package whose repository.url is not the
    // repository the workflow ran in (ADR-0011): a typo, or a name left
    // behind by a move, fails a release at its last step, after the matrix.
    const pkg = json('package.json');
    expect(pkg['repository']).toEqual({ type: 'git', url: 'git+https://github.com/spec-family/spec-harness.git' });
    expect(pkg['bugs']).toEqual({ url: 'https://github.com/spec-family/spec-harness/issues' });
    expect(pkg['homepage']).toBe('https://spec-family.github.io');
  });

  it('carries the package version in the plugin manifest, and in no marketplace entry', () => {
    expect(pluginDrift(version, json('.claude-plugin/plugin.json'), json('.claude-plugin/marketplace.json'))).toBeNull();
  });
});

/**
 * The names the family had until it moved to the `spec-family` organization
 * and the `@spec-family` scope on 2026-10-26 (ADR-0011): the npm scope and
 * the GitHub owner. Neither installs or hosts anything of the family now.
 */
const EARLIER_NAMES = /@descent-vtt|DescentVTT\//;

/**
 * What says, in the paragraph a name stands in, that the name is of the
 * past: the last release under it, 0.21.0; the day of the move; "an earlier
 * release"; or, in code, a name that begins `EARLIER`, as the constants that
 * hold what earlier releases wrote do.
 */
const OF_THE_PAST = /\b0\.21\.0\b|\b2026-10-26\b|\ban earlier release\b|\bEARLIER[A-Z_]*\b/;

/** Each paragraph of `text`, lines with no blank line between them, that names an earlier name and says nothing of the past, by its first line. */
function presentTense(text: string, file: string): string[] {
  const lines = text.split('\n');
  const found: string[] = [];
  let start: number | null = null;
  lines.forEach((line, index) => {
    if (line.trim() === '') return;
    start ??= index;
    if (index < lines.length - 1 && lines[index + 1]!.trim() !== '') return;
    const paragraph = lines.slice(start, index + 1).join('\n');
    if (EARLIER_NAMES.test(paragraph) && !OF_THE_PAST.test(paragraph)) found.push(`${file}:${start + 1}`);
    start = null;
  });
  return found;
}

describe('the names before the move', () => {
  /**
   * What a person or an agent reads as the present: the documents, the
   * skills, the plugin, the workflows, the scripts and the sources. Left out:
   * CHANGELOG.md and the ADRs, whose every paragraph is dated, by its
   * release, its front matter or the amendment it stands in; the tests,
   * which hold what earlier releases wrote as data; the lockfile; and the
   * vendored spec-core, which is spec-core's.
   */
  const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8' })
    .split('\u0000')
    .filter((path) => path !== '' && existsSync(join(ROOT, path)))
    .filter((path) => path !== 'CHANGELOG.md' && path !== 'package-lock.json' && !/^docs\/adr\/\d{4}-/.test(path) && !path.startsWith('tests/') && !path.startsWith('src/vendor/'));

  it('are read where they would mislead: the documents, the skills, the plugin, the workflows and the sources', () => {
    // A directory that moved would leave the check below nothing to fail on.
    expect(files).toEqual(
      expect.arrayContaining([
        'README.md',
        'CONTRIBUTING.md',
        'docs/adr/README.md',
        'docs/reference/init.md',
        'docs/reference/doctor.md',
        'skills/run-round/SKILL.md',
        '.claude-plugin/plugin.json',
        '.github/workflows/release.yml',
        'src/configure.ts',
      ]),
    );
    // And the names are there to be read, each beside what dates it: in the
    // reference, where `init` and `doctor` say what an earlier release wrote.
    expect(files.filter((path) => EARLIER_NAMES.test(text(path)))).toEqual(expect.arrayContaining(['CONTRIBUTING.md', 'docs/reference/doctor.md', 'docs/reference/init.md', 'src/configure.ts']));
  });

  it('appear only beside what says they are of the past', () => {
    expect(files.flatMap((path) => presentTense(text(path), path))).toEqual([]);
  });

  it('are found in a paragraph that names one and says nothing of the past, and not in one that dates it', () => {
    expect(presentTense('Install @descent-vtt/spec-harness.\n', 'a.md')).toEqual(['a.md:1']);
    expect(presentTense('Intro.\n\nSee https://github.com/DescentVTT/spec-harness\nfor more.\n', 'a.md')).toEqual(['a.md:3']);
    expect(presentTense('As init wrote it from 0.1.2 to 0.21.0,\nnode_modules/@descent-vtt/spec-harness.\n', 'a.md')).toEqual([]);
    expect(presentTense("const EARLIER_BIN = 'node_modules/@descent-vtt/spec-harness/bin/spec-harness.js';\n", 'a.ts')).toEqual([]);
    expect(presentTense('@descent-vtt/spec-harness, the name until 2026-10-26.\n\n@descent-vtt/spec-guard is run here.\n', 'a.md')).toEqual(['a.md:3']);
    expect(presentTense('The old name, @descent-vtt/spec-harness, as an earlier release wrote it.\n', 'a.md')).toEqual([]);
    expect(presentTense('@spec-family/spec-harness, from spec-family/spec-harness.\n', 'a.md')).toEqual([]);
  });
});

describe('the documents the package ships', () => {
  const files = json('package.json')['files'] as string[];
  // `/README.md` is the root's README: npm reads a name with no slash at any
  // depth, and `README.md` packed spec-core's vendored README beside it.
  const ships = (path: string): boolean => files.some((entry) => path === entry.replace(/^\//, '') || path.startsWith(`${entry}/`));
  const reference = [...walk('docs/reference')].filter((path) => path.endsWith('.md')).sort();
  const documents = ['README.md', 'CHANGELOG.md', ...reference, ...[...walk('skills')].filter((path) => path.endsWith('.md'))];

  it('are the README, the changelog, the reference and the skills, and nothing of the vendored copy', () => {
    expect(documents.every(ships)).toBe(true);
    expect(files).toContain('/README.md');
    expect(files).toContain('docs/reference');
    expect(ships('src/vendor/spec-core/README.md')).toBe(false);
    // The records are linked by absolute URL, and stay out of the package.
    expect(ships('docs/adr/0010-toolchain-and-verification.md')).toBe(false);
    // A page that moved, or a directory renamed, would leave the links below unread.
    expect(reference).toEqual(
      ['README', 'audit', 'command-line', 'configuration', 'context', 'doctor', 'guard', 'init', 'install', 'mcp', 'premises', 'probe', 'rounds', 'rulings'].map((page) => `docs/reference/${page}.md`),
    );
  });

  it('link only to files it ships, or by absolute URL, so that a link works in node_modules and on npmjs.com, and to headings that are there', () => {
    // The anchors GitHub gives a document's headings, as npmjs.com does too.
    const anchors = (path: string): string[] => scanMarkdown(text(path)).headings.map((heading) => heading.anchor);
    const dead: string[] = [];
    let fragments = 0;
    for (const document of documents) {
      // Read as a renderer reads it: a link written out in a code span, as the
      // changelog does to show one, is text there and never followed.
      for (const { target } of scanMarkdown(text(document)).links) {
        if (/^[a-z][a-z+.-]*:/i.test(target)) continue;
        const [file, fragment] = target.split('#') as [string, string | undefined];
        const path = file === '' ? document : posix.join(posix.dirname(document), file);
        if (!ships(path) || !existsSync(join(ROOT, path))) dead.push(`${document}: ${target}`);
        else if (fragment !== undefined && path.endsWith('.md')) {
          fragments += 1;
          if (!anchors(path).includes(fragment)) dead.push(`${document}: ${target}`);
        }
      }
    }
    expect(dead).toEqual([]);
    // The reference's pages link into each other by heading; fewer would mean this no longer reads them.
    expect(fragments).toBeGreaterThanOrEqual(15);
  });

  it("read a heading's anchor as GitHub gives it: a code span's text kept, its punctuation dropped, a second of a name numbered", () => {
    const headings = scanMarkdown('# A\n\n## `guard <path...>` and the hooks\n\n## Names\n\n## Names\n').headings.map((heading) => heading.anchor);
    expect(headings).toEqual(['a', 'guard-path-and-the-hooks', 'names', 'names-1']);
  });
});

describe('the README and the reference', () => {
  /** Where each says what to install: the README up to the round, and the reference's Requirements. */
  const installing = (): Array<[string, string]> => [
    ['README.md', text('README.md').split('## A round')[0] as string],
    ['docs/reference/install.md', /^## Requirements$([\s\S]*?)^## /m.exec(text('docs/reference/install.md'))?.[1] ?? ''],
  ];

  it('state the minimum version of each sibling where they say what to install', () => {
    for (const [document, install] of installing()) {
      for (const name of SIBLINGS) expect(install, `${document}: ${name}`).toContain(`${name} ${MINIMUM_VERSIONS[name]}`);
    }
  });

  it('state the Claude Code release the hooks need where they say what to install, as the plugin does (ADR-0012)', () => {
    // The first release whose changelog runs a hook's `args`, the exec form the guard is written in, and the one doctor checks.
    const claudeCode = `Claude Code ${CLAUDE_CODE_MINIMUM} or later`;
    for (const [document, install] of installing()) expect(install, document).toContain(claudeCode);
    expect(json('.claude-plugin/plugin.json')['description']).toContain(claudeCode);
  });

  /** The keys parseConfig accepts, read from its own refusals so that a key added there is a key checked here. */
  function keysAt(raw: (key: string) => unknown): string[] {
    try {
      parseConfig(raw('zzz-not-a-key'));
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      return ((error as Error).message.split('; the keys are ')[1] ?? '').split(', ');
    }
    throw new Error('parseConfig accepted an unknown key');
  }

  it('document every configuration key parseConfig accepts', () => {
    const table = text('docs/reference/configuration.md');
    expect(table).toContain('| Key | Default | What it says |');
    const top = keysAt((key) => ({ [key]: 1 })).filter((key) => key !== '$schema');
    expect(top).toContain('rulings');
    const documented: string[] = [];
    for (const key of top) {
      if (['rulings', 'dependencies', 'context', 'assertions', 'probes'].includes(key)) {
        for (const nested of keysAt((unknown) => ({ [key]: { [unknown]: 1 } }))) documented.push(`${key}.${nested}`);
      } else {
        documented.push(key);
      }
    }
    expect(documented.length).toBeGreaterThanOrEqual(11);
    expect(documented.filter((key) => !table.includes(`\`${key}\``))).toEqual([]);
  });

  /** A command line with one option on it, given a value where the parser asks for one. */
  function withOption(command: string, option: string): string[] {
    // Claude Code's hook is read apart, so git's stands for the command.
    const argv = [...(command === 'hook' ? ['hook', 'git'] : [command]), `--${option}`];
    try {
      parseOptions(argv);
      return argv;
    } catch {
      return [...argv, option === 'format' ? 'json' : option === 'at' ? 'base' : 'x'];
    }
  }

  it('give each command, in the table of the command line, the options the command line lets it take and no other', () => {
    const page = text('docs/reference/command-line.md');
    const section = page.slice(page.indexOf('## An input that names nothing'), page.indexOf('## Exit codes'));
    expect(section).toContain('| Command | Reads |');
    const rows = [...section.matchAll(/^ {2}\| (`[^|]+) \| (`--[^|]+) \|$/gm)].map((match) => ({
      commands: [...(match[1] as string).matchAll(/`([a-z]+)`/g)].map((found) => found[1] as string),
      options: [...(match[2] as string).matchAll(/`--([a-z-]+)`/g)].map((found) => found[1] as string),
    }));
    expect(rows.flatMap((row) => row.commands).sort()).toEqual(['audit', 'context', 'doctor', 'escalate', 'guard', 'hook', 'init', 'mcp', 'premises', 'probe', 'rule', 'rulings']);
    const every = [...new Set(rows.flatMap((row) => row.options))];
    expect(every).toHaveLength(23);
    for (const row of rows) {
      for (const command of row.commands) {
        for (const option of every) {
          const answer = refusal(parseOptions(withOption(command, option)), () => true);
          if (row.options.includes(option)) expect(answer, `${command} --${option}`).toBeNull();
          else expect(answer, `${command} --${option}`).toContain(`${command} does not take --${option}; `);
        }
      }
    }
  });

  it('write no command line the command line refuses, nor does a skill', () => {
    // A person copies these and an agent follows them to the letter: one the
    // harness refused would stop every round at that step.
    const documents = ['README.md', ...[...walk('docs/reference')].filter((path) => path.endsWith('.md')), ...[...walk('skills')].filter((path) => path.endsWith('.md'))];
    const written = documents.flatMap((document) => {
      // A command with the lines that continue it, as a shell joins them.
      const joined = text(document).replace(/ \\\n\s*/g, ' ');
      const commands = [...joined.matchAll(/npx --no-install @spec-family\/spec-harness ([^`\n]+)/g), ...joined.matchAll(/`spec-harness ([^`\n]+)`/g), ...joined.matchAll(/spec-harness\.js ([^`\n]+)`/g)];
      return commands.map((match) => ({ document, line: (match[1] as string).trim() }));
    });
    // Twenty-eight across the README, six pages of the reference and three of
    // the skills; fewer would mean this no longer reads them.
    expect(written.length).toBeGreaterThanOrEqual(25);
    expect(new Set(written.map(({ document }) => document)).size).toBeGreaterThanOrEqual(10);
    expect(written.filter(({ document }) => document === 'README.md').length).toBeGreaterThanOrEqual(8);
    for (const { document, line } of written) {
      // Its words as a shell reads them, up to a comment or a redirection.
      const words = [...line.matchAll(/"([^"]*)"|(\S+)/g)].map((match) => match[1] ?? (match[2] as string));
      const end = words.findIndex((word) => word === '#' || word === '>');
      const argv = end === -1 ? words : words.slice(0, end);
      expect(refusal(parseOptions(argv), () => true), `${document}: ${line}`).toBeNull();
    }
  });
});

describe('the suite', () => {
  it('works in a temporary directory of its own, and everything it starts is told that it is the temporary directory', () => {
    // Claimed before the first test file, as vitest.config.ts has every run
    // do (tests/temporary.ts), and removed when the run ends: what a test
    // leaves behind, the sandbox's worktrees among it, is left in there.
    const own = tmpdir();
    expect(basename(own).startsWith(PREFIX)).toBe(true);
    expect(VARIABLES.map((name) => process.env[name])).toEqual([own, own, own]);
  });
});

describe('a module that is loaded where it runs', () => {
  it('is imported at the top of a test file too, so that a sweep runs every test for what it does as it loads', () => {
    // A command loads what it runs (cli.ts, round.ts). A sweep reads what a
    // module does as it loads, its tables and its constants, as run by every
    // test only where a test file loads the module before any test: left to
    // the command line, the module loads inside the first test that needs
    // it, and a mutant of its tables is run for that test alone. So each
    // module asked for with import() has a test file that imports it at its
    // top. This file is in no sweep, and is not counted.
    const lazy = new Set(sources.flatMap((path) => [...text(path).matchAll(/(?<!typeof )\bimport\('\.\/([a-z]+)\.js'\)/g)].map((match) => `src/${match[1] as string}.ts`)));
    expect([...lazy].sort()).toEqual(['src/audit.ts', 'src/cli.ts', 'src/commands.ts', 'src/configure.ts', 'src/guard.ts', 'src/held.ts', 'src/host.ts', 'src/measure.ts', 'src/origin.ts', 'src/premises.ts', 'src/reader.ts', 'src/round.ts', 'src/server.ts', 'src/setup.ts', 'src/signers.ts', 'src/workspace.ts']);
    const tests = [...walk('tests')].filter((path) => path.endsWith('.test.ts') && path !== 'tests/source.test.ts');
    const loadedBy = (module: string): string[] =>
      tests.filter((path) => [...text(path).matchAll(/^import (?!type )[^;]*? from '((?:\.\.\/)+src\/[a-z]+)\.js';$/gm)].some((match) => posix.join(posix.dirname(path), `${match[1] as string}.ts`) === module));
    for (const module of lazy) expect(loadedBy(module), `${module} is imported at the top of no test file`).not.toEqual([]);
  });

  it('is run, by a test file that loads modules afresh, through a command line loaded afresh too', () => {
    // After vi.resetModules() an import() gives a module anew. A command line
    // loaded before it would run a command's module of the new ones, and
    // judge what the command throws by the classes of the old: a refusal
    // would end on a stack. So such a file loads the command line where it
    // runs it, and takes no `cli` from the helpers, which hold the one they
    // loaded as the file began.
    const tests = [...walk('tests')].filter((path) => path.endsWith('.test.ts'));
    const resetting = tests.filter((path) => text(path).includes('vi.resetModules('));
    expect(resetting).toEqual(expect.arrayContaining(['tests/integration/loads.test.ts', 'tests/integration/sandbox.test.ts']));
    expect(resetting.filter((path) => /^import \{[^}]*\bcli\b[^}]*\} from '\.\/helpers\.js';$/m.test(text(path)))).toEqual([]);
  });
});

describe('the unit suite', () => {
  // Under per-test coverage a test that reads the disk or spawns a process is
  // run for every mutant it reaches, so the tests that need neither stand
  // apart, in tests/unit. The core sweep, which ran them alone, went on
  // 2026-12-06 (ADR-0010); the rule stands for the cost.
  it('holds the unit suite to its promise: no disk, no process', () => {
    const unit = [...walk('tests/unit')].filter((path) => path.endsWith('.ts'));
    expect(unit.length).toBeGreaterThan(10);
    const offenders = unit.filter((path) =>
      importsOf(path).some((specifier) => /^node:(?:fs|fs\/promises|child_process|os)$/.test(specifier) || specifier.includes('integration/')),
    );
    expect(offenders).toEqual([]);
  });
});
