import { describe, expect, it } from 'vitest';

import { idFromBranch, idKey, sameId } from '../../src/branch.js';
import { readForeign } from '../../src/answers.js';
import { findActive, parseBriefList, SiblingOutputError, SUPPORTED_SCHEMA_VERSIONS, type ActiveBrief } from '../../src/briefs.js';
import type { BriefRow } from '../../src/types.js';
import { DEFAULT_CONFIG } from '../../src/config.js';
import { row } from './helpers.js';

/** A branch as findActive reads it: its name, under one template by default. */
function on(name: string | null, templates: readonly string[] = ['brief/{id}']): { templates: readonly string[]; name: string | null } {
  return { templates, name };
}

function document(briefs: unknown[], overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { tool: 'spec-brief', version: '0.1.0', schemaVersion: 2, command: 'list', ok: true, briefs, ...overrides };
}

const FULL = {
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

/** What spec-brief printed: a document, as JSON text. */
const text = (value: unknown): string => JSON.stringify(value);

function refusal(value: unknown): string {
  try {
    parseBriefList(text(value));
  } catch (error) {
    expect(error).toBeInstanceOf(SiblingOutputError);
    expect((error as Error).name).toBe('SiblingOutputError');
    return (error as Error).message;
  }
  throw new Error('parseBriefList accepted the document');
}

describe('spec-brief list documents', () => {
  it('reads every field of a row', () => {
    expect(parseBriefList(text(document([FULL])))).toEqual([FULL]);
  });

  it('reads the schema versions the gate reads, 2 and 3, and no longer 1, the version of spec-brief 0.1.0', () => {
    expect(SUPPORTED_SCHEMA_VERSIONS).toEqual([2, 3]);
    for (const schemaVersion of [2, 3]) expect(parseBriefList(text(document([FULL], { schemaVersion })))).toHaveLength(1);
    const reads = 'this spec-harness reads schemaVersion 2 and schemaVersion 3: upgrade spec-harness, or pin spec-brief to a release this one reads';
    expect(refusal(document([FULL], { schemaVersion: 1 }))).toBe(`spec-brief list printed schemaVersion 1; ${reads}`);
    expect(refusal(document([FULL], { schemaVersion: 4 }))).toBe(`spec-brief list printed schemaVersion 4; ${reads}`);
    expect(refusal(document([FULL], { schemaVersion: '2' }))).toBe(`spec-brief list printed schemaVersion "2", text where spec-brief writes a number; ${reads}`);
    expect(refusal(document([FULL], { schemaVersion: undefined }))).toBe(`spec-brief list printed a list without schemaVersion; ${reads}`);
  });

  it('takes the text spec-brief printed, and says so to a caller that hands it a parsed document', () => {
    for (const value of [document([FULL]), null, [FULL]]) {
      expect(() => parseBriefList(value as never)).toThrow(new TypeError('parseBriefList takes the text spec-brief list printed since spec-harness 0.30.0, not a parsed document'));
    }
    expect(() => parseBriefList('not json')).toThrow(new SiblingOutputError('spec-brief exited 0 without JSON: not json'));
  });

  it('refuses what is not a list document from spec-brief', () => {
    expect(refusal(null)).toBe('spec-brief list printed a document that is not an object');
    expect(refusal([FULL])).toBe('spec-brief list printed a document that is not an object');
    expect(refusal('text')).toBe('spec-brief list printed a document that is not an object');
    expect(refusal(document([FULL], { tool: 'spec-guard' }))).toBe('spec-brief list printed tool "spec-guard" where spec-brief writes "spec-brief"');
    expect(refusal(document([FULL], { command: 'lint' }))).toBe('spec-brief list printed command "lint" where spec-brief writes "list"');
    expect(refusal(document([FULL], { briefs: {} }))).toBe('spec-brief list printed briefs that is not a list');
    expect(refusal(document([FULL], { briefs: undefined }))).toBe('spec-brief list printed a document without briefs');
  });

  it('refuses a row of the wrong shape, naming the field', () => {
    const refused = (row: unknown, at = 0) => refusal(document(at === 0 ? [row] : [FULL, row]));
    expect(refused('x', 1)).toBe('spec-brief list printed briefs[1] that is not an object');
    expect(refused([FULL])).toBe('spec-brief list printed briefs[0] that is not an object');
    expect(refused({ ...FULL, id: 12 })).toBe('spec-brief list printed briefs[0].id that is not text');
    expect(refused({ ...FULL, file: undefined })).toBe('spec-brief list printed briefs[0].file that is not text');
    expect(refused({ ...FULL, phase: 'done' })).toBe('spec-brief list printed briefs[0].phase that is not "live" or "archived"');
    expect(refused({ ...FULL, title: 3 })).toBe('spec-brief list printed briefs[0].title that is not text');
    expect(refused({ ...FULL, status: false })).toBe('spec-brief list printed briefs[0].status that is not text');
    expect(refused({ ...FULL, type: {} })).toBe('spec-brief list printed briefs[0].type that is not text');
    expect(refused({ ...FULL, dependsOn: '7' })).toBe('spec-brief list printed briefs[0].dependsOn that is not a list');
    expect(refused({ ...FULL, affectedFiles: [1] })).toBe('spec-brief list printed briefs[0].affectedFiles[0] that is not text');
    expect(refused({ ...FULL, protectedFiles: 'src/**' })).toBe('spec-brief list printed briefs[0].protectedFiles that is not a list');
    expect(refused({ ...FULL, waitingOn: ['7', null] })).toBe('spec-brief list printed briefs[0].waitingOn[1] that is not text');
  });

  it('refuses a row without a list spec-brief always writes, where it read as an empty one', () => {
    for (const key of ['dependsOn', 'affectedFiles', 'protectedFiles', 'waitingOn']) {
      expect(refusal(document([FULL, { ...FULL, [key]: undefined }])), key).toBe(`spec-brief list printed a document without briefs[1].${key}`);
    }
  });

  it('fills what a row leaves out with the empty reading, never a guess', () => {
    const lists = { dependsOn: [], affectedFiles: [], protectedFiles: [], waitingOn: [] };
    const [read] = parseBriefList(text(document([{ id: '1', file: 'briefs/001.md', phase: 'archived', ...lists }])));
    expect(read).toEqual({
      id: '1',
      file: 'briefs/001.md',
      title: null,
      phase: 'archived',
      status: null,
      type: null,
      wave: null,
      ...lists,
      tasks: { total: 0, checked: 0 },
      ready: false,
    });
    expect(read).not.toHaveProperty('problems');
  });

  it('reads what spec-brief could not read of a brief, and nothing where it says nothing', () => {
    const problems = [
      { rule: 'field', field: 'protectedFiles', line: 6, message: '"protectedFiles" is an inline list with no closing ]' },
      { rule: 'encoding', field: null, line: 1, message: 'the brief is UTF-16' },
    ];
    expect(parseBriefList(text(document([{ ...FULL, problems }])))).toEqual([{ ...FULL, problems }]);
    // Read whole, and a spec-brief that cannot say, are told apart.
    expect(parseBriefList(text(document([{ ...FULL, problems: [] }])))).toEqual([{ ...FULL, problems: [] }]);
    expect(parseBriefList(text(document([FULL])))[0]).not.toHaveProperty('problems');
    expect(refusal(document([{ ...FULL, problems: {} }]))).toBe('spec-brief list printed briefs[0].problems that is not a list');
    expect(refusal(document([{ ...FULL, problems: ['x'] }]))).toBe('spec-brief list printed briefs[0].problems[0] that is not an object');
    const bad: readonly [Record<string, unknown>, string][] = [
      [{ ...problems[0], rule: 1 }, 'rule that is not text'],
      [{ ...problems[0], field: 2 }, 'field that is not text'],
      [{ rule: 'field', line: 1, message: 'm' }, 'field that is not text'],
      [{ ...problems[0], line: '6' }, 'line that is not a number'],
      [{ ...problems[0], message: null }, 'message that is not text'],
    ];
    for (const [problem, said] of bad) {
      expect(refusal(document([{ ...FULL, problems: [problems[1], problem] }])), JSON.stringify(problem)).toBe(`spec-brief list printed briefs[0].problems[1].${said}`);
    }
  });

  it('reads a wave, tasks and readiness only when they have their types', () => {
    const [read] = parseBriefList(text(document([{ ...FULL, wave: '2', tasks: { total: '3', checked: 1 }, ready: 'yes', title: null }])));
    expect(read?.wave).toBeNull();
    expect(read?.tasks).toEqual({ total: 0, checked: 1 });
    expect(read?.ready).toBe(false);
    expect(read?.title).toBeNull();
    const [counted] = parseBriefList(text(document([{ ...FULL, tasks: { total: 3, checked: '1' } }])));
    expect(counted?.tasks).toEqual({ total: 3, checked: 0 });
    const [other] = parseBriefList(text(document([{ ...FULL, tasks: [3, 1], ready: true }])));
    expect(other?.tasks).toEqual({ total: 0, checked: 0 });
    expect(other?.ready).toBe(true);
  });
});

describe('the active brief', () => {
  const live = row({ id: '012' });
  const other = row({ id: '013', file: 'briefs/013_x.md' });
  const archived = row({ id: '007', file: 'briefs/archive/007_x.md', phase: 'archived' });
  const briefs = [live, other, archived];

  it('is named by the flag first, then the environment, then the branch', () => {
    expect(findActive(briefs, { flag: '012', environment: '013', branch: on('brief/007') })).toEqual({ kind: 'found', brief: live, source: 'flag' });
    expect(findActive(briefs, { environment: '013', branch: on('brief/012') })).toEqual({ kind: 'found', brief: other, source: 'environment' });
    expect(findActive(briefs, { branch: on('brief/013') })).toEqual({ kind: 'found', brief: other, source: 'branch', spelled: '013' });
  });

  it('is named by an argument before all of them, and says so, where it was said to be the flag', () => {
    // A command's own argument, `audit 012`, or a tool call's `brief`.
    expect(findActive(briefs, { argument: '012', flag: '013', environment: '013', branch: on('brief/007') })).toEqual({ kind: 'found', brief: live, source: 'argument' });
    expect(findActive(briefs, { argument: ' 13 ', branch: on('brief/012') })).toEqual({ kind: 'found', brief: other, source: 'argument' });
    expect(findActive(briefs, { argument: '99', flag: '012' })).toEqual({ kind: 'unknown', id: '99', source: 'argument' });
    expect(findActive(briefs, { argument: '7' })).toEqual({ kind: 'archived', brief: archived, source: 'argument' });
    // One that names nothing is passed over here; the command line and the server refuse it before.
    expect(findActive(briefs, { argument: ' ', flag: '013' })).toEqual({ kind: 'found', brief: other, source: 'flag' });
    expect(findActive(briefs, { argument: '', branch: on('brief/012') })).toEqual({ kind: 'found', brief: live, source: 'branch', spelled: '012' });
    expect(findActive(briefs, { argument: undefined, environment: '013' })).toEqual({ kind: 'found', brief: other, source: 'environment' });
  });

  it('skips a flag or an environment that names nothing, and trims what they name', () => {
    expect(findActive(briefs, { flag: '  ', environment: ' 013 ' })).toEqual({ kind: 'found', brief: other, source: 'environment' });
    expect(findActive(briefs, { flag: '', environment: '', branch: on('brief/012') })).toEqual({ kind: 'found', brief: live, source: 'branch', spelled: '012' });
    expect(findActive(briefs, { environment: '   ', branch: on('brief/013') })).toEqual({ kind: 'found', brief: other, source: 'branch', spelled: '013' });
    expect(findActive(briefs, { flag: ' 12 ' })).toEqual({ kind: 'found', brief: live, source: 'flag' });
  });

  it('never falls back when the name it has finds nothing', () => {
    // A flag naming a brief that does not exist is a mistake to fix, not a
    // reason to guard against another brief's contract.
    expect(findActive(briefs, { flag: '99', environment: '012', branch: on('brief/012') })).toEqual({ kind: 'unknown', id: '99', source: 'flag' });
    expect(findActive(briefs, { environment: 'x', branch: on('brief/012') })).toEqual({ kind: 'unknown', id: 'x', source: 'environment' });
    expect(findActive(briefs, { branch: on('brief/98') })).toEqual({ kind: 'unknown', id: '98', source: 'branch' });
  });

  it('compares ids as numbers when both are digits', () => {
    expect(findActive(briefs, { branch: on('brief/12') })).toMatchObject({ kind: 'found', brief: live });
    expect(findActive(briefs, { branch: on('brief/7') })).toMatchObject({ kind: 'archived', brief: archived });
  });

  it('reports an archived brief as archived', () => {
    expect(findActive(briefs, { flag: '007' })).toEqual({ kind: 'archived', brief: archived, source: 'flag' });
  });

  /**
   * Two briefs spec-brief lists under one number, `012` and `12`, are a
   * corpus its duplicate-id lint refuses, live or archived. Taking the live
   * one let `--brief 012` work under 12 where 012 was archived, and the
   * closed round's own branch measure round 12.
   */
  it('refuses a number two listed briefs share, whatever their phases and whatever names it, each id as spec-brief lists it', () => {
    const closed = row({ id: '012', file: 'briefs/archive/012_x.md', phase: 'archived' });
    const reopened = row({ id: '12', file: 'briefs/12_y.md' });
    const twin = row({ id: '12', file: 'briefs/archive/12_z.md', phase: 'archived' });
    for (const corpus of [[closed, reopened], [reopened, closed], [live, reopened], [closed, twin]]) {
      const ids = corpus.map((brief) => brief.id);
      const files = corpus.map((brief) => brief.file);
      const shared = (spelled: string) => ({ kind: 'ambiguous', ids, shared: { spelled, files } });
      expect(findActive(corpus, { flag: '012' })).toEqual({ ...shared('012'), source: 'flag' });
      expect(findActive(corpus, { argument: '12' })).toEqual({ ...shared('12'), source: 'argument' });
      expect(findActive(corpus, { environment: '0012' })).toEqual({ ...shared('0012'), source: 'environment' });
      expect(findActive(corpus, { branch: on('brief/012-x') })).toEqual({ ...shared('012'), source: 'branch' });
      expect(findActive(corpus, { branch: on('brief-12/brief-012', DEFAULT_CONFIG.branches) })).toEqual({ ...shared('12'), source: 'branch' });
    }
    // A number one brief holds is that brief, by its phase.
    expect(findActive([closed, other], { flag: '12' })).toEqual({ kind: 'archived', brief: closed, source: 'flag' });
    expect(findActive([closed, other], { branch: on('brief/12-x') })).toEqual({ kind: 'archived', brief: closed, source: 'branch', spelled: '12' });
  });

  it('is none, with the ways to name one, when nothing names a brief', () => {
    const none = findActive(briefs, {});
    expect(none.kind).toBe('none');
    expect(none).toEqual({
      kind: 'none',
      reason: 'no brief is named: pass --brief <id>, set SPEC_BRIEF, or work on a branch named like brief/<id>-<topic>',
    });
    expect(findActive(briefs, { branch: null })).toEqual(none);
    expect(findActive([live], { flag: undefined, environment: undefined, branch: undefined }).kind).toBe('none');
  });

  it('never guesses from a single live brief', () => {
    expect(findActive([live], {}).kind).toBe('none');
  });

  it('is none where the branch gives no id', () => {
    expect(findActive(briefs, { branch: on('main') })).toEqual(findActive(briefs, {}));
  });
});

/**
 * A branch gives every id its name can carry, shortest first, and the brief
 * is the one of them spec-brief lists (docs/records/2026-12-13-a-branch-names-the-longest-brief.md).
 */
describe('the brief a branch names, of the ids it gives', () => {
  const numbered = row({ id: '012' });
  const slug = row({ id: 'rotate-tokens', file: 'briefs/rotate-tokens.md' });
  const prefix = row({ id: 'rotate', file: 'briefs/rotate.md' });
  const stale = row({ id: 'sync', file: 'briefs/archive/sync.md', phase: 'archived' });

  it('is the longest that names a brief, where one does: a slug brief by its whole name (D10)', () => {
    // brief/rotate-tokens named rotate, and so the brief rotate where both are listed.
    expect(findActive([slug], { branch: on('brief/rotate-tokens') })).toEqual({ kind: 'found', brief: slug, source: 'branch', spelled: 'rotate-tokens' });
    expect(findActive([slug, numbered], { branch: on('brief/rotate-tokens') })).toEqual({ kind: 'found', brief: slug, source: 'branch', spelled: 'rotate-tokens' });
    // Not the longer where only the shorter is listed: brief/012-rotate-tokens is still 012.
    expect(findActive([numbered, slug], { branch: on('brief/012-rotate-tokens') })).toEqual({ kind: 'found', brief: numbered, source: 'branch', spelled: '012' });
    expect(findActive([prefix], { branch: on('brief/rotate-tokens') })).toEqual({ kind: 'found', brief: prefix, source: 'branch', spelled: 'rotate' });
    // Compared as ids are, so brief/12-x is 012.
    expect(findActive([numbered], { branch: on('brief/12-x') })).toEqual({ kind: 'found', brief: numbered, source: 'branch', spelled: '12' });
  });

  it('is archived where the one it names is', () => {
    expect(findActive([stale, numbered], { branch: on('brief/sync-x') })).toEqual({ kind: 'archived', brief: stale, source: 'branch', spelled: 'sync' });
  });

  it('is refused where two of them name briefs, archived or live, each id said once as the branch spells it', () => {
    expect(findActive([prefix, slug], { branch: on('brief/rotate-tokens') })).toEqual({ kind: 'ambiguous', ids: ['rotate', 'rotate-tokens'], source: 'branch' });
    const three = [row({ id: 'a' }), row({ id: 'a-b' }), row({ id: 'a-b-c', phase: 'archived' })];
    expect(findActive(three, { branch: on('brief/a-b-c-d') })).toEqual({ kind: 'ambiguous', ids: ['a', 'a-b', 'a-b-c'], source: 'branch' });
    // A flag or SPEC_BRIEF names one id, and comes first.
    expect(findActive([prefix, slug], { flag: 'rotate', branch: on('brief/rotate-tokens') })).toEqual({ kind: 'found', brief: prefix, source: 'flag' });
  });

  it('is one brief where two ids name it, its number with more or fewer zeros', () => {
    // A star right before {id} reads 012, 12 and 2 from brief012.
    expect(findActive([numbered], { branch: on('brief012', ['brief*{id}']) })).toEqual({ kind: 'found', brief: numbered, source: 'branch', spelled: '012' });
    expect(findActive([numbered, row({ id: '2' })], { branch: on('brief012', ['brief*{id}']) })).toEqual({ kind: 'ambiguous', ids: ['012', '2'], source: 'branch' });
  });

  it('is unknown by the shortest where none names a brief, the id the branch named before', () => {
    expect(findActive([numbered], { branch: on('brief/999-nowhere') })).toEqual({ kind: 'unknown', id: '999', source: 'branch' });
    expect(findActive([slug], { branch: on('brief/rotate-keys') })).toEqual({ kind: 'unknown', id: 'rotate', source: 'branch' });
  });
});

/**
 * 0.29.0's rule, copied as the oracle the change is measured against: the
 * first template that gave any id was the branch's name, and a number two
 * briefs shared was read as the live one.
 */
function released(briefs: readonly BriefRow[], templates: readonly string[], name: string): ActiveBrief {
  const ids = templates.map((template) => idFromBranch(template, name)).find((each) => each.length > 0) ?? [];
  const pick = (id: string): ActiveBrief => {
    const matches = briefs.filter((brief) => sameId(brief.id, id));
    const live = matches.find((brief) => brief.phase === 'live');
    if (live !== undefined) return { kind: 'found', brief: live, source: 'argument' };
    const archived = matches[0];
    if (archived !== undefined) return { kind: 'archived', brief: archived, source: 'argument' };
    return { kind: 'unknown', id, source: 'argument' };
  };
  if (ids.length === 0) return { kind: 'none', reason: '' };
  const listed = new Set(briefs.map((brief) => idKey(brief.id)));
  const naming = new Map<string, string>();
  for (const id of ids) {
    const key = idKey(id);
    if (listed.has(key) && !naming.has(key)) naming.set(key, id);
  }
  const distinct = [...naming.values()];
  if (distinct.length === 0) return { kind: 'unknown', id: ids[0]!, source: 'branch' };
  if (distinct.length > 1) return { kind: 'ambiguous', ids: distinct, source: 'branch' };
  return pick(distinct[0]!);
}

function orders<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((item, at) => orders([...items.slice(0, at), ...items.slice(at + 1)]).map((rest) => [item, ...rest]));
}

/** What a result decides, by brief: the brief found or archived, the set refused, or the id no brief has. */
function decision(active: ActiveBrief): string {
  switch (active.kind) {
    case 'found':
    case 'archived':
      return `${active.kind} ${active.brief.id}`;
    case 'ambiguous':
      return `ambiguous ${[...new Set(active.ids.map(idKey))].sort().join(' ')}`;
    case 'unknown':
      return `unknown ${active.id}`;
    case 'none':
      return 'none';
  }
}

/**
 * The corpus the template-order property is read over. Its tails carry a
 * second brief part, which is where 0.29.0's order chose between two
 * briefs: with tails that carry none, `_x` or `+y`, 0.29.0 keeps the
 * property, and the test would pass whatever the rule.
 */
const MIDDLES = ['', ...[...'012-_+/a'], ...[...'012-_+/a'].flatMap((a) => [...'012-_+/a'].map((b) => a + b))];
const DEFAULT_NAMES = ['brief/', 'brief-', 'x/brief/', 'x/brief-'].flatMap((prefix) => MIDDLES.flatMap((middle) => ['', '/brief-5', '/brief/2', '/brief-12'].map((tail) => prefix + middle + tail)));
const FALLBACK_NAMES = MIDDLES.flatMap((middle) => ['', '-5', '-2-a', '-12'].map((tail) => `fix-${middle}${tail}`));
const SETS: readonly (readonly BriefRow[])[] = [
  [row({ id: '1' }), row({ id: '5' })],
  [row({ id: '0' }), row({ id: '1' }), row({ id: '2' }), row({ id: '12' })],
  [row({ id: '012' }), row({ id: '12-a' })],
  [row({ id: '1', phase: 'archived' }), row({ id: '2' })],
  [],
];
const CASES: readonly { readonly name: string; readonly orders: readonly (readonly string[])[] }[] = [
  ...DEFAULT_NAMES.map((name) => ({ name, orders: orders(DEFAULT_CONFIG.branches) })),
  ...FALLBACK_NAMES.map((name) => ({ name, orders: orders(['fix-{id}', '*-{id}']) })),
];

/** The cases, by brief set and name, where two orders of the templates decide differently. */
function orderMatters(read: (briefs: readonly BriefRow[], templates: readonly string[], name: string) => ActiveBrief): string[] {
  const broken: string[] = [];
  for (const briefs of SETS) {
    for (const { name, orders: lists } of CASES) {
      const decided = lists.map((templates) => read(briefs, templates, name));
      const briefsTaken = new Set(decided.flatMap((active) => (active.kind === 'found' || active.kind === 'archived' ? [idKey(active.brief.id)] : [])));
      const refused = new Set(decided.map((active) => (active.kind === 'ambiguous' ? decision(active) : '')));
      if (briefsTaken.size > 1 || refused.size > 1) broken.push(`${briefs.map((brief) => brief.id).join(',')} ${name}`);
    }
  }
  return broken;
}

describe('a branch more than one template reads', () => {
  const now = (briefs: readonly BriefRow[], templates: readonly string[], name: string): ActiveBrief => findActive(briefs, { branch: { templates, name } });

  it('is decided the same whatever the order of the templates, as 0.29.0 was not', () => {
    // The corpus: 5,840 branches of the default templates in their 24
    // orders, and 1,460 of a configured fallback list in its 2.
    expect(DEFAULT_NAMES.length * SETS.length).toBe(5840);
    expect(orderMatters(now)).toEqual([]);
    // The oracle breaks it, so the corpus cannot shrink to one that holds
    // no case: `brief-1_y/brief-5` among them.
    const broken = orderMatters(released);
    expect(broken.length).toBeGreaterThanOrEqual(36);
    expect(broken).toContain('1,5 brief-1_/brief-5');
  });

  it('holds every write 0.29.0 held, and changes a decision only to a refusal', () => {
    const changes = new Map<string, number>();
    for (const briefs of SETS) {
      for (const { name, orders: lists } of CASES) {
        for (const templates of lists) {
          const before = released(briefs, templates, name);
          const after = now(briefs, templates, name);
          const [was, is] = [decision(before), decision(after)];
          if (was === is) continue;
          const change = `${before.kind} -> ${after.kind}`;
          changes.set(change, (changes.get(change) ?? 0) + 1);
          // A larger refusal is a refusal of every brief it refused before.
          if (before.kind === 'ambiguous' && after.kind === 'ambiguous') {
            expect(after.ids.map(idKey), `${templates.join(' ')} ${name}`).toEqual(expect.arrayContaining(before.ids.map(idKey)));
          }
        }
      }
    }
    // Every change is to a refusal; none is to found, so no write held
    // before goes ahead, and none is to or from none. The corpus holds the
    // fix in both phases; the other two are rows of their own below.
    const refusals = ['ambiguous -> ambiguous', 'archived -> ambiguous', 'found -> ambiguous', 'unknown -> ambiguous'];
    expect(refusals).toEqual(expect.arrayContaining([...changes.keys()]));
    expect([...changes.keys()]).toEqual(expect.arrayContaining(['archived -> ambiguous', 'found -> ambiguous']));
  });

  it('is refused where two templates read two briefs, and is the brief or none where only the first reads one', () => {
    const one = row({ id: '1' });
    const five = row({ id: '5' });
    for (const name of ['brief-1_y/brief-5', 'brief-1+y/brief-5']) {
      expect(now([one, five], DEFAULT_CONFIG.branches, name), name).toEqual({ kind: 'ambiguous', ids: ['1', '5'], source: 'branch' });
      expect(now([one], DEFAULT_CONFIG.branches, name), name).toEqual({ kind: 'found', brief: one, source: 'branch', spelled: '1' });
      // The first template's id names no brief: unknown, as it was, and the
      // brief a later template reads is said beside it.
      expect(now([five], DEFAULT_CONFIG.branches, name), name).toEqual({ kind: 'unknown', id: '1', source: 'branch', later: { id: '5', archived: false } });
    }
    // An archived brief first and a live one later: refused, where 0.29.0
    // held every write of a closed round and let it merge.
    const closed = row({ id: '1', phase: 'archived' });
    const two = row({ id: '2' });
    expect(released([closed, two], DEFAULT_CONFIG.branches, 'brief-1/brief-2')).toMatchObject({ kind: 'archived' });
    expect(now([closed, two], DEFAULT_CONFIG.branches, 'brief-1/brief-2')).toEqual({ kind: 'ambiguous', ids: ['1', '2'], source: 'branch' });
    expect(now([two], DEFAULT_CONFIG.branches, 'brief-0+/brief-2')).toEqual({ kind: 'unknown', id: '0', source: 'branch', later: { id: '2', archived: false } });
    expect(now([row({ id: '2', phase: 'archived' })], DEFAULT_CONFIG.branches, 'brief-0+/brief-2')).toEqual({ kind: 'unknown', id: '0', source: 'branch', later: { id: '2', archived: true } });
  });

  it('grows a refusal by the briefs later templates read, and refuses two briefs only later templates read', () => {
    const [a, b, c] = [row({ id: '1' }), row({ id: '1-x' }), row({ id: '5' })];
    // The first template reads 1 and 1-x; a later one reads 5.
    expect(now([a, b, c], DEFAULT_CONFIG.branches, 'brief-1-x/brief-5')).toEqual({ kind: 'ambiguous', ids: ['1', '1-x', '5'], source: 'branch' });
    expect(released([a, b, c], DEFAULT_CONFIG.branches, 'brief-1-x/brief-5')).toEqual({ kind: 'ambiguous', ids: ['1', '1-x'], source: 'branch' });
    // The first names none, and the later ones name two.
    const [d, e] = [row({ id: '5' }), row({ id: '7' })];
    expect(now([d, e], ['fix-{id}', '*/brief-{id}', 'x/brief-{id}'], 'x/brief-5')).toEqual({ kind: 'found', brief: d, source: 'branch', spelled: '5' });
    expect(now([d, e], ['fix-{id}', 'nope-{id}', '*-{id}'], 'a-5-7')).toEqual({ kind: 'ambiguous', ids: ['5', '7'], source: 'branch' });
  });

  it('is one brief where two templates read it as its number with more or fewer zeros, spelled as the first reads it', () => {
    const brief = row({ id: '012' });
    expect(now([brief], DEFAULT_CONFIG.branches, 'brief-12/brief-012')).toEqual({ kind: 'found', brief, source: 'branch', spelled: '12' });
    expect(now([brief], DEFAULT_CONFIG.branches, 'brief/012-x')).toEqual({ kind: 'found', brief, source: 'branch', spelled: '012' });
  });

  it('is refused under a configured fallback list where its templates read two briefs', () => {
    const [number, slug] = [row({ id: '012' }), row({ id: 'rotate-tokens' })];
    const fallback = ['fix-{id}', '*-{id}'];
    expect(released([number, slug], fallback, 'fix-012-rotate-tokens')).toMatchObject({ kind: 'found', brief: number });
    expect(now([number, slug], fallback, 'fix-012-rotate-tokens')).toEqual({ kind: 'ambiguous', ids: ['012', 'rotate-tokens'], source: 'branch' });
    expect(now([slug], fallback, 'fix-012-rotate-tokens')).toEqual({ kind: 'unknown', id: '012', source: 'branch', later: { id: 'rotate-tokens', archived: false } });
  });

  it('never offers a number two briefs share as the later brief: it refuses it', () => {
    const pair = [row({ id: '012', file: 'briefs/archive/012_x.md', phase: 'archived' }), row({ id: '12', file: 'briefs/12_y.md' })];
    // The first template read 0, which names none, and is said with it.
    expect(now(pair, DEFAULT_CONFIG.branches, 'brief-0+/brief-012')).toEqual({
      kind: 'ambiguous',
      ids: ['012', '12'],
      source: 'branch',
      shared: { spelled: '012', files: ['briefs/archive/012_x.md', 'briefs/12_y.md'], first: '0' },
    });
  });

  it('is read from the templates and the name, and from no other shape', () => {
    const message =
      "findActive's branch is { templates, name } since spec-harness 0.30.0: the templates as branches configures them, and the branch's name or null";
    for (const branch of [['12'], '12', { name: 'x' }, { templates: 'brief/{id}', name: 'x' }, { templates: ['brief/{id}'] }, { templates: [1], name: 'x' }, { templates: ['brief/{id}', 1], name: 'x' }, 5, { templates: [], name: 1 }]) {
      expect(() => findActive([row()], { branch: branch as never }), JSON.stringify(branch)).toThrow(new TypeError(message));
    }
    for (const branch of [null, undefined]) {
      expect(findActive([row()], { branch })).toMatchObject({ kind: 'none' });
    }
    expect(findActive([row()], { branch: { templates: ['brief/{id}'], name: null } })).toMatchObject({ kind: 'none' });
    // It is read before a name, so a caller passing the old shape learns it
    // where a flag names the brief too.
    expect(() => findActive([row()], { flag: '12', branch: ['12'] as never })).toThrow(TypeError);
  });
});

describe('what a list answer was read from', () => {
  const A = 'a'.repeat(64);
  const B = '0123456789abcdef'.repeat(4);
  const INPUTS = {
    keep: true,
    tool: '0.10.0',
    files: [
      { path: '.spec-brief.json', sha256: A },
      { path: 'spec-brief.json', sha256: null },
    ],
    directories: [{ path: 'briefs', entries: ['001_a.md', 'README.md'] }],
    git: { index: B, ignores: [{ path: '.gitignore', sha256: null }, { path: 'C:/repo/.git/info/exclude', sha256: A }] },
  };
  // Read through the gate, as every list is: the rows are read whatever the inputs answer.
  const of = (inputs: unknown): unknown => readForeign('brief list', { code: 0, stdout: text(document([FULL], { inputs })), stderr: '' }).read().inputs;

  it('reads every input it lists, and git as not asked where it says so', () => {
    expect(of(INPUTS)).toEqual({ tool: '0.10.0', files: INPUTS.files, directories: INPUTS.directories, git: INPUTS.git });
    expect(of({ ...INPUTS, git: null })).toEqual({ tool: '0.10.0', files: INPUTS.files, directories: INPUTS.directories, git: null });
    expect(of({ ...INPUTS, git: { index: null, ignores: [] } })).toMatchObject({ git: { index: null, ignores: [] } });
    // A list of files alone, or of directories alone, names something.
    expect(of({ ...INPUTS, directories: [] })).toMatchObject({ files: INPUTS.files, directories: [] });
    expect(of({ ...INPUTS, files: [] })).toMatchObject({ files: [], directories: INPUTS.directories });
    expect(of({ ...INPUTS, directories: [{ path: 'briefs', entries: [] }], files: [] })).toMatchObject({ directories: [{ path: 'briefs', entries: [] }] });
    // As many files as directories names something too.
    expect(of({ ...INPUTS, files: [INPUTS.files[0]], directories: INPUTS.directories })).toMatchObject({ files: [INPUTS.files[0]] });
    // A directory looked for and not found is listed with no entries, and must stay so.
    expect(of({ ...INPUTS, directories: [{ path: 'briefs/archive', entries: null }] })).toMatchObject({ directories: [{ path: 'briefs/archive', entries: null }] });
  });

  it('is none where the answer may not be kept: no inputs, keep anything but true, no version', () => {
    expect(of(undefined)).toBeNull();
    for (const inputs of [null, [], 'inputs', { ...INPUTS, keep: false }, { ...INPUTS, keep: 'true' }, { ...INPUTS, keep: 1 }, { ...INPUTS, keep: undefined }, { ...INPUTS, tool: undefined }, { ...INPUTS, tool: 10 }]) {
      expect(of(inputs), JSON.stringify(inputs)).toBeNull();
    }
  });

  it('is none for a list that names nothing, whether or not git was asked', () => {
    expect(of({ ...INPUTS, files: [], directories: [] })).toBeNull();
    expect(of({ ...INPUTS, files: [], directories: [], git: null })).toBeNull();
  });

  it('is none for anything on the list in a form not read here', () => {
    const wrong: unknown[] = [
      { ...INPUTS, files: undefined },
      { ...INPUTS, files: {} },
      { ...INPUTS, files: ['.spec-brief.json'] },
      { ...INPUTS, files: [{ sha256: A }] },
      { ...INPUTS, files: [{ path: '', sha256: A }] },
      { ...INPUTS, files: [{ path: 7, sha256: A }] },
      { ...INPUTS, files: [{ path: 'a' }] },
      { ...INPUTS, files: [{ path: 'a', sha256: A.toUpperCase() }] },
      { ...INPUTS, files: [{ path: 'a', sha256: A.slice(1) }] },
      { ...INPUTS, files: [{ path: 'a', sha256: `${A}0` }] },
      { ...INPUTS, files: [{ path: 'a', sha256: `${A.slice(1)}g` }] },
      { ...INPUTS, files: [{ path: 'a', sha256: `x${A}` }] },
      { ...INPUTS, files: [{ path: 'a', sha256: 0 }] },
      { ...INPUTS, files: [{ path: 'a', sha256: [A] }] },
      { ...INPUTS, directories: undefined },
      { ...INPUTS, directories: [{ entries: [] }] },
      { ...INPUTS, directories: [{ path: '', entries: [] }] },
      { ...INPUTS, directories: [{ path: 'briefs' }] },
      { ...INPUTS, directories: [{ path: 'briefs', entries: 'a.md' }] },
      { ...INPUTS, directories: [{ path: 'briefs', entries: ['a.md', 1] }] },
      { ...INPUTS, directories: [{ path: 'briefs', entries: ['a.md', 'b.md', 'a.md'] }] },
      { ...INPUTS, directories: ['briefs'] },
      { ...INPUTS, git: undefined },
      { ...INPUTS, git: [] },
      { ...INPUTS, git: 'git' },
      { ...INPUTS, git: { ignores: [] } },
      { ...INPUTS, git: { index: 'index', ignores: [] } },
      { ...INPUTS, git: { index: B } },
      { ...INPUTS, git: { index: B, ignores: [{ path: '.gitignore', sha256: 'x' }] } },
    ];
    for (const inputs of wrong) expect(of(inputs), JSON.stringify(inputs)).toBeNull();
  });
});
