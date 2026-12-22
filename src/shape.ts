/**
 * What init may write over a person's configuration: a merge may change a
 * value's content, never its kind, and a value is never removed. A merge
 * that would replace `"hooks": []` with an object loses what the person
 * wrote, so the whole class is refused at one place.
 *
 * Every JSON configuration init writes reaches the disk only through
 * `Checked.write`, which takes only a `Checked`, which only `Checked.of`
 * makes, from a `Snapshot` that only `Snapshot.read` makes. So the check
 * compares what is written with the bytes read from the same file, and
 * neither a merge nor a caller can hand it another value or another path.
 * tests/source.test.ts holds every other writer out.
 */
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { CONFIG_FILE, SPEC_BRIEF_CONFIGS } from './config.js';
import { readJsonFile, writeAtomic } from './fs.js';

type Json = Record<string, unknown>;

/** The kinds of a JSON value; a merge keeps each value's. */
export type Kind = 'object' | 'list' | 'string' | 'number' | 'boolean' | 'null';

/** Where a value stands in a document: keys, and indices of lists. */
export type Path = readonly (string | number)[];

/** A path where a kind may change, with the reader that takes the change. */
export interface Allowance {
  readonly path: readonly string[];
  /**
   * `null-filled`: a `null` there may take a value, as its reader reads
   * `null` as absent. `items-unaligned`: the list there may be shorter, so
   * its items are not compared one by one; its item shape checks them.
   */
  readonly change: 'null-filled' | 'items-unaligned';
  readonly reason: string;
}

/** The shape of a value at a path, which the kind check cannot see. */
export interface Items {
  readonly path: readonly string[];
  readonly shape: Shape<unknown>;
}

/** Where a value first departs from a shape, below the value, and what the shape is there. */
export interface Miss {
  readonly path: Path;
  readonly noun: string;
}

export interface Shape<T> {
  /** Where a value first departs from the shape; `null` where it holds. */
  readonly miss: (value: unknown) => Miss | null;
  readonly holds: (value: unknown) => value is T;
  /** Values the shape refuses, which the enumeration test writes where the shape is declared. */
  readonly refuses: readonly unknown[];
}

/** A merge would change a kind there, or write what the file's reader refuses. A TypeError, as the exported merges promise. */
export class UnreadShape extends TypeError {
  readonly path: Path;

  constructor(path: Path, message: string) {
    super(message);
    this.name = 'UnreadShape';
    this.path = path;
  }
}

const KEY: unique symbol = Symbol('shape');

/** Allowances or items, frozen with each entry and its path, as only this module writes them. */
function frozenEach<T extends { readonly path: readonly string[] }>(entries: readonly T[]): readonly T[] {
  for (const entry of entries) Object.freeze(Object.freeze(entry).path);
  return Object.freeze([...entries]);
}

let makeFile: (reader: string, names: readonly string[], allow: readonly Allowance[], items: readonly Items[]) => JsonFile;

/**
 * A file init writes: the tool whose reading its messages name, its names
 * from the repository's top, and where it allows a change of kind. Made
 * only in this module, so no caller can empty a file's item shapes or add
 * an allowance, and frozen to the last list.
 */
export class JsonFile {
  #brand: undefined;
  readonly reader: string;
  readonly names: readonly string[];
  readonly allow: readonly Allowance[];
  readonly items: readonly Items[];

  private constructor(key: typeof KEY, reader: string, names: readonly string[], allow: readonly Allowance[], items: readonly Items[]) {
    if (key !== KEY) throw new TypeError('JsonFile is made only in src/shape.ts');
    this.reader = reader;
    this.names = Object.freeze([...names]);
    this.allow = frozenEach(allow);
    this.items = frozenEach(items);
    Object.freeze(this);
  }

  static {
    makeFile = (reader, names, allow, items) => new JsonFile(KEY, reader, names, allow, items);
  }

  static is(value: unknown): value is JsonFile {
    return #brand in Object(value);
  }
}

/** A JSON object: not a list, and not `null`. */
export function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function kindOf(value: unknown): Kind | undefined {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'list';
  const kind = typeof value;
  return kind === 'object' || kind === 'string' || kind === 'number' || kind === 'boolean' ? kind : undefined;
}

const KIND_NOUN: Readonly<Record<Kind, string>> = {
  object: 'an object',
  list: 'a list',
  string: 'a string',
  number: 'a number',
  boolean: 'a boolean',
  null: 'null',
};

/** A path as a message names it: `"hooks"."Stop"`, `"plugins"[0]`. */
function rendered(path: Path): string {
  if (path.length === 0) return 'the file';
  return path.map((step, index) => (typeof step === 'number' ? `[${step}]` : `${index === 0 ? '' : '.'}${JSON.stringify(step)}`)).join('');
}

/** What is said of a value the file's reader refuses: `"plugins"[0] is not a plugin entry …, the shape spec-brief reads`. */
export function describeMiss(file: JsonFile, { path, noun }: Miss): string {
  return `${rendered(path)} is not ${noun}, the shape ${file.reader} reads`;
}

function unread(file: JsonFile, path: Path, noun: string): UnreadShape {
  return new UnreadShape(path, describeMiss(file, { path, noun }));
}

function allows(file: JsonFile, change: Allowance['change'], path: Path): boolean {
  return file.allow.some((allowance) => allowance.change === change && isDeepStrictEqual(allowance.path, path));
}

function firstOf<T>(items: readonly T[], check: (item: T, index: number) => UnreadShape | null): UnreadShape | null {
  for (const [index, item] of items.entries()) {
    const found = check(item, index);
    if (found !== null) return found;
  }
  return null;
}

/** Every value of `read` stands in `next`, of the same kind, unless an allowance names its path. */
function walk(file: JsonFile, read: unknown, next: unknown, path: Path): UnreadShape | null {
  const was = kindOf(read);
  // A JavaScript caller's `undefined` is no value, as a key that is not
  // there is none: nothing of the person's stands there to lose.
  if (was === undefined) return null;
  const is = kindOf(next);
  // 1e999 parses as an infinite number, which JSON writes as null.
  if (was === 'number' && is === 'null' && !Number.isFinite(read)) return unread(file, path, 'a finite number');
  if (is !== was) return was === 'null' && allows(file, 'null-filled', path) ? null : unread(file, path, KIND_NOUN[is ?? was]);
  if (was === 'list') {
    const before = read as readonly unknown[];
    const after = next as readonly unknown[];
    if (after.length < before.length && allows(file, 'items-unaligned', path)) return null;
    return firstOf(before, (item, index) => walk(file, item, after[index], [...path, index]));
  }
  if (was === 'object') {
    const before = read as Json;
    const after = next as Json;
    return firstOf(Object.keys(before), (key) => walk(file, before[key], after[key], [...path, key]));
  }
  return null;
}

/** Where `next` would change the kind of a value `read` holds, or drop one; `null` where it changes none. A `read` of `null`, no file, holds none. */
export function kindChange(file: JsonFile, read: unknown, next: unknown): UnreadShape | null {
  return read === null ? null : walk(file, read, next, []);
}

function at(value: unknown, path: readonly string[]): unknown {
  let here = value;
  for (const key of path) here = isRecord(here) ? here[key] : undefined;
  return here;
}

/**
 * The kind check, then each item shape of the file where this run writes:
 * where `next` holds a value that is not `read`'s, a new key among them.
 * A value the run leaves as it was is the person's to mend, and doctor
 * names it.
 */
function refusal(file: JsonFile, read: unknown, next: unknown): UnreadShape | null {
  return (
    kindChange(file, read, next) ??
    firstOf(file.items, ({ path, shape }) => {
      const written = at(next, path);
      if (isDeepStrictEqual(at(read, path), written)) return null;
      const miss = shape.miss(written);
      return miss === null ? null : unread(file, [...path, ...miss.path], miss.noun);
    })
  );
}

/** A merge's result where it keeps every kind of `current`'s; it throws the UnreadShape where it does not. `null` is nothing to write. */
export function kept<T extends Json>(file: JsonFile, current: Json, next: T | null): T | null {
  if (next === null) return null;
  const found = refusal(file, current, next);
  if (found !== null) throw found;
  return next;
}

/** The value under `key` where the shape holds it, or `absent` where there is none; it throws the UnreadShape for anything else. */
export function existing<T>(file: JsonFile, container: Json, key: string, shape: Shape<T>, absent: T): T {
  const value = container[key];
  if (value === undefined) return absent;
  if (shape.holds(value)) return value;
  const miss = shape.miss(value)!;
  throw unread(file, [key, ...miss.path], miss.noun);
}

function shape<T>(miss: (value: unknown) => Miss | null, refuses: readonly unknown[]): Shape<T> {
  return Object.freeze({ miss, holds: (value: unknown): value is T => miss(value) === null, refuses: Object.freeze(refuses) });
}

const PLUGIN_KEYS: ReadonlySet<string> = new Set(['module', 'options']);

/**
 * A plugin entry spec-brief loads: a module name, or an object of a module
 * name and its options, and nothing else (spec-brief's config.ts:250-264 at
 * v0.17.0, :242-256 at v0.15.0 and v0.16.0, validated by schema.ts:93-131,
 * which refuses an unknown key).
 */
function isPlugin(entry: unknown): boolean {
  if (typeof entry === 'string') return entry !== '';
  return isRecord(entry) && typeof entry['module'] === 'string' && entry['module'] !== '' && Object.keys(entry).every((key) => PLUGIN_KEYS.has(key));
}

export const PLUGIN_NOUN = 'a plugin entry (a module name, or an object of a "module" name and its "options" alone)';

/** spec-brief's `plugins`: a list it loads every entry of. A refusal names the list, or its first entry spec-brief refuses. */
export const PLUGINS: Shape<readonly unknown[]> = shape(
  (value) => {
    if (!Array.isArray(value)) return { path: [], noun: 'a list of plugins' };
    const index = value.findIndex((entry) => !isPlugin(entry));
    return index === -1 ? null : { path: [index], noun: PLUGIN_NOUN };
  },
  [[null], [3], [''], [{}], [{ module: 'm', x: 1 }]],
);

/** spec-graph's `historyPatterns`: a list of strings. A refusal names the whole list. */
export const PATTERNS: Shape<readonly string[]> = shape(
  (value) => (Array.isArray(value) && value.every((pattern) => typeof pattern === 'string') ? null : { path: [], noun: 'a list of path patterns, each a string' }),
  [[3], [null], null],
);

/** spec-brief's `briefs` and `archive`: a string of one character at least (config.ts:173-174 at v0.17.0). */
export const NONEMPTY: Shape<string> = shape((value) => (typeof value === 'string' && value !== '' ? null : { path: [], noun: 'a non-empty string' }), [3, '', null]);

export const SETTINGS = makeFile('Claude Code', ['.claude/settings.json'], [], []);
export const MCP = makeFile('Claude Code', ['.mcp.json'], [], []);
export const CODEX = makeFile('Codex', ['.codex/hooks.json'], [], []);
export const COPILOT = makeFile('GitHub Copilot', ['.github/hooks/spec-harness.json'], [], []);

/** Each other agent's hooks file, by the agent (configure.ts's AGENT_HOOKS). */
export const AGENT_FILES: Readonly<Record<'cursor' | 'gemini' | 'devin', JsonFile>> = Object.freeze({
  cursor: makeFile('Cursor', ['.cursor/hooks.json'], [], []),
  gemini: makeFile('Gemini CLI', ['.gemini/settings.json'], [], []),
  devin: makeFile('Devin', ['.devin/hooks.v1.json'], [], []),
});

export const SPEC_BRIEF = makeFile(
  'spec-brief',
  SPEC_BRIEF_CONFIGS,
  [
    {
      path: ['archiving', 'base'],
      change: 'null-filled',
      reason: "spec-brief's schema reads a null base as none (config.ts:230 at v0.17.0, :222 earlier), and its init writes null there",
    },
    {
      path: ['plugins'],
      change: 'items-unaligned',
      reason: "an earlier release's plugin name is dropped where the current one is listed; PLUGINS checks each entry",
    },
  ],
  [{ path: ['plugins'], shape: PLUGINS }],
);

export const SPEC_GRAPH = makeFile('spec-graph', ['.spec-graph.json', 'spec-graph.config.json'], [], [{ path: ['historyPatterns'], shape: PATTERNS }]);

export const HARNESS = makeFile('spec-harness', [CONFIG_FILE], [{ path: ['base'], change: 'null-filled', reason: 'config.ts reads a null base as unset' }], []);

let bytesOf: (snapshot: Snapshot) => string | null;

/** A file init writes, as the plan read it: the only way to a `Checked`. */
export class Snapshot {
  #brand: undefined;
  // The bytes read, `null` for no file: a string, which no merge can change.
  readonly #text: string | null;
  readonly file: JsonFile;
  readonly path: string;
  /** What the merges read; the check never does, as a merge may have written into it. */
  readonly value: Json | null | 'unreadable';

  private constructor(key: typeof KEY, file: JsonFile, path: string, text: string | null, value: Json | null | 'unreadable') {
    if (key !== KEY) throw new TypeError('Snapshot is made only by Snapshot.read');
    this.#text = text;
    this.file = file;
    this.path = path;
    this.value = value;
    Object.freeze(this);
  }

  static {
    bytesOf = (snapshot) => snapshot.#text;
  }

  /** The plan's one reader of a file init writes, by one of the file's names. */
  static async read(file: JsonFile, root: string, name: string): Promise<Snapshot> {
    if (!JsonFile.is(file)) throw new TypeError('Snapshot.read takes a JsonFile of src/shape.ts');
    if (!file.names.includes(name)) throw new TypeError(`${name} is not a name of the file ${file.reader} reads`);
    const path = join(root, name);
    const { text, value } = await readJsonFile(path);
    return new Snapshot(KEY, file, path, text, value);
  }

  static is(value: unknown): value is Snapshot {
    return #brand in Object(value);
  }
}

/** What init writes to a file, checked against the bytes the plan read of it. */
export class Checked {
  #brand: undefined;
  readonly path: string;
  readonly text: string;

  private constructor(key: typeof KEY, path: string, text: string) {
    if (key !== KEY) throw new TypeError('Checked is made only by Checked.of');
    this.path = path;
    this.text = text;
    Object.freeze(this);
  }

  /**
   * `next` for the snapshot's file, as the text it is written in, where that
   * keeps every kind of the bytes read; it throws the UnreadShape where it
   * does not. What is compared is that text parsed again, not `next`, some
   * values of which JSON writes as another: an infinite number as `null`.
   */
  static of(snapshot: Snapshot, next: Json): Checked {
    if (!Snapshot.is(snapshot) || snapshot.value === 'unreadable') throw new TypeError('Checked.of takes a Snapshot of a file that holds a JSON object, or of none');
    // Parsed afresh, never `snapshot.value`, which a merge may have written
    // into along with its result. No file parses as `null`, which compares nothing.
    const read: unknown = JSON.parse(bytesOf(snapshot) ?? 'null');
    const text = `${JSON.stringify(next, null, 2)}\n`;
    const found = refusal(snapshot.file, read, JSON.parse(text));
    if (found !== null) throw found;
    return new Checked(KEY, snapshot.path, text);
  }

  /** The one writer of a JSON configuration init writes. */
  static async write(value: Checked): Promise<void> {
    if (!(#brand in Object(value))) throw new TypeError('Checked.write writes only a Checked');
    await writeAtomic(value.path, value.text);
  }
}
