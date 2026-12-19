import { describe, expect, it } from 'vitest';

import { foreignVersions, readForeign, SiblingOutputError, type Foreign, type ForeignKind } from '../../src/answers.js';
import type { ArchiveReason } from '../../src/audit.js';
import { SIBLING_OF } from '../../src/siblings.js';

type Document = Record<string, unknown>;

/** What a sibling printed: a document, as JSON on stdout. */
const printed = (document: unknown) => ({ code: 0, stdout: JSON.stringify(document), stderr: '' });

/** A document as the gate reads it. */
const reading = <K extends ForeignKind>(kind: K, document: unknown): Foreign[K] => readForeign(kind, printed(document)).read();

/** The message the gate refuses a document with, which the command prints before exiting 2. */
function refusal(kind: ForeignKind, document: unknown): string {
  // Text that parses is never refused before it is read.
  const answer = readForeign(kind, printed(document));
  try {
    answer.read();
  } catch (error) {
    expect(error).toBeInstanceOf(SiblingOutputError);
    expect((error as Error).name).toBe('SiblingOutputError');
    return (error as Error).message;
  }
  throw new Error('the document was read');
}

const KINDS: readonly ForeignKind[] = ['guard run', 'guard query', 'brief archive', 'brief list'];

// spec-guard's run and query, and who printed them where a version is read from schemaVersion.
const CHECK = { tool: 'spec-guard', command: 'check' };
const QUERIED = { tool: 'spec-guard', command: 'query' };
const RESULTS = [
  { ok: false, description: 'd', message: 'm', kind: 'assert-absence', spec: { file: 'briefs/001.md', line: 22, column: 1 } },
  { ok: true, description: 'd', message: 'm', kind: 'assert-presence' },
];
const ERRORS = [{ message: 'e', raw: '<!-- x -->', spec: { file: 'briefs/001.md', line: 3 } }];
const invalid = (extra: Document = {}) => ({ rule: 'invalid-directive', severity: 'error', message: 'e', hint: 'h', file: 'briefs/001.md', line: 3, column: 1, ...extra });
const failure = (extra: Document = {}) => ({ rule: 'assert-absence', severity: 'error', message: 'd: m', hint: 'h', file: 'briefs/001.md', line: 22, column: 1, ...extra });
const FINDINGS = [failure(), invalid({ raw: '<!-- x -->' })];
// What each version records of the directives it did not run, as spec-guard writes it: v1 the masked ones, v2 every one.
const MASKED = [{ spec: { file: 'briefs/001.md', line: 30, column: 1 }, inside: 'fenced code' }];
const directive = (outcome: unknown, line: number, extra: Document = {}) => ({ spec: { file: 'briefs/001.md', line, column: 1 }, kind: 'assert-absence', attributes: {}, outcome, ...extra });
const DIRECTIVES = [directive('failed', 22), directive('passed', 25), directive('invalid', 3), directive('not-run', 30, { kind: 'assert-presence', reason: 'inside fenced code' })];
const rule = (extra: Document = {}) => ({ document: 'docs/adr/0001.md', line: 5, kind: 'assert-absence', description: 'd', ...extra });
const QUERY = { specFiles: ['docs/adr/0001.md'], results: [{ path: 'src', rules: [rule({ reason: 'gone', bounds: { max: 0 } })] }] };

// spec-brief's archive plan and list.
const reason = (extra: Document = {}) => ({ rule: 'open-task', severity: 'error', message: 'm', ...extra });
const PLAN = { refused: true, blocking: [reason({ hint: 'h', file: 'briefs/001.md', line: 19, path: 'src/db/schema.ts', brief: '001' })], warnings: [reason({ severity: 'warning' })] };
const ROW = {
  id: '012',
  file: 'briefs/012_rotate.md',
  title: '012 - Rotate',
  phase: 'live',
  status: 'active',
  type: 'defect',
  wave: 2,
  dependsOn: ['7'],
  affectedFiles: ['src/auth/**'],
  protectedFiles: ['src/db/schema.ts'],
  tasks: { total: 3, checked: 1 },
  ready: false,
  waitingOn: ['7'],
};
const archive = (schemaVersion: number) => ({ tool: 'spec-brief', version: '0.15.0', command: 'archive', schemaVersion, ok: true, plan: PLAN });
const list = (schemaVersion: number) => ({ tool: 'spec-brief', version: '0.15.0', command: 'list', schemaVersion, ok: true, briefs: [ROW] });

/**
 * A valid document of each version the gate reads, as the sibling prints
 * it. spec-guard 0.35.0 writes `formatVersion` 1 beside `schemaVersion` 1,
 * and its documents are the fixtures of `schemaVersion 1`.
 */
const FIXTURES: { readonly [K in ForeignKind]: Readonly<Record<string, string>> } = {
  'guard run': {
    'formatVersion 1': JSON.stringify({ formatVersion: 1, results: RESULTS, errors: ERRORS, maskedDirectives: MASKED }),
    'schemaVersion 1': JSON.stringify({ ...CHECK, schemaVersion: 1, formatVersion: 1, results: RESULTS, errors: ERRORS, maskedDirectives: MASKED }),
    'schemaVersion 2': JSON.stringify({ ...CHECK, schemaVersion: 2, results: RESULTS, findings: FINDINGS, directives: DIRECTIVES }),
  },
  'guard query': {
    'formatVersion 1': JSON.stringify({ formatVersion: 1, ...QUERY }),
    'schemaVersion 1': JSON.stringify({ ...QUERIED, schemaVersion: 1, formatVersion: 1, ...QUERY }),
    'schemaVersion 2': JSON.stringify({ ...QUERIED, schemaVersion: 2, ...QUERY }),
  },
  'brief archive': {
    'schemaVersion 2': JSON.stringify(archive(2)),
    'schemaVersion 3': JSON.stringify(archive(3)),
  },
  'brief list': {
    'schemaVersion 2': JSON.stringify(list(2)),
    'schemaVersion 3': JSON.stringify(list(3)),
  },
};

// spec-brief gives a reason with no next step no hint, and the plan carries it as given.
const UNHINTED = { rule: 'open-task', severity: 'warning', message: 'm' } as ArchiveReason;

/** A run as compared: how it counts lines is a function, which tests of its own read. */
type Run = Omit<Foreign['guard run'], 'lines'>;
type Comparable<K extends ForeignKind> = K extends 'guard run' ? Run : Foreign[K];
const comparable = <K extends ForeignKind>(kind: K, read: Foreign[K]): Comparable<K> => {
  if (kind !== 'guard run') return read as Comparable<K>;
  const { lines, ...rest } = read as Foreign['guard run'];
  expect(lines).toBeTypeOf('function');
  return rest as Comparable<K>;
};

/** What every fixture of a kind reads as, a run's what its first version reads as. */
const READINGS: { readonly [K in ForeignKind]: Comparable<K> } = {
  'guard run': {
    results: [
      { ok: false, description: 'd', message: 'm', spec: { file: 'briefs/001.md', line: 22 } },
      { ok: true, description: 'd', message: 'm', spec: undefined },
    ],
    errors: [{ message: 'e', raw: '<!-- x -->', spec: { file: 'briefs/001.md', line: 3 } }],
    notRun: [{ spec: { file: 'briefs/001.md', line: 30 }, subject: '@assert', reason: 'inside fenced code' }],
    covering: [
      { file: 'briefs/001.md', line: 22 },
      { file: 'briefs/001.md', line: 3 },
      { file: 'briefs/001.md', line: 30 },
    ],
    recordsNeverClosed: false,
  },
  'guard query': {
    specFiles: ['docs/adr/0001.md'],
    unmatchedSpecs: [],
    results: [[{ document: 'docs/adr/0001.md', line: 5, kind: 'assert-absence', description: 'd', reason: 'gone', inForce: true }]],
  },
  'brief archive': {
    blocking: [{ rule: 'open-task', severity: 'error', message: 'm', hint: 'h', file: 'briefs/001.md', line: 19, path: 'src/db/schema.ts' }],
    warnings: [UNHINTED],
  },
  'brief list': { rows: [ROW] as Foreign['brief list']['rows'], inputs: null },
};

/** What a run of a version reads as where it differs from its first: v2 records every directive, and its never-closed ones. */
const RUNS: Readonly<Record<string, Run>> = {
  'formatVersion 1': READINGS['guard run'],
  'schemaVersion 1': READINGS['guard run'],
  'schemaVersion 2': {
    ...READINGS['guard run'],
    notRun: [{ spec: { file: 'briefs/001.md', line: 30 }, subject: '@assert-presence', reason: 'inside fenced code' }],
    covering: [22, 25, 3, 30].map((line) => ({ file: 'briefs/001.md', line })),
    recordsNeverClosed: true,
  },
};

/** What the fixture of a kind and version reads as. */
const expected = (kind: ForeignKind, label: string): unknown => (kind === 'guard run' ? RUNS[label] : READINGS[kind]);

/** The sibling and its command, as each kind's refusals name them. */
const PRINTER: Readonly<Record<ForeignKind, string>> = { 'guard run': 'spec-guard', 'guard query': 'spec-guard query', 'brief archive': 'spec-brief archive', 'brief list': 'spec-brief list' };
const SIBLING: Readonly<Record<ForeignKind, string>> = { 'guard run': 'spec-guard', 'guard query': 'spec-guard', 'brief archive': 'spec-brief', 'brief list': 'spec-brief' };

/** The end of every refusal of a version, by the sibling. */
const GUARD_READS = 'this spec-harness reads formatVersion 1, schemaVersion 1 and schemaVersion 2: upgrade spec-harness, or pin spec-guard to a release this one reads';
const BRIEF_READS = 'this spec-harness reads schemaVersion 2 and schemaVersion 3: upgrade spec-harness, or pin spec-brief to a release this one reads';
const READS: Readonly<Record<ForeignKind, string>> = { 'guard run': GUARD_READS, 'guard query': GUARD_READS, 'brief archive': BRIEF_READS, 'brief list': BRIEF_READS };

/** The lists each version always writes, by their place in the document: in a row or a result, the first one's. */
const LIST_ROWS = ['briefs', 'briefs[0].dependsOn', 'briefs[0].affectedFiles', 'briefs[0].protectedFiles', 'briefs[0].waitingOn'];
const QUERY_LISTS = ['specFiles', 'results', 'results[0].rules'];
const PLAN_LISTS = ['plan', 'plan.blocking', 'plan.warnings'];
const REQUIRED: { readonly [K in ForeignKind]: Readonly<Record<string, readonly string[]>> } = {
  'guard run': {
    'formatVersion 1': ['results', 'errors', 'maskedDirectives'],
    'schemaVersion 1': ['results', 'errors', 'maskedDirectives'],
    'schemaVersion 2': ['results', 'findings', 'directives'],
  },
  'guard query': { 'formatVersion 1': QUERY_LISTS, 'schemaVersion 1': QUERY_LISTS, 'schemaVersion 2': QUERY_LISTS },
  'brief archive': { 'schemaVersion 2': PLAN_LISTS, 'schemaVersion 3': PLAN_LISTS },
  'brief list': { 'schemaVersion 2': LIST_ROWS, 'schemaVersion 3': LIST_ROWS },
};

/** Each fixture, parsed, with the field and the number its label names. */
function* fixtures(): Generator<{ kind: ForeignKind; label: string; document: Document; field: string; version: number }> {
  for (const kind of KINDS) {
    for (const [label, text] of Object.entries(FIXTURES[kind])) {
      const [field, version] = label.split(' ') as [string, string];
      yield { kind, label, document: JSON.parse(text) as Document, field, version: Number(version) };
    }
  }
}

/** A document without the field at a place such as `results[0].rules`. */
function without(document: Document, where: string): Document {
  const copy = structuredClone(document);
  const steps = where.match(/[^.[\]]+/g)!;
  let at = copy;
  for (const step of steps.slice(0, -1)) at = at[step] as Document;
  delete at[steps.at(-1)!];
  return copy;
}

const versionless = (document: Document): Document => Object.fromEntries(Object.entries(document).filter(([key]) => key !== 'formatVersion' && key !== 'schemaVersion'));

describe('the gate every document a sibling prints passes', () => {
  it('names the versions it reads of each kind, and has a fixture of each', () => {
    const guard = ['formatVersion 1', 'schemaVersion 1', 'schemaVersion 2'];
    expect(foreignVersions('guard run')).toEqual(guard);
    expect(foreignVersions('guard query')).toEqual(guard);
    expect(foreignVersions('brief archive')).toEqual(['schemaVersion 2', 'schemaVersion 3']);
    expect(foreignVersions('brief list')).toEqual(['schemaVersion 2', 'schemaVersion 3']);
    for (const kind of KINDS) {
      expect(Object.keys(FIXTURES[kind]), kind).toEqual(foreignVersions(kind));
      expect(Object.keys(REQUIRED[kind]), kind).toEqual(foreignVersions(kind));
    }
  });

  it('names in its refusals the sibling each kind is asked of', () => {
    // siblings.ts runs the program its own table names; a refusal that named another would send the reader to the wrong one.
    expect(Object.keys(SIBLING_OF)).toEqual(KINDS);
    for (const kind of KINDS) {
      expect(SIBLING_OF[kind], kind).toBe(SIBLING[kind]);
      expect(() => readForeign(kind, { code: 1, stdout: '', stderr: '' }), kind).toThrow(new SiblingOutputError(`${SIBLING_OF[kind]} exited 1 without JSON`));
      expect(refusal(kind, null), kind).toMatch(new RegExp(`^${SIBLING_OF[kind]} `));
    }
  });

  it('reads each version of each kind', () => {
    for (const { kind, label } of fixtures()) {
      const answer = readForeign(kind, { code: 0, stdout: FIXTURES[kind][label]!, stderr: '' });
      expect(comparable(kind, answer.read()), `${kind} ${label}`).toEqual(expected(kind, label));
    }
  });

  it('refuses a version it does not know, naming the field and the number', () => {
    for (const { kind, label, document, field } of fixtures()) {
      expect(refusal(kind, { ...document, [field]: 99 }), `${kind} ${label}`).toBe(`${PRINTER[kind]} printed ${field} 99; ${READS[kind]}`);
    }
  });

  it('refuses a version written as text, whatever number it spells, and says that it is text', () => {
    for (const { kind, label, document, field, version } of fixtures()) {
      expect(refusal(kind, { ...document, [field]: String(version) }), `${kind} ${label}`).toBe(
        `${PRINTER[kind]} printed ${field} "${version}", text where ${SIBLING[kind]} writes a number; ${READS[kind]}`,
      );
    }
  });

  it('refuses a version that is null, or anything else but a number', () => {
    for (const { kind, label, document, field } of fixtures()) {
      expect(refusal(kind, { ...document, [field]: null }), `${kind} ${label}`).toBe(`${PRINTER[kind]} printed ${field} null where ${SIBLING[kind]} writes a number; ${READS[kind]}`);
    }
    expect(refusal('guard run', { ...CHECK, schemaVersion: { major: 2 }, results: [], findings: [] })).toBe(`spec-guard printed schemaVersion {"major":2} where spec-guard writes a number; ${GUARD_READS}`);
    expect(refusal('brief list', { ...list(2), schemaVersion: true })).toBe(`spec-brief list printed schemaVersion true where spec-brief writes a number; ${BRIEF_READS}`);
  });

  it('refuses a document without a version, naming every field one is written in, newest first', () => {
    const nouns: Readonly<Record<ForeignKind, string>> = {
      'guard run': 'a run without schemaVersion or formatVersion',
      'guard query': 'an answer without schemaVersion or formatVersion',
      'brief archive': 'a plan without schemaVersion',
      'brief list': 'a list without schemaVersion',
    };
    for (const { kind, label, document } of fixtures()) {
      expect(refusal(kind, versionless(document)), `${kind} ${label}`).toBe(`${PRINTER[kind]} printed ${nouns[kind]}; ${READS[kind]}`);
    }
  });

  it('refuses a number in a field that never had it: formatVersion 2 from spec-guard, schemaVersion 1 from spec-brief', () => {
    for (const { kind, label, document } of fixtures()) {
      const [field, version] = SIBLING[kind] === 'spec-guard' ? ['formatVersion', 2] : ['schemaVersion', 1];
      expect(refusal(kind, { ...versionless(document), [field]: version }), `${kind} ${label}`).toBe(`${PRINTER[kind]} printed ${field} ${version}; ${READS[kind]}`);
    }
  });

  it('reads a document by the newest field it writes a version in', () => {
    // A formatVersion left beside a newer schemaVersion names nothing.
    expect(reading('guard run', { ...CHECK, schemaVersion: 2, formatVersion: 1, results: [], findings: [invalid()], directives: [] }).errors).toHaveLength(1);
    expect(refusal('guard run', { ...CHECK, schemaVersion: 3, formatVersion: 1, results: [], errors: [] })).toBe(`spec-guard printed schemaVersion 3; ${GUARD_READS}`);
  });

  it('refuses a document without a list its version always writes, naming where it is missing', () => {
    for (const { kind, label, document } of fixtures()) {
      for (const where of REQUIRED[kind][label]!) {
        expect(refusal(kind, without(document, where)), `${kind} ${label} ${where}`).toBe(`${PRINTER[kind]} printed a document without ${where}`);
      }
    }
  });

  it('refuses a document read by its schemaVersion that names another tool or another command, or leaves either out', () => {
    const rows: readonly (readonly [ForeignKind, Document, string])[] = [
      ['guard run', { tool: 'spec-brief' }, 'tool "spec-brief" where spec-guard writes "spec-guard"'],
      ['guard run', { command: 'query' }, 'command "query" where spec-guard writes "check"'],
      ['guard run', { tool: undefined }, 'no tool where spec-guard writes "spec-guard"'],
      ['guard run', { command: undefined }, 'no command where spec-guard writes "check"'],
      ['guard query', { tool: 'spec-brief' }, 'tool "spec-brief" where spec-guard writes "spec-guard"'],
      ['guard query', { command: 'check' }, 'command "check" where spec-guard writes "query"'],
      ['guard query', { tool: undefined }, 'no tool where spec-guard writes "spec-guard"'],
      ['guard query', { command: undefined }, 'no command where spec-guard writes "query"'],
      ['brief archive', { tool: 'spec-guard' }, 'tool "spec-guard" where spec-brief writes "spec-brief"'],
      ['brief archive', { command: 'list' }, 'command "list" where spec-brief writes "archive"'],
      ['brief archive', { tool: undefined }, 'no tool where spec-brief writes "spec-brief"'],
      ['brief archive', { command: undefined }, 'no command where spec-brief writes "archive"'],
      ['brief list', { tool: 'spec-guard' }, 'tool "spec-guard" where spec-brief writes "spec-brief"'],
      ['brief list', { command: 'archive' }, 'command "archive" where spec-brief writes "list"'],
      ['brief list', { tool: undefined }, 'no tool where spec-brief writes "spec-brief"'],
      ['brief list', { command: undefined }, 'no command where spec-brief writes "list"'],
    ];
    for (const { kind, label, document, field } of fixtures()) {
      for (const [of, change, said] of rows) {
        if (of === kind && field === 'schemaVersion') expect(refusal(kind, { ...document, ...change }), `${kind} ${label} ${JSON.stringify(change)}`).toBe(`${PRINTER[kind]} printed ${said}`);
      }
    }
    // Before the version: a document of another tool is said to be one, not one of an unknown version.
    expect(refusal('brief list', { tool: 'spec-guard', command: 'list', schemaVersion: 1 })).toBe('spec-brief list printed tool "spec-guard" where spec-brief writes "spec-brief"');
    expect(refusal('guard run', { ...QUERIED, schemaVersion: 9 })).toBe('spec-guard printed command "query" where spec-guard writes "check"');
    // A check with no assertions is no query that no rule governs, in each version that writes who printed it.
    for (const label of ['schemaVersion 1', 'schemaVersion 2']) {
      const check = { ...(JSON.parse(FIXTURES['guard run'][label]!) as Document), specFiles: ['docs/adr/0001.md'], results: [] };
      expect(refusal('guard query', check), label).toBe('spec-guard query printed command "check" where spec-guard writes "query"');
    }
  });

  it("checks no identity beside formatVersion alone, which spec-guard wrote with neither field before 0.35.0", () => {
    for (const kind of ['guard run', 'guard query'] as const) {
      const document = JSON.parse(FIXTURES[kind]['formatVersion 1']!) as Document;
      expect(comparable(kind, reading(kind, { ...document, tool: 'spec-brief', command: 'list' })), kind).toEqual(READINGS[kind]);
    }
  });

  it('refuses a document that is not an object, before anything in it', () => {
    for (const kind of KINDS) {
      for (const document of [null, 5, [], 'x', true]) {
        expect(refusal(kind, document), `${kind} ${JSON.stringify(document)}`).toBe(`${PRINTER[kind]} printed a document that is not an object`);
      }
    }
  });

  it('refuses text that is no JSON as it is handed over, with the exit code and the first three lines the sibling said', () => {
    const at = (kind: ForeignKind, run: { code: number; stdout: string; stderr: string }): string => {
      try {
        readForeign(kind, run);
      } catch (error) {
        expect(error).toBeInstanceOf(SiblingOutputError);
        return (error as Error).message;
      }
      throw new Error('the text was taken');
    };
    expect(at('guard run', { code: 2, stdout: '', stderr: 'one\ntwo\nthree\nfour\n' })).toBe('spec-guard exited 2 without JSON: one two three');
    expect(at('guard query', { code: 1, stdout: '', stderr: '\nspec-guard: no config\n' })).toBe('spec-guard exited 1 without JSON: spec-guard: no config');
    // What it printed on stdout, where it said nothing on stderr.
    expect(at('brief archive', { code: 0, stdout: '\nUsage: spec-brief archive <id>\n', stderr: ' \n ' })).toBe('spec-brief exited 0 without JSON: Usage: spec-brief archive <id>');
    expect(at('brief list', { code: 3, stdout: 'not json', stderr: 'it broke' })).toBe('spec-brief exited 3 without JSON: it broke');
    expect(at('brief list', { code: 1, stdout: '', stderr: '' })).toBe('spec-brief exited 1 without JSON');
    expect(at('guard run', { code: 1, stdout: '{"schemaVersion":2', stderr: '' })).toBe('spec-guard exited 1 without JSON: {"schemaVersion":2');
  });

  it('hands over the exit code and stderr at once, and leaves the checks to read(), so that a caller says what it says of the code first', () => {
    const answer = readForeign('guard run', { code: 2, stdout: '{}', stderr: 'spec-guard: no spec file\n' });
    expect(answer.code).toBe(2);
    expect(answer.stderr).toBe('spec-guard: no spec file\n');
    expect(() => answer.read()).toThrow(`spec-guard printed a run without schemaVersion or formatVersion; ${GUARD_READS}`);
  });
});

describe('spec-guard query', () => {
  const query = (extra: Document) => ({ ...QUERIED, schemaVersion: 2, specFiles: [], results: [], ...extra });

  it("reads each result's rules, a missing reason as none and a missing inForce as in force", () => {
    const document = query({ results: [{ path: 'src', rules: [rule({ reason: 'gone', inForce: false, bounds: { max: 0 } }), rule({ reason: null }), rule()] }, { path: 'lib', rules: [] }] });
    const read = { document: 'docs/adr/0001.md', line: 5, kind: 'assert-absence', description: 'd' };
    expect(reading('guard query', document).results).toEqual([
      [
        { ...read, reason: 'gone', inForce: false },
        { ...read, reason: null, inForce: true },
        { ...read, reason: null, inForce: true },
      ],
      [],
    ]);
    expect(reading('guard query', query({ results: [{ rules: [rule({ inForce: true })] }] })).results[0]![0]!.inForce).toBe(true);
  });

  it('refuses a document of another shape, naming the field', () => {
    const refused = (document: unknown) => refusal('guard query', document);
    expect(refused(query({ results: 5 }))).toBe('spec-guard query printed results that is not a list');
    expect(refused(query({ results: ['src'] }))).toBe('spec-guard query printed results[0] that is not an object');
    expect(refused(query({ results: [{ rules: {} }] }))).toBe('spec-guard query printed results[0].rules that is not a list');
    expect(refused(query({ results: [{ rules: [] }, { rules: [rule(), 7] }] }))).toBe('spec-guard query printed results[1].rules[1] that is not an object');
    expect(refused(query({ specFiles: 'docs/a.md' }))).toBe('spec-guard query printed specFiles that is not a list');
    expect(refused(query({ specFiles: ['docs/a.md', 5] }))).toBe('spec-guard query printed specFiles[1] that is not text');
    const field = (extra: Document) => refused(query({ results: [{ rules: [rule(extra)] }] }));
    expect(field({ document: undefined })).toBe('spec-guard query printed results[0].rules[0].document that is not text');
    expect(field({ line: '5' })).toBe('spec-guard query printed results[0].rules[0].line that is not a number');
    expect(field({ kind: 3 })).toBe('spec-guard query printed results[0].rules[0].kind that is not text');
    expect(field({ description: null })).toBe('spec-guard query printed results[0].rules[0].description that is not text');
    expect(field({ reason: 5 })).toBe('spec-guard query printed results[0].rules[0].reason that is not text or null');
    expect(field({ inForce: 'yes' })).toBe('spec-guard query printed results[0].rules[0].inForce that is not true or false');
  });

  it('reads the spec files and the patterns that matched no file, none where it names none', () => {
    expect(reading('guard query', query({ specFiles: ['docs/a.md'], unmatchedSpecs: ['rfcs/*.md', 'notes/**/*.md'] }))).toMatchObject({
      specFiles: ['docs/a.md'],
      unmatchedSpecs: ['rfcs/*.md', 'notes/**/*.md'],
    });
    // spec-guard leaves the list out where each pattern matched a file.
    expect(reading('guard query', query({ specFiles: ['docs/a.md'] })).unmatchedSpecs).toEqual([]);
    expect(reading('guard query', query({ unmatchedSpecs: [] })).unmatchedSpecs).toEqual([]);
  });

  it('refuses patterns of another shape, naming the field', () => {
    expect(refusal('guard query', query({ unmatchedSpecs: 'rfcs/*.md' }))).toBe('spec-guard query printed unmatchedSpecs that is not a list');
    expect(refusal('guard query', query({ unmatchedSpecs: null }))).toBe('spec-guard query printed unmatchedSpecs that is not a list');
    expect(refusal('guard query', query({ unmatchedSpecs: ['rfcs/*.md', 5] }))).toBe('spec-guard query printed unmatchedSpecs[1] that is not text');
  });
});

describe('a spec-guard run', () => {
  const result = (extra: Document = {}) => ({ ok: false, description: 'd', message: 'm', kind: 'assert-absence', ...extra });
  const results = [result({ spec: { file: 'briefs/001.md', line: 22, column: 1 } }), result({ ok: true })];
  const read = READINGS['guard run'].results;
  // The results and the errors of a run, with the list of directives its version writes left empty where a test gives none.
  const run = (document: Document) => {
    const recorded = document['schemaVersion'] === 2 ? { directives: [] } : { maskedDirectives: [] };
    const { results, errors } = reading('guard run', { ...recorded, ...document });
    return { results, errors };
  };
  const at = (line: number, file = 'briefs/001.md') => ({ file, line });
  const one = (extra: Document) => ({ ...CHECK, schemaVersion: 1, results: [], errors: [], maskedDirectives: [], ...extra });
  const two = (extra: Document) => ({ ...CHECK, schemaVersion: 2, results: [], findings: [], directives: [], ...extra });

  it('reads the results and the errors of version 1, each placed where spec-guard places it, and a missing raw as empty', () => {
    const errors = [{ message: 'e', raw: '<!-- x -->', spec: { file: 'briefs/001.md', line: 3 } }, { message: 'nowhere' }];
    const expected = {
      results: read,
      errors: [
        { message: 'e', raw: '<!-- x -->', spec: { file: 'briefs/001.md', line: 3 } },
        { message: 'nowhere', raw: '', spec: undefined },
      ],
    };
    expect(run({ ...CHECK, schemaVersion: 1, formatVersion: 1, results, errors })).toEqual(expected);
    expect(run({ formatVersion: 1, results, errors })).toEqual(expected);
    expect(run({ ...CHECK, schemaVersion: 1, results: [], errors: [] })).toEqual({ results: [], errors: [] });
  });

  it("reads the unreadable directives of version 2 from the invalid-directive findings, and a failed result's finding as that failure", () => {
    const findings = [failure(), invalid({ raw: '<!-- x -->' }), invalid({ message: 'unwritten', file: 'docs/adr/0003.md', line: 9 })];
    expect(run({ ...CHECK, schemaVersion: 2, results, findings })).toEqual({
      results: read,
      errors: [
        { message: 'e', raw: '<!-- x -->', spec: { file: 'briefs/001.md', line: 3 } },
        { message: 'unwritten', raw: '', spec: { file: 'docs/adr/0003.md', line: 9 } },
      ],
    });
    // A failed assertion is read from results, never twice from its finding.
    expect(run({ ...CHECK, schemaVersion: 2, results, findings: [failure()] }).errors).toEqual([]);
    // Unreadable whatever its severity: the rule says so.
    expect(run({ ...CHECK, schemaVersion: 2, results: [], findings: [invalid({ severity: 'note' })] }).errors).toEqual([{ message: 'e', raw: '', spec: { file: 'briefs/001.md', line: 3 } }]);
  });

  it('counts an error finding that restates no failed result as unreadable, under its rule, so that a rule spec-guard renames or adds never reads as none', () => {
    const errors = (document: Document) => run({ ...CHECK, schemaVersion: 2, ...document }).errors;
    expect(errors({ results: [], findings: [invalid({ rule: 'unreadable-directive', raw: '<!-- x -->' })] })).toEqual([{ message: 'unreadable-directive: e', raw: '<!-- x -->', spec: at(3) }]);
    expect(errors({ results: [], findings: [failure()] })).toEqual([{ message: 'assert-absence: d: m', raw: '', spec: at(22) }]);
    expect(errors({ results, findings: [failure({ rule: 'assert-presence' })] })).toEqual([{ message: 'assert-presence: d: m', raw: '', spec: at(22) }]);
    expect(errors({ results, findings: [failure({ file: 'briefs/002.md' })] })).toEqual([{ message: 'assert-absence: d: m', raw: '', spec: at(22, 'briefs/002.md') }]);
    expect(errors({ results, findings: [failure({ line: 23 })] })).toEqual([{ message: 'assert-absence: d: m', raw: '', spec: at(23) }]);
    // One finding restates one failed result; a second is not that failure.
    expect(errors({ results, findings: [failure(), failure()] })).toEqual([{ message: 'assert-absence: d: m', raw: '', spec: at(22) }]);
    // A result that passed is no failure for a finding to restate.
    expect(errors({ results: [result({ ok: true, spec: at(22) })], findings: [failure()] })).toHaveLength(1);
    // A warning or a note fails nothing in spec-guard's own run.
    expect(errors({ results: [], findings: [failure({ severity: 'warning' }), failure({ severity: 'note' })] })).toEqual([]);
  });

  it('refuses a run that keeps its unreadable directives in the field of another version, where a reader of its own would see none', () => {
    expect(refusal('guard run', { ...CHECK, schemaVersion: 2, results: [], errors: [] })).toBe('spec-guard printed a document without findings');
    expect(refusal('guard run', { ...CHECK, schemaVersion: 1, results: [], findings: [] })).toBe('spec-guard printed a document without errors');
  });

  it('reads each masked directive of version 1 as not run, inside what spec-guard says, and covers an opening with every entry it places', () => {
    const masked = (line: number, inside = 'fenced code', file = 'briefs/001.md') => ({ spec: { file, line, column: 1 }, inside });
    for (const document of [{ formatVersion: 1 }, { ...CHECK, schemaVersion: 1, formatVersion: 1 }, { ...CHECK, schemaVersion: 1 }]) {
      const read = reading('guard run', {
        ...document,
        results,
        errors: [{ message: 'e', spec: at(3) }, { message: 'nowhere' }],
        maskedDirectives: [masked(30), masked(31, 'raw HTML', 'docs/adr/0003.md')],
      });
      // Worded as spec-guard 0.36.0 words the same directive; which brief it is in is the audit's to say.
      expect(read.notRun, JSON.stringify(document)).toEqual([
        { spec: at(30), subject: '@assert', reason: 'inside fenced code' },
        { spec: at(31, 'docs/adr/0003.md'), subject: '@assert', reason: 'inside raw HTML' },
      ]);
      // A result or an error placed nowhere stands for no opening.
      expect(read.covering).toEqual([at(22), at(3), at(30), at(31, 'docs/adr/0003.md')]);
      expect(read.recordsNeverClosed).toBe(false);
    }
  });

  it('reads each directive of version 2 that spec-guard did not run, by its outcome, and covers an opening with its record alone', () => {
    const records = (...directives: unknown[]) => reading('guard run', two({ directives }));
    // Run, or not read: results and errors account for it.
    for (const outcome of ['passed', 'failed', 'invalid']) {
      expect(records(directive(outcome, 4)), outcome).toMatchObject({ notRun: [], covering: [at(4)], recordsNeverClosed: true });
    }
    expect(records(directive('not-run', 4, { reason: 'never closed' }), directive('not-run', 5, { kind: 'assert-count', reason: 'inside indented code' })).notRun).toEqual([
      { spec: at(4), subject: '@assert-absence', reason: 'never closed' },
      { spec: at(5), subject: '@assert-count', reason: 'inside indented code' },
    ]);
    // What this release does not know is never read as run.
    expect(records(directive('skipped', 4, { reason: 'r' })).notRun).toEqual([{ spec: at(4), subject: '@assert-absence', reason: 'spec-guard gave the outcome "skipped"' }]);
    for (const outcome of [undefined, null, 5, ['not-run']]) {
      expect(records(directive(outcome, 4, { reason: 'r' })).notRun, JSON.stringify(outcome)).toEqual([{ spec: at(4), subject: '@assert-absence', reason: 'spec-guard gave no outcome' }]);
    }
    // Each record covers its opening, in another file too, whatever its outcome, in the order spec-guard lists them.
    expect(records(directive('passed', 9), directive('not-run', 4, { reason: 'r', spec: at(4, 'docs/adr/0003.md') }), directive('mystery', 1)).covering).toEqual([at(9), at(4, 'docs/adr/0003.md'), at(1)]);
    // A result covers nothing: a second opening on its line is recorded by a record of its own, or by none.
    expect(reading('guard run', two({ results, findings: [failure()] })).covering).toEqual([]);
  });

  it('counts lines as the release that printed the run counts them: a lone carriage return ends one from 0.35.0, and none before', () => {
    const text = 'a\r<!-- @assert-x\r\nb\n<!-- @assert-y';
    const offsets = [0, 2, text.indexOf('b'), text.lastIndexOf('<')];
    const lines = (document: Document) => offsets.map((offset) => reading('guard run', document).lines(text)(offset));
    expect(lines({ formatVersion: 1, results: [], errors: [], maskedDirectives: [] })).toEqual([1, 1, 2, 3]);
    expect(lines(one({ formatVersion: 1 }))).toEqual([1, 2, 3, 4]);
    expect(lines(one({}))).toEqual([1, 2, 3, 4]);
    expect(lines(two({}))).toEqual([1, 2, 3, 4]);
  });

  it('refuses a document of another shape, naming the field', () => {
    const refused = (document: unknown) => refusal('guard run', document);
    expect(refused(one({ results: 5 }))).toBe('spec-guard printed results that is not a list');
    expect(refused(one({ results: [5] }))).toBe('spec-guard printed results[0] that is not an object');
    expect(refused(one({ results: [result({ ok: 'false' })] }))).toBe('spec-guard printed results[0].ok that is not true or false');
    expect(refused(one({ results: [result({ description: undefined })] }))).toBe('spec-guard printed results[0].description that is not text');
    expect(refused(one({ results: [result({ message: 5 })] }))).toBe('spec-guard printed results[0].message that is not text');
    expect(refused(one({ results: [result({ spec: 'briefs/001.md' })] }))).toBe('spec-guard printed results[0].spec that is not an object');
    expect(refused(one({ results: [result({ spec: { file: 5, line: 1 } })] }))).toBe('spec-guard printed results[0].spec.file that is not text');
    expect(refused(one({ results: [result({ spec: { file: 'a.md', line: '1' } })] }))).toBe('spec-guard printed results[0].spec.line that is not a number');
    expect(refused(one({ errors: { message: 'e' } }))).toBe('spec-guard printed errors that is not a list');
    expect(refused(one({ errors: ['e'] }))).toBe('spec-guard printed errors[0] that is not an object');
    expect(refused(one({ errors: [{ raw: 'x' }] }))).toBe('spec-guard printed errors[0].message that is not text');
    expect(refused(one({ errors: [{ message: 'e', raw: 5 }] }))).toBe('spec-guard printed errors[0].raw that is not text');
    expect(refused(one({ errors: [{ message: 'e', spec: { line: 1 } }] }))).toBe('spec-guard printed errors[0].spec.file that is not text');
    expect(refused(two({ results: { ok: true } }))).toBe('spec-guard printed results that is not a list');
    expect(refused(two({ findings: { rule: 'invalid-directive' } }))).toBe('spec-guard printed findings that is not a list');
    expect(refused(two({ findings: ['e'] }))).toBe('spec-guard printed findings[0] that is not an object');
    expect(refused(two({ findings: [invalid({ rule: 5 })] }))).toBe('spec-guard printed findings[0].rule that is not text');
    expect(refused(two({ findings: [invalid({ severity: 5 })] }))).toBe('spec-guard printed findings[0].severity that is not text');
    expect(refused(two({ findings: [invalid({ severity: 'fatal' })] }))).toBe('spec-guard printed findings[0].severity that is not one of error, warning, note');
    expect(refused(two({ findings: [invalid({ message: undefined })] }))).toBe('spec-guard printed findings[0].message that is not text');
    expect(refused(two({ findings: [invalid({ file: undefined })] }))).toBe('spec-guard printed findings[0].file that is not text');
    expect(refused(two({ findings: [invalid({ line: '3' })] }))).toBe('spec-guard printed findings[0].line that is not a number');
    expect(refused(two({ findings: [invalid({ raw: 5 })] }))).toBe('spec-guard printed findings[0].raw that is not text');
    // A failed result is matched to its finding by its kind and its place.
    expect(refused(two({ results: [result({ kind: undefined, spec: { file: 'a.md', line: 1 } })] }))).toBe('spec-guard printed results[0].kind that is not text');
    expect(refused(two({ results: [result()] }))).toBe('spec-guard printed results[0].spec that is not an object');
    expect(run(two({ results: [result({ ok: true, kind: undefined })] })).results).toHaveLength(1);
    expect(refused(one({ maskedDirectives: { inside: 'fenced code' } }))).toBe('spec-guard printed maskedDirectives that is not a list');
    expect(refused(one({ maskedDirectives: ['x'] }))).toBe('spec-guard printed maskedDirectives[0] that is not an object');
    expect(refused(one({ maskedDirectives: [{ inside: 'fenced code' }] }))).toBe('spec-guard printed a document without maskedDirectives[0].spec');
    expect(refused(one({ maskedDirectives: [{ spec: 'briefs/001.md', inside: 'fenced code' }] }))).toBe('spec-guard printed maskedDirectives[0].spec that is not an object');
    expect(refused(one({ maskedDirectives: [{ spec: { line: 1 }, inside: 'fenced code' }] }))).toBe('spec-guard printed maskedDirectives[0].spec.file that is not text');
    expect(refused(one({ maskedDirectives: [{ spec: { file: 'a.md', line: '1' }, inside: 'fenced code' }] }))).toBe('spec-guard printed maskedDirectives[0].spec.line that is not a number');
    expect(refused(one({ maskedDirectives: [{ spec: at(1) }] }))).toBe('spec-guard printed maskedDirectives[0].inside that is not text');
    expect(refused(two({ directives: { outcome: 'passed' } }))).toBe('spec-guard printed directives that is not a list');
    expect(refused(two({ directives: [5] }))).toBe('spec-guard printed directives[0] that is not an object');
    expect(refused(two({ directives: [directive('passed', 1, { spec: undefined })] }))).toBe('spec-guard printed a document without directives[0].spec');
    expect(refused(two({ directives: [directive('passed', 1, { spec: [] })] }))).toBe('spec-guard printed directives[0].spec that is not an object');
    expect(refused(two({ directives: [directive('passed', 1, { spec: { line: 1 } })] }))).toBe('spec-guard printed directives[0].spec.file that is not text');
    expect(refused(two({ directives: [directive('passed', 1, { spec: { file: 'a.md' } })] }))).toBe('spec-guard printed directives[0].spec.line that is not a number');
    expect(refused(two({ directives: [directive('passed', 1, { kind: undefined })] }))).toBe('spec-guard printed directives[0].kind that is not text');
    // Not run, it is reported with why, and a record that does not say is of another shape.
    expect(refused(two({ directives: [directive('not-run', 1)] }))).toBe('spec-guard printed directives[0].reason that is not text');
    expect(refused(two({ directives: [directive('passed', 1), directive('not-run', 2, { reason: 5 })] }))).toBe('spec-guard printed directives[1].reason that is not text');
  });
});

describe('spec-brief archive', () => {
  const plan = (value: unknown) => ({ ...archive(3), plan: value });

  it("reads what it refuses and warns about, with a reason's hint, file, line and path where it gives them", () => {
    expect(reading('brief archive', plan(PLAN))).toEqual(READINGS['brief archive']);
    expect(reading('brief archive', plan({ refused: true, blocking: [reason({ severity: 'note' })], warnings: [] })).blocking).toEqual([{ rule: 'open-task', severity: 'note', message: 'm' }]);
    expect(reading('brief archive', plan({ refused: false, blocking: [], warnings: [] }))).toEqual({ blocking: [], warnings: [] });
    // A warning refuses nothing.
    expect(reading('brief archive', plan({ refused: false, blocking: [], warnings: [reason({ severity: 'warning' })] })).warnings).toEqual([UNHINTED]);
  });

  it('refuses a plan whose refusal is missing, not true or false, or other than its blocking reasons say, as spec-brief refuses exactly where one blocks', () => {
    const refused = (value: Document) => refusal('brief archive', plan(value));
    const blocked = [reason()];
    expect(refused({ blocking: blocked, warnings: [] })).toBe('spec-brief archive printed plan.refused that is not true or false');
    expect(refused({ refused: 'yes', blocking: blocked, warnings: [] })).toBe('spec-brief archive printed plan.refused that is not true or false');
    expect(refused({ refused: true, blocking: [], warnings: [reason({ severity: 'warning' })] })).toBe('spec-brief archive printed plan.refused that is not false, with 0 reason(s) in plan.blocking');
    expect(refused({ refused: false, blocking: [...blocked, reason()], warnings: [] })).toBe('spec-brief archive printed plan.refused that is not true, with 2 reason(s) in plan.blocking');
  });

  it('refuses a document without its plan, or a plan without a list, which read as a plan that refuses nothing', () => {
    expect(refusal('brief archive', { ...archive(3), plan: undefined })).toBe('spec-brief archive printed a document without plan');
    expect(refusal('brief archive', plan({}))).toBe('spec-brief archive printed a document without plan.blocking');
    expect(refusal('brief archive', plan({ blocking: [] }))).toBe('spec-brief archive printed a document without plan.warnings');
  });

  it('refuses a document of another shape, naming the field', () => {
    const refused = (value: unknown) => refusal('brief archive', plan(value));
    expect(refused(5)).toBe('spec-brief archive printed plan that is not an object');
    expect(refused(null)).toBe('spec-brief archive printed plan that is not an object');
    expect(refused({ blocking: {}, warnings: [] })).toBe('spec-brief archive printed plan.blocking that is not a list');
    expect(refused({ blocking: [], warnings: [null] })).toBe('spec-brief archive printed plan.warnings[0] that is not an object');
    const field = (extra: Document) => refused({ blocking: [reason(extra)], warnings: [] });
    expect(field({ rule: undefined })).toBe('spec-brief archive printed plan.blocking[0].rule that is not text');
    expect(field({ severity: 'fatal' })).toBe('spec-brief archive printed plan.blocking[0].severity that is not error, warning or note');
    expect(field({ severity: 2 })).toBe('spec-brief archive printed plan.blocking[0].severity that is not text');
    expect(field({ message: [] })).toBe('spec-brief archive printed plan.blocking[0].message that is not text');
    expect(field({ hint: 5 })).toBe('spec-brief archive printed plan.blocking[0].hint that is not text');
    expect(field({ file: 5 })).toBe('spec-brief archive printed plan.blocking[0].file that is not text');
    expect(field({ line: '19' })).toBe('spec-brief archive printed plan.blocking[0].line that is not a number');
    expect(field({ path: false })).toBe('spec-brief archive printed plan.blocking[0].path that is not text');
  });
});

describe('spec-brief list', () => {
  it('refuses a list with a brief whose id spec-brief cannot read, naming its file and what spec-brief says of it', () => {
    const problem = (message: string) => ({ rule: 'field', field: 'id', line: 2, message });
    const unread = (problems?: unknown) => refusal('brief list', { ...list(3), briefs: [ROW, { ...ROW, id: null, file: 'briefs/x.md', problems }] });
    const fix = 'fix it, so the harness can tell which brief it is';
    expect(unread([problem('"id" is not a string')])).toBe(`spec-brief cannot read the id of briefs/x.md: "id" is not a string; ${fix}`);
    expect(unread([problem('one'), problem('two')])).toBe(`spec-brief cannot read the id of briefs/x.md: one; two; ${fix}`);
    expect(unread([])).toBe(`spec-brief cannot read the id of briefs/x.md; ${fix}`);
    expect(unread()).toBe(`spec-brief cannot read the id of briefs/x.md; ${fix}`);
  });

  it('reads a list whose inputs it cannot read as one not to be given again, and its rows still', () => {
    expect(reading('brief list', { ...list(3), inputs: { keep: true, tool: '0.15.0', files: 'x', directories: [] } })).toEqual({ rows: [ROW], inputs: null });
  });
});
