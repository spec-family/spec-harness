import { describe, expect, it, vi } from 'vitest';

import { briefIdFromBranch, briefIdsFromBranch, ciBranch, idFromBranch, idKey, sameId, templateError } from '../../src/branch.js';
import { findActive } from '../../src/briefs.js';
import { DEFAULT_CONFIG } from '../../src/config.js';
import { parseRecordName } from '../../src/vendor/spec-core/records/index.js';
import { RECORD_VECTOR } from '../../src/vendor/spec-core/records/vector.js';
import { row } from './helpers.js';

describe('templates', () => {
  it('accepts a template with {id} once, at its end', () => {
    expect(templateError('brief/{id}')).toBeNull();
    expect(templateError('*/brief-{id}')).toBeNull();
  });

  it('refuses a template without {id}, with it twice, or with anything after it', () => {
    expect(templateError('brief/')).toBe('"brief/" must contain {id} exactly once');
    expect(templateError('{id}/{id}')).toBe('"{id}/{id}" must contain {id} exactly once');
    expect(templateError('brief/{id}-x')).toBe('"brief/{id}-x" must end with {id}; whatever follows the id is the branch\'s own');
  });

  it('reads nothing through a template it refuses', () => {
    expect(idFromBranch('brief/{id}-x', 'brief/012-x')).toEqual([]);
    expect(idFromBranch('brief/', 'brief/012')).toEqual([]);
  });
});

describe('the ids a branch carries', () => {
  it.each([
    ['brief/{id}', 'brief/012', ['012']],
    ['brief/{id}', 'brief/012-rotate-tokens', ['012', '012-rotate', '012-rotate-tokens']],
    ['brief/{id}', 'brief/012_rotate', ['012']],
    ['brief/{id}', 'brief/012.rotate', ['012']],
    ['brief/{id}', 'brief/012/rotate', ['012']],
    ['brief/{id}', 'brief/012x', ['012x']],
    ['brief/{id}', 'brief/AB12-x', ['AB12', 'AB12-x']],
    ['brief/{id}', 'brief/rotate-tokens', ['rotate', 'rotate-tokens']],
    ['brief/{id}', 'brief/rotate-tokens_fix-2', ['rotate', 'rotate-tokens']],
    ['brief/{id}', 'brief/BR-7.x', ['BR', 'BR-7']],
    // A character that is no separator ends a run as `_` does, a word or
    // more: its longest id is never passed over for a shorter one (D10),
    // and a word before it is an id, where it was none.
    ['brief/{id}', 'brief/012-rotate-tokens+x', ['012', '012-rotate', '012-rotate-tokens']],
    ['brief/{id}', 'brief/012+x', ['012']],
    ['brief/{id}', 'brief/rotate(wip)', ['rotate']],
    ['brief/{id}', 'brief/rotate-tokens(wip)', ['rotate', 'rotate-tokens']],
    ['brief/{id}', 'brief/BR-7#2', ['BR', 'BR-7']],
    // Two hyphens together, or one at the end, cut as every hyphen does.
    ['brief/{id}', 'brief/012--x', ['012', '012-', '012--x']],
    ['brief/{id}', 'brief/012-', ['012', '012-']],
    ['brief-{id}', 'brief-7', ['7']],
    ['*/brief/{id}', 'nh/brief/012-x', ['012', '012-x']],
    ['*/brief-{id}', 'feature/brief-9_y', ['9']],
  ])('%s reads %s as %j', (template, name, ids) => {
    expect(idFromBranch(template, name)).toEqual(ids);
  });

  it.each([
    ['brief/{id}', 'brief/'],
    ['brief/{id}', 'brief/+x'],
    // An id opens with a letter or a digit, so a hyphen there opens none, however many words follow.
    ['brief/{id}', 'brief/-x'],
    ['brief/{id}', 'brief/-x-y'],
    // Templates are anchored at the start of the name.
    ['brief/{id}', 'feature/brief/012'],
    ['brief/{id}', 'xbrief/012'],
    // A star never crosses a slash.
    ['*/brief-{id}', 'a/b/brief-7'],
    ['*/brief-{id}', 'brief-7'],
    ['brief-{id}', 'main'],
  ])('%s reads no id from %s', (template, name) => {
    expect(idFromBranch(template, name)).toEqual([]);
  });

  it('lets a star match nothing', () => {
    expect(idFromBranch('x*y/{id}', 'xy/5')).toEqual(['5']);
    // A star continues what came before it; it cannot start where that failed.
    expect(idFromBranch('x*/{id}', 'ab/5')).toEqual([]);
    expect(idFromBranch('*/brief-{id}', '/brief-7')).toEqual(['7']);
  });

  it('reads every place a star can end at, in their order, skipping one that ends no id', () => {
    // `*-{id}` ends after each hyphen. Taking the first place that gave an
    // id would choose between two briefs without saying so; every place
    // gives its ids, so that two of them that name briefs are refused
    // (docs/records/2026-12-13-a-branch-names-the-longest-brief.md).
    expect(idFromBranch('*-{id}', 'x-12-y')).toEqual(['12', '12-y', 'y']);
    expect(idFromBranch('*-{id}', 'fix-012-rotate-tokens')).toEqual(['012', '012-rotate', '012-rotate-tokens', 'rotate', 'rotate-tokens', 'tokens']);
    expect(idFromBranch('*-{id}', 'a-b+c-d')).toEqual(['b', 'd']);
    expect(idFromBranch('*-{id}', 'a-b-c+d')).toEqual(['b', 'b-c', 'c']);
    expect(idFromBranch('*-{id}', 'a-+b-c')).toEqual(['c']);
    // Each id once, at the first place that gives it.
    expect(idFromBranch('*-{id}', 'a-a-a')).toEqual(['a', 'a-a']);
    expect(idFromBranch('brief*{id}', 'brief012')).toEqual(['012', '12', '2']);
  });

  it('stops a star at the first slash but lets it end there', () => {
    expect(idFromBranch('*/{id}', 'team/42')).toEqual(['42']);
    expect(idFromBranch('*{id}', 'team/42')).toEqual(['team', 'eam', 'am', 'm']);
  });

  it('never goes exponential: many stars against a long name finish at once', () => {
    // A backtracking matcher tries every split of the name among the stars;
    // the table here costs stars times characters.
    const template = `${'*a'.repeat(25)}/{id}`;
    const long = 'a'.repeat(3000);
    const started = performance.now();
    expect(idFromBranch(template, long)).toEqual([]);
    expect(idFromBranch(template, `${long}/42`)).toEqual(['42']);
    expect(idFromBranch(template, `${long}b/42`)).toEqual([]);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it('reads a long name through a star before {id} at every place, at a cost of ids, not of an exponent', () => {
    // A name's part between slashes is a file name in a repository that
    // keeps a branch as one, at most 255 characters on most file systems.
    const words = 'a-'.repeat(127).concat('a');
    const started = performance.now();
    const ids = idFromBranch('*-{id}', words);
    expect(ids).toHaveLength(127);
    expect(ids.at(-1)).toBe(words.slice(2));
    expect(idFromBranch('*{id}', words)).toHaveLength(128);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it('reads a long name through a star before {id} of distinct words, against many briefs, well inside the minute a hook is given', () => {
    // HEAD can name an unborn branch of any length, and CI names a branch
    // by a variable. `fix-` and 800 words, 3,167 characters, give 320,400
    // ids at 800 places, which compared with each of 2,000 briefs took 48
    // seconds of the 60 Claude Code gives a hook, past which a write goes
    // ahead; each is looked up once now (briefs.ts, findActive).
    const words = Array.from({ length: 800 }, (_, at) => `a${at.toString(36)}`);
    const name = `fix-${words.join('-')}`;
    expect(name).toHaveLength(3167);
    const briefs = [...Array.from({ length: 1998 }, (_, at) => row({ id: String(at + 1).padStart(4, '0') })), row({ id: 'a0-a1' }), row({ id: words.at(-1)! })];
    const started = performance.now();
    const ids = briefIdFromBranch(['*-{id}'], name);
    expect(ids).toHaveLength(320_400);
    expect(findActive(briefs, { branch: { templates: ['*-{id}'], name } })).toEqual({ kind: 'ambiguous', ids: ['a0-a1', words.at(-1)], source: 'branch' });
    expect(findActive(briefs.slice(0, 1998), { branch: { templates: ['*-{id}'], name } })).toEqual({ kind: 'unknown', id: 'a0', source: 'branch' });
    // Every template that reads an id is read now, so one before the star
    // adds its ids to the star's, and the first is still the name.
    expect(findActive(briefs, { branch: { templates: ['fix-{id}', '*-{id}'], name } })).toEqual({ kind: 'ambiguous', ids: ['a0-a1', words.at(-1)], source: 'branch' });
    expect(findActive(briefs.slice(0, 1998), { branch: { templates: ['fix-{id}', '*-{id}'], name } })).toEqual({ kind: 'unknown', id: 'a0', source: 'branch' });
    expect(performance.now() - started).toBeLessThan(10_000);
  });

  it('refuses a branch whose topic a character that is no separator joins on, as it refuses one a hyphen joins, and reads the word before such a character as an id', () => {
    const one = row({ id: '001' });
    const tokens = row({ id: '001-rotate-tokens' });
    const pair = [one, tokens];
    for (const branch of ['brief/001-rotate-tokens+fix', 'brief/001-rotate-tokens(wip)', 'brief/001-rotate-tokens-fix']) {
      expect(findActive(pair, { branch: { templates: DEFAULT_CONFIG.branches, name: branch } }), branch).toEqual({ kind: 'ambiguous', ids: ['001', '001-rotate-tokens'], source: 'branch' });
      expect(findActive([tokens], { branch: { templates: DEFAULT_CONFIG.branches, name: branch } }), branch).toEqual({ kind: 'found', brief: tokens, source: 'branch', spelled: '001-rotate-tokens' });
    }
    // Named no brief, and every write went ahead unchecked.
    expect(findActive(pair, { branch: { templates: DEFAULT_CONFIG.branches, name: 'brief/001+fix' } })).toEqual({ kind: 'found', brief: one, source: 'branch', spelled: '001' });
    expect(findActive([tokens], { branch: { templates: DEFAULT_CONFIG.branches, name: 'brief/012+x' } })).toEqual({ kind: 'unknown', id: '012', source: 'branch' });
    // Under a star, the word before `+` is one place's id, so a later
    // place's is not taken alone where both name briefs.
    const rotate = row({ id: 'rotate-tokens' });
    expect(findActive([one, rotate], { branch: { templates: ['*-{id}'], name: 'fix-001+x-rotate-tokens' } })).toEqual({ kind: 'ambiguous', ids: ['001', 'rotate-tokens'], source: 'branch' });
    // The first template that reads an id is read, as `brief-1_y/brief-5`
    // is read by `brief-{id}`, which 0.27.0 passed over for `*/brief-{id}`.
    expect(briefIdFromBranch(DEFAULT_CONFIG.branches, 'brief-1+y/brief-5')).toEqual(['1']);
    expect(briefIdFromBranch(DEFAULT_CONFIG.branches, 'brief-1_y/brief-5')).toEqual(['1']);
  });

  it('asks the templates in order and answers the ids of the first that reads any', () => {
    const templates = ['brief/{id}', '*/brief/{id}'];
    expect(briefIdFromBranch(templates, 'brief/3-x')).toEqual(['3', '3-x']);
    expect(briefIdFromBranch(templates, 'nh/brief/4-x')).toEqual(['4', '4-x']);
    expect(briefIdFromBranch(['*-{id}', 'brief-{id}'], 'brief-5')).toEqual(['5']);
    expect(briefIdFromBranch(['brief-{id}', '*-{id}'], 'x-brief-5')).toEqual(['brief', 'brief-5', '5']);
    expect(briefIdFromBranch(templates, 'main')).toEqual([]);
    expect(briefIdFromBranch([], 'brief/3')).toEqual([]);
    // A detached head with no CI branch: no name, so no brief, whatever the templates.
    expect(briefIdFromBranch(['{id}'], null)).toEqual([]);
  });

  it('gives every template\'s ids, in order, and none for a template that reads none', () => {
    expect(briefIdsFromBranch(DEFAULT_CONFIG.branches, 'brief-1_y/brief-5')).toEqual([['1'], ['5']]);
    expect(briefIdsFromBranch(['brief/{id}', 'x-{id}', '*/brief/{id}'], 'nh/brief/4-x')).toEqual([['4', '4-x']]);
    expect(briefIdsFromBranch(['*-{id}', 'brief-{id}'], 'brief-5')).toEqual([['5'], ['5']]);
    expect(briefIdsFromBranch(DEFAULT_CONFIG.branches, 'main')).toEqual([]);
    expect(briefIdsFromBranch([], 'brief/3')).toEqual([]);
    expect(briefIdsFromBranch(['{id}'], null)).toEqual([]);
    // The one list the branch named before is the first of them.
    for (const name of ['brief-1_y/brief-5', 'brief/3-x', 'x-brief-5', 'main']) {
      expect(briefIdFromBranch(DEFAULT_CONFIG.branches, name), name).toEqual(briefIdsFromBranch(DEFAULT_CONFIG.branches, name)[0] ?? []);
    }
  });

  it('reads no id from a name that is empty, under any template, and does not stop on it', () => {
    for (const template of ['{id}', 'brief/{id}', '*/brief-{id}', '*{id}']) expect(idFromBranch(template, ''), template).toEqual([]);
    expect(briefIdFromBranch(['brief/{id}', '{id}'], '')).toEqual([]);
  });
});

/**
 * The reading this module had until 2026-11-08, as it was, but for its
 * comments: a table of booleans one place past the end of the name, and
 * bounds no test could tell from their mutants, of which a sweep read some
 * as timeouts and some as survivors. It read one id, as every release did
 * up to 0.27.0, and the first id read now is held to it here.
 */
function previousIdFromBranch(template: string, name: string): string | null {
  const start = previousPrefixEnds(template, name).find((at) => previousIdAt(name, at) !== null);
  return start === undefined ? null : previousIdAt(name, start);
}

/** The places a template's prefix ends at, as the table one place past the end read them; none for a template refused. */
function previousPrefixEnds(template: string, name: string): number[] {
  if (templateError(template) !== null) return [];
  const prefix = template.slice(0, -'{id}'.length);
  let reach: boolean[] = new Array<boolean>(name.length + 1).fill(false);
  reach[0] = true;
  for (const token of prefix) {
    const next = new Array<boolean>(name.length + 1).fill(false);
    if (token === '*') {
      let open = false;
      for (let j = 0; j <= name.length; j += 1) {
        if (reach[j]) open = true;
        if (open) next[j] = true;
        if (name.charAt(j) === '/') open = false;
      }
    } else {
      for (let j = 0; j < name.length; j += 1) if (reach[j] && name.charAt(j) === token) next[j + 1] = true;
    }
    reach = next;
  }
  const ends: number[] = [];
  reach.forEach((ok, j) => {
    if (ok) ends.push(j);
  });
  return ends;
}

/** The one id 0.27.0 read where a prefix ended: letters and digits, followed by a separator or the end. */
function previousIdAt(name: string, start: number): string | null {
  let end = start;
  while (end < name.length && /^[A-Za-z0-9]$/.test(name.charAt(end))) end += 1;
  if (end === start) return null;
  if (end < name.length && !['-', '_', '/', '.'].includes(name.charAt(end))) return null;
  return name.slice(start, end);
}

/**
 * The ids as the design writes them, character by character: at each place
 * the prefix ends, each run of letters, digits and hyphens that opens with a
 * letter or a digit and is followed by any character that is neither a
 * letter nor a digit, or by the end of the name; each id once, in the order
 * of the places and shortest first.
 */
function everyId(template: string, name: string): string[] {
  const ids: string[] = [];
  for (const start of previousPrefixEnds(template, name)) {
    if (!/^[A-Za-z0-9]$/.test(name.charAt(start))) continue;
    for (let end = start + 1; end <= name.length; end += 1) {
      const character = name.charAt(end);
      if (!/^[A-Za-z0-9]$/.test(character) && !ids.includes(name.slice(start, end))) ids.push(name.slice(start, end));
      if (!/^[A-Za-z0-9-]$/.test(character)) break;
    }
  }
  return ids;
}

/** Every string of `alphabet` up to `longest` characters, the empty one first. */
function strings(alphabet: readonly string[], longest: number): string[] {
  const all = [''];
  let last = [''];
  for (let length = 1; length <= longest; length += 1) {
    last = last.flatMap((head) => alphabet.map((character) => head + character));
    all.push(...last);
  }
  return all;
}

describe('the reading as it was', () => {
  it('reads every id of every short name under every short template as the design writes them, among them the one id the table one place past the end read', () => {
    // A star, a slash, a separator and a letter in templates; in names, that
    // letter, a digit, which no template has, a slash, a separator and a
    // character that is no separator.
    const templates = strings(['*', '/', '-', 'a'], 3).map((prefix) => `${prefix}{id}`);
    const names = strings(['a', '1', '/', '-', '+'], 4);
    const differing: string[] = [];
    let several = 0;
    let elsewhere = 0;
    for (const template of templates) {
      for (const name of names) {
        const ids = idFromBranch(template, name);
        // The one id 0.27.0 read is among them, so a branch that named a
        // brief through a template names it still, unless another id it
        // carries names another, which is refused (briefs.ts, findActive).
        // It is the first where no character that is no separator ends a
        // word, the one place 0.28.0 reads an id that 0.27.0 did not.
        const previous = previousIdFromBranch(template, name);
        if (previous !== null && !ids.includes(previous)) differing.push(`${template} ${name} kept`);
        if (!name.includes('+') && (ids[0] ?? null) !== previous) differing.push(`${template} ${name} first`);
        if (JSON.stringify(ids) !== JSON.stringify(everyId(template, name))) differing.push(`${template} ${name} every`);
        if (ids.length > 1) several += 1;
        // An id that does not extend the first is another place's.
        if (ids.some((id) => !id.startsWith(ids[0]!))) elsewhere += 1;
      }
    }
    expect(differing).toEqual([]);
    // What the readings are held to is not nothing: more than one id is
    // read from some names, and from more than one place from others.
    expect(several).toBeGreaterThan(1000);
    expect(elsewhere).toBeGreaterThan(500);
  });
});

/* -------------------------------------------------------------------------- */
/* spec-core's conformance vector                                             */
/* -------------------------------------------------------------------------- */

type Disagreement = { readonly table: string; readonly key: string; readonly aspect: string };

/**
 * Each disagreement once, in one order, so that neither the order the
 * harness meets them in nor the order the vector lists them in is a
 * contract.
 */
const sorted = (found: readonly Disagreement[]): Disagreement[] =>
  [...new Map(found.map((d) => [JSON.stringify(d), d])).entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, d]) => d);

describe("spec-core's conformance vector", () => {
  it('reads the ids of each branch it lists as spec-core does, apart from the exceptions it lists for spec-harness', () => {
    // The vector's branches are read under `brief/{id}`, and the harness
    // reads them under its default templates, of which that is the first.
    // Neither comparison has an aspect in the vector, so a disagreement on
    // either is the harness's own, and excused by no exception it lists.
    expect(DEFAULT_CONFIG.branches[0]).toBe('brief/{id}');
    const disagree: Disagreement[] = [];
    for (const { branch, candidates } of RECORD_VECTOR.branch) {
      if (JSON.stringify(idFromBranch('brief/{id}', branch)) !== JSON.stringify(candidates)) disagree.push({ table: 'branch', key: branch, aspect: 'candidates' });
      if (JSON.stringify(briefIdFromBranch(DEFAULT_CONFIG.branches, branch)) !== JSON.stringify(candidates)) disagree.push({ table: 'branch', key: branch, aspect: 'default-templates' });
    }
    const listed = RECORD_VECTOR.exception.filter((e) => e.tool === 'spec-harness').map(({ table, key, aspect }) => ({ table, key, aspect }));
    expect(sorted(disagree)).toEqual(sorted(listed));
    // The table is read, not passed over: it holds a slug's branch and one that names nothing.
    expect(RECORD_VECTOR.branch.map((each) => each.branch)).toEqual(expect.arrayContaining(['brief/rotate-tokens', 'main']));
  });

  it("finds the brief each of the vector's branches names by its longest id, and refuses two", () => {
    for (const { branch, candidates } of RECORD_VECTOR.branch.filter((each) => each.candidates.length > 0)) {
      const longest = candidates.at(-1)!;
      const only = row({ id: longest });
      expect(findActive([only], { branch: { templates: ['brief/{id}'], name: branch } }), branch).toEqual({ kind: 'found', brief: only, source: 'branch', spelled: longest });
      if (candidates.length > 1) {
        const shorter = row({ id: candidates[0]! });
        expect(findActive([shorter, only], { branch: { templates: ['brief/{id}'], name: branch } }), branch).toEqual({ kind: 'ambiguous', ids: [candidates[0], longest], source: 'branch' });
      }
    }
  });
});

/* -------------------------------------------------------------------------- */
/* Where a branch names a record, and where it does not                       */
/* -------------------------------------------------------------------------- */

/** A seeded generator, so that a failure names the seed that made it. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A record's name, a slug or a dated one, as spec-core's grammar has it. */
function recordName(next: () => number): string {
  const letters = 'abcdefghijklmnopqrstuvwxyz';
  const tail = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const word = (first: string): string =>
    first.charAt(Math.floor(next() * first.length)) +
    Array.from({ length: Math.floor(next() * 5) }, () => tail.charAt(Math.floor(next() * tail.length))).join('');
  const words = Array.from({ length: 2 + Math.floor(next() * 3) }, (_, at) => word(at === 0 ? letters : tail));
  return next() < 0.25 ? `2026-12-13-${word(letters)}` : words.join('-');
}

describe('a record name in a branch', () => {
  it('is an id where a template puts the id, followed by a topic, a separator or the end, and the longest there but for the topic', () => {
    for (let seed = 1; seed <= 200; seed += 1) {
      const name = recordName(random(seed));
      expect(parseRecordName(name), `${seed} ${name}`).not.toBeNull();
      // A character that is no separator after it ends it as one does.
      for (const branch of [`brief/${name}`, `brief/${name}_x`, `brief/${name}/part-2`, `brief/${name}.x`, `brief/${name}+x`, `nh/brief/${name}`, `brief-${name}`, `nh/brief-${name}`]) {
        const ids = briefIdFromBranch(DEFAULT_CONFIG.branches, branch);
        expect(ids.at(-1), `${seed} ${branch}`).toBe(name);
      }
      // A topic after it gives longer ids, and the name stays one of them.
      expect(briefIdFromBranch(DEFAULT_CONFIG.branches, `brief/${name}-fix-2`), `${seed} ${name}`).toContain(name);
    }
  });

  it('is no id anywhere else in the name', () => {
    for (let seed = 1; seed <= 200; seed += 1) {
      const name = recordName(random(seed));
      const elsewhere = [
        name,
        `feature/${name}`,
        `brief/x_${name}`,
        `brief/x.${name}`,
        `brief/x/${name}`,
        `brief/x-${name}`,
        `brief/0${name}`,
        `xbrief/${name}`,
        `brief//${name}`,
        `a/b/brief-${name}`,
      ];
      for (const branch of elsewhere) expect(briefIdFromBranch(DEFAULT_CONFIG.branches, branch), `${seed} ${branch}`).not.toContain(name);
    }
  });
});

describe('id equality', () => {
  it('matches ids as written, or as numbers when both are all digits', () => {
    expect(sameId('012', '012')).toBe(true);
    expect(sameId('12', '012')).toBe(true);
    expect(sameId('0', '000')).toBe(true);
    expect(sameId('abc', 'abc')).toBe(true);
    // Beyond the safe integers, as numbers still.
    expect(sameId('90071992547409930', '090071992547409930')).toBe(true);
  });

  it('does not match ids that differ, or that are only numeric on one side', () => {
    expect(sameId('12', '13')).toBe(false);
    expect(sameId('12', '12a')).toBe(false);
    expect(sameId('012a', '12a')).toBe(false);
    // Digits must be the whole id on both sides, or BigInt would be asked to read "12a".
    expect(sameId('12a', '12')).toBe(false);
    expect(sameId('a12', '12')).toBe(false);
    expect(sameId('12', 'a12')).toBe(false);
    expect(sameId('abc', 'ABC')).toBe(false);
    expect(sameId('', '0')).toBe(false);
    expect(sameId('90071992547409930', '90071992547409931')).toBe(false);
  });

  it('keys an all-digit id by its digits without leading zeros', () => {
    expect(idKey('012')).toBe('12');
    expect(idKey('0012')).toBe('12');
    expect(idKey('000')).toBe('0');
    expect(idKey('0')).toBe('0');
    expect(idKey('100')).toBe('100');
    expect(idKey('1002')).toBe('1002');
    expect(idKey('012a')).toBe('012a');
    expect(idKey('a012')).toBe('a012');
    expect(idKey('0a12')).toBe('0a12');
    expect(idKey('')).toBe('');
  });

  it('keys an id of a million digits without reading it as a number', () => {
    // Parsing is what made a long id slow, and how slow depends on the
    // engine, so the test refuses the parse rather than timing it.
    vi.stubGlobal('BigInt', () => {
      throw new Error('read as a number');
    });
    try {
      expect(idKey('1' + '0'.repeat(1_000_000))).toBe('1' + '0'.repeat(1_000_000));
      expect(idKey('9'.repeat(1_000_000))).toBe('9'.repeat(1_000_000));
      expect(idKey('0'.repeat(1_000_000))).toBe('0');
      expect(idKey('0'.repeat(1_000_000) + '7')).toBe('7');
      expect(sameId('0'.repeat(1_000_000) + '12', '12')).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('the branch a CI run builds, on a detached head', () => {
  it('is a GitHub pull request\'s head branch, then the branch a GitHub push built, then a GitLab merge request\'s, then a GitLab pipeline\'s', () => {
    const all = {
      GITHUB_HEAD_REF: 'brief/1-pr',
      GITHUB_REF_TYPE: 'branch',
      GITHUB_REF_NAME: 'brief/2-push',
      CI_MERGE_REQUEST_SOURCE_BRANCH_NAME: 'brief/3-mr',
      CI_COMMIT_BRANCH: 'brief/4-pipeline',
    };
    expect(ciBranch(all)).toEqual({ branch: 'brief/1-pr', source: 'GITHUB_HEAD_REF' });
    expect(ciBranch({ ...all, GITHUB_HEAD_REF: '' })).toEqual({ branch: 'brief/2-push', source: 'GITHUB_REF_NAME' });
    expect(ciBranch({ ...all, GITHUB_HEAD_REF: undefined, GITHUB_REF_NAME: '  ' })).toEqual({ branch: 'brief/3-mr', source: 'CI_MERGE_REQUEST_SOURCE_BRANCH_NAME' });
    expect(ciBranch({ CI_MERGE_REQUEST_SOURCE_BRANCH_NAME: '', CI_COMMIT_BRANCH: ' brief/4-pipeline ' })).toEqual({ branch: 'brief/4-pipeline', source: 'CI_COMMIT_BRANCH' });
  });

  it('is never a tag GitHub built, or a name outside CI', () => {
    expect(ciBranch({ GITHUB_REF_TYPE: 'tag', GITHUB_REF_NAME: 'v1.0.0' })).toBeNull();
    expect(ciBranch({ GITHUB_REF_NAME: 'brief/2-push' })).toBeNull();
    // GitLab's CI_COMMIT_REF_NAME names a tag as well, so it is not read.
    expect(ciBranch({ CI_COMMIT_REF_NAME: 'v1.0.0', CI_COMMIT_TAG: 'v1.0.0' })).toBeNull();
    expect(ciBranch({})).toBeNull();
  });

  it('is, on Azure Pipelines, a pull request\'s source branch, as a ref or by its name, then the branch a run built, after GitHub\'s and GitLab\'s', () => {
    const azure = { TF_BUILD: 'True', SYSTEM_PULLREQUEST_SOURCEBRANCH: 'refs/heads/brief/5-pr', BUILD_SOURCEBRANCH: 'refs/pull/7/merge' };
    expect(ciBranch(azure)).toEqual({ branch: 'brief/5-pr', source: 'SYSTEM_PULLREQUEST_SOURCEBRANCH' });
    expect(ciBranch({ ...azure, SYSTEM_PULLREQUEST_SOURCEBRANCH: ' brief/5-gh ' })).toEqual({ branch: 'brief/5-gh', source: 'SYSTEM_PULLREQUEST_SOURCEBRANCH' });
    expect(ciBranch({ TF_BUILD: 'True', BUILD_SOURCEBRANCH: 'refs/heads/brief/6-run' })).toEqual({ branch: 'brief/6-run', source: 'BUILD_SOURCEBRANCH' });
    expect(ciBranch({ ...azure, CI_COMMIT_BRANCH: 'brief/4-pipeline' })).toEqual({ branch: 'brief/4-pipeline', source: 'CI_COMMIT_BRANCH' });
  });

  it('is never, on Azure Pipelines, a tag, a pull request\'s merge ref, an empty ref, or a name outside its runners', () => {
    expect(ciBranch({ TF_BUILD: 'True', BUILD_SOURCEBRANCH: 'refs/tags/v1.0.0' })).toBeNull();
    expect(ciBranch({ TF_BUILD: 'True', BUILD_SOURCEBRANCH: 'refs/pull/7/merge' })).toBeNull();
    expect(ciBranch({ TF_BUILD: 'True', BUILD_SOURCEBRANCH: 'brief/6-run' })).toBeNull();
    expect(ciBranch({ TF_BUILD: 'True', SYSTEM_PULLREQUEST_SOURCEBRANCH: 'refs/heads/', BUILD_SOURCEBRANCH: 'refs/heads/' })).toBeNull();
    for (const off of [undefined, '', 'false', 'False', '0', ' 0 ']) {
      expect(ciBranch({ TF_BUILD: off, SYSTEM_PULLREQUEST_SOURCEBRANCH: 'refs/heads/brief/5-pr', BUILD_SOURCEBRANCH: 'refs/heads/brief/6-run' }), String(off)).toBeNull();
    }
  });

  it('is, on Jenkins, a multibranch pull request\'s source branch, then the branch a run built, after Azure\'s', () => {
    const jenkins = { JENKINS_URL: 'https://ci.example.com/', CHANGE_ID: '12', CHANGE_BRANCH: 'brief/7-pr', BRANCH_NAME: 'PR-12' };
    expect(ciBranch(jenkins)).toEqual({ branch: 'brief/7-pr', source: 'CHANGE_BRANCH' });
    expect(ciBranch({ JENKINS_URL: 'https://ci.example.com/', BRANCH_NAME: 'brief/8-run' })).toEqual({ branch: 'brief/8-run', source: 'BRANCH_NAME' });
    expect(ciBranch({ ...jenkins, TF_BUILD: 'True', BUILD_SOURCEBRANCH: 'refs/heads/brief/6-run' })).toEqual({ branch: 'brief/6-run', source: 'BUILD_SOURCEBRANCH' });
  });

  it('is never, on Jenkins, a pull request\'s job name, a tag, or a name outside its runners', () => {
    expect(ciBranch({ JENKINS_URL: 'https://ci.example.com/', CHANGE_ID: '12', BRANCH_NAME: 'PR-12' })).toBeNull();
    expect(ciBranch({ JENKINS_URL: 'https://ci.example.com/', TAG_NAME: 'v1.0.0', BRANCH_NAME: 'v1.0.0' })).toBeNull();
    expect(ciBranch({ BRANCH_NAME: 'brief/8-run', CHANGE_BRANCH: 'brief/7-pr' })).toBeNull();
    expect(ciBranch({ JENKINS_URL: ' ', BRANCH_NAME: 'brief/8-run' })).toBeNull();
  });
});
