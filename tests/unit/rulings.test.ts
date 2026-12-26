import { describe, expect, it, vi } from 'vitest';

import { createReader } from '../../src/reader.js';
import { addRulingRow, idsOf, idsOn, isPattern, LONGEST, mayAllow, namedIn, namesBrief, nextId, pathsOf, readRulings, renderMemo, renderRow, rulingLine, signersAtBoth, type EscalationRequest, type TableView } from '../../src/rulings.js';

function table(headers: string[], ...rows: [number, ...string[]][]): TableView {
  return { headers, rows: rows.map(([line, ...cells]) => ({ cells, line })) };
}

const HEADERS = ['Ruling', 'Paths', 'Decision', 'Note'];

/** Two blob ids of SHA-1, and one of SHA-256. */
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const LONG = 'c'.repeat(64);

/** What is said of a line that has the id of a ruling as a line before it does. */
const again = (id: string, first: number, line: number) => ({ line, message: `ruling ${id} stands on lines ${first} and ${line}, so neither counts; give each a new id of its own` });

it('the longest brief whose rulings are read has a million characters, as the reference says', () => {
  expect(LONGEST).toBe(1_000_000);
});

it.each([
  ['R-001-1', true],
  ['R-AUTH-STORE-12', true],
  ['R-A-1', true],
  ['R--1', false],
  ['R-1', false],
  ['1', false],
  ['', false],
  ['-1', false],
  ['AUTH-001-1', false],
  ['XR-001-1', false],
  ['R-001-', false],
  ['R-001-1A', false],
  ['R-001-A1', false],
])('whether the id %s names a brief: %s', (id, names) => {
  expect(namesBrief(id)).toBe(names);
});

describe('whether a brief can hold a ruling that allows something, beside those that were read', () => {
  it.each([
    ['a row, whatever heading it stands under', '## Decisions\n\n| R-001-1 | `src/db/**` | allow | n |\n', true],
    ['a row that says it in capitals and with marks', 'text\r| R-001-1 | `src/db/**` | **Al`low`** | n |\rtext', true],
    ['a row without a pipe at either end', 'R-001-1 | src/db/** | allow', true],
    ['a row that refuses', '| R-001-1 | `src/db/**` | deny | n |\n', false],
    ['prose that says it, beside a table that does not', 'What the plan allows:\n\n| R-001-1 | `src/db/**` | deny | n |\n', false],
    ['no text', '', false],
  ])('%s', (_, text, expected) => {
    expect(mayAllow(text, new Set())).toBe(expected);
    const rows = text.split(/[\r\n]/).flatMap((line, at): [number, ...string[]][] => (line.includes('|') ? [[at + 1, ...line.replace(/^\| | \|$/g, '').split(' | ')]] : []));
    const { rulings } = readRulings([table(HEADERS, ...rows)]);
    expect(rulings.some((row) => row.decision === 'allow')).toBe(expected);
    const read = new Set(rulings.map((row) => row.line));
    expect(mayAllow(text, read)).toBe(false);
    expect(mayAllow(`${text}\n| 2 | b | allow | n |`, read)).toBe(true);
  });
});

describe('the paths a ruling names', () => {
  it('reads backtick-quoted globs, ignoring the text around them', () => {
    expect(pathsOf('`src/db/schema.ts`, `migrations/*.sql` and nothing else')).toEqual(['src/db/schema.ts', 'migrations/*.sql']);
    expect(pathsOf('` spaced.ts `')).toEqual(['spaced.ts']);
    expect(pathsOf('` ` and `a`')).toEqual(['a']);
  });

  it('reads a comma-separated list when nothing is quoted', () => {
    expect(pathsOf('src/a.ts, src/b.ts ,, ')).toEqual(['src/a.ts', 'src/b.ts']);
    expect(pathsOf('')).toEqual([]);
    expect(pathsOf('  ')).toEqual([]);
  });
});

describe('reading a rulings table', () => {
  it('reads each row: id in capitals, paths, decision and note', () => {
    const { rulings, problems } = readRulings([
      table(HEADERS, [12, 'r-012-1', '`src/db/schema.ts`', 'Allow', ' Add rotated_at only. '], [13, 'R-012-2', 'src/a.ts, src/b.ts', '**deny**', '']),
    ]);
    expect(problems).toEqual([]);
    expect(rulings).toEqual([
      { id: 'R-012-1', paths: ['src/db/schema.ts'], decision: 'allow', note: 'Add rotated_at only.', line: 12, content: null },
      { id: 'R-012-2', paths: ['src/a.ts', 'src/b.ts'], decision: 'deny', note: '', line: 13, content: null },
    ]);
  });

  it('finds the columns by name, in any order and any case, with the names people use', () => {
    const { rulings } = readRulings([
      table(['Notes', '**DECISION**', '`Files`', 'id'], [5, 'why', 'allow', '`a.ts`', 'R-1-1']),
      table(['Reason', 'Path', 'Decision', 'Ruling'], [9, 'because', '`b.ts`', 'deny', 'R-1-2']),
    ]);
    expect(rulings).toEqual([
      { id: 'R-1-1', paths: ['a.ts'], decision: 'allow', note: 'why', line: 5, content: null },
      { id: 'R-1-2', paths: ['b.ts'], decision: 'deny', note: 'because', line: 9, content: null },
    ]);
  });

  it('reads a table with no note column, and a row short of cells', () => {
    const { rulings, problems } = readRulings([table(['Ruling', 'Paths', 'Decision'], [3, 'R-1', '`a`', 'allow'], [4, 'R-2', '`b`'])]);
    expect(rulings).toEqual([{ id: 'R-1', paths: ['a'], decision: 'allow', note: '', line: 3, content: null }]);
    expect(problems).toEqual([{ line: 4, message: 'ruling R-2 decides ""; a decision is allow or deny' }]);
  });

  it('finds the paths or the decision column first in the row, and reads cells as written', () => {
    const { rulings } = readRulings([
      table(['Paths', 'Decision', 'Ruling'], [2, '`a`', ' allow ', ' R-1 ']),
      table([' Decision ', ' Ruling ', ' Paths '], [6, 'deny', 'R-2', '`b`']),
    ]);
    expect(rulings.map((r) => [r.id, r.paths, r.decision, r.line])).toEqual([
      ['R-1', ['a'], 'allow', 2],
      ['R-2', ['b'], 'deny', 6],
    ]);
  });

  it('reports a row too short to hold its id or its paths', () => {
    const { problems } = readRulings([
      table(['Decision', 'Paths', 'Ruling'], [4, 'allow', '`a`']),
      table(['Ruling', 'Decision', 'Paths'], [9, 'R-9', 'allow']),
    ]);
    expect(problems).toEqual([
      { line: 4, message: 'a ruling row has no id' },
      { line: 9, message: 'ruling R-9 names no path' },
    ]);
  });

  it('is not a rulings table without an id, paths and decision column', () => {
    const nothing = { rulings: [], problems: [], ids: new Set(), doubled: new Map() };
    expect(readRulings([table(['Ruling', 'Paths', 'Note'], [1, 'R-1', '`a`', 'x'])])).toEqual(nothing);
    expect(readRulings([table(['Paths', 'Decision'], [1, '`a`', 'allow'])])).toEqual(nothing);
    expect(readRulings([table(['Ruling', 'Decision'], [1, 'R-1', 'allow'])])).toEqual(nothing);
    expect(readRulings([])).toEqual(nothing);
  });

  it('reports a row it cannot read as a problem, never as a ruling', () => {
    const { rulings, problems } = readRulings([
      table(HEADERS, [20, '', '`a`', 'allow', ''], [21, 'R-1', '', 'allow', ''], [22, 'R-2', '`b`', 'maybe', ''], [23, 'R-3', '`c`', 'allowed', '']),
    ]);
    expect(rulings).toEqual([]);
    expect(problems).toEqual([
      { line: 20, message: 'a ruling row has no id' },
      { line: 21, message: 'ruling R-1 names no path' },
      { line: 22, message: 'ruling R-2 decides "maybe"; a decision is allow or deny' },
      { line: 23, message: 'ruling R-3 decides "allowed"; a decision is allow or deny' },
    ]);
  });

  it('reads a Content column: a git object id for each path, in their order, or none (ADR-0006, amended 2026-12-06)', () => {
    const headers = [...HEADERS, 'Content'];
    const { rulings, problems } = readRulings([
      table(headers, [3, 'R-1', '`a.ts`, `b.ts`', 'allow', 'n', '`aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`, `bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb`'], [4, 'R-2', '`c.ts`', 'allow', 'n', 'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc'], [5, 'R-3', '`d.ts`', 'allow', 'n', ' '], [6, 'R-4', '`e.ts`', 'allow', 'n']),
    ]);
    expect(problems).toEqual([]);
    expect(rulings.map((r) => [r.id, r.content])).toEqual([
      ['R-1', [A, B]],
      ['R-2', [LONG]],
      ['R-3', null],
      ['R-4', null],
    ]);
    // Found by name, in any column and any case.
    expect(readRulings([table(['**content**', ...HEADERS], [2, A, 'R-5', '`f.ts`', 'allow', 'n'])]).rulings[0]?.content).toEqual([A]);
  });

  it('reports a Content cell it cannot read, and reads no ruling from its row', () => {
    const headers = [...HEADERS, 'Content'];
    const { rulings, problems } = readRulings([
      table(
        headers,
        [3, 'R-1', '`src/*.ts`', 'allow', 'n', A],
        [4, 'R-2', '`a.ts`, `b.ts`', 'allow', 'n', A],
        [5, 'R-3', '`a.ts`', 'allow', 'n', `${A}, ${B}`],
        [6, 'R-4', '`a.ts`', 'allow', 'n', A.toUpperCase()],
        [7, 'R-5', '`a.ts`', 'allow', 'n', A.slice(1)],
        [8, 'R-6', '`a.ts`', 'allow', 'n', `${A}0`],
        [9, 'R-7', '`a.ts`', 'allow', 'n', 'g'.repeat(40)],
      ),
    ]);
    expect(rulings).toEqual([]);
    expect(problems).toEqual([
      { line: 3, message: 'ruling R-1 binds content to src/*.ts, a pattern; content is bound to files alone' },
      { line: 4, message: 'ruling R-2 holds 1 object ids in Content for 2 in Paths; it holds one for each path, in their order' },
      { line: 5, message: 'ruling R-3 holds 2 object ids in Content for 1 in Paths; it holds one for each path, in their order' },
      { line: 6, message: `ruling R-4 holds "${A.toUpperCase()}" in Content, which is no git object id` },
      { line: 7, message: `ruling R-5 holds "${A.slice(1)}" in Content, which is no git object id` },
      { line: 8, message: `ruling R-6 holds "${A}0" in Content, which is no git object id` },
      { line: 9, message: `ruling R-7 holds "${'g'.repeat(40)}" in Content, which is no git object id` },
    ]);
  });

  it('reads a path as a pattern where it holds a character a glob reads', () => {
    for (const path of ['a/*.ts', 'a?.ts', '[ab].ts', 'a].ts', '{a,b}.ts', 'a}.ts', '@(a).ts', 'a).ts', '!a.ts']) expect(isPattern(path), path).toBe(true);
    for (const path of ['src/db/schema.ts', 'a b.ts', '.github/x-y_z.yml', 'a+b.ts', 'a@b.ts']) expect(isPattern(path), path).toBe(false);
  });

  it('keeps the first of two rows with one id, across tables, and reports the second', () => {
    const { rulings, problems, ids, doubled } = readRulings([table(HEADERS, [1, 'R-1', '`a`', 'deny', ''], [2, 'R-2', '`a`', 'deny', '']), table(HEADERS, [8, 'r-1', '`b`', 'allow', ''])]);
    expect(rulings.map((r) => [r.id, r.decision])).toEqual([['R-1', 'deny'], ['R-2', 'deny']]);
    expect(problems).toEqual([again('R-1', 1, 8)]);
    expect(ids).toEqual(new Set(['R-1', 'R-2']));
    expect(doubled).toEqual(new Map([['R-1', [1, 8]]]));
  });

  it('counts the id of a row it cannot read, whichever of the two that is (ADR-0006, amended 2026-12-23)', () => {
    const headers = [...HEADERS, 'Content'];
    const good = [`\`a\``, 'allow', '', ''] as const;
    for (const [bad, message] of [
      [['', 'allow', '', ''], 'ruling R-1 names no path'],
      [['`a`', 'alow', '', ''], 'ruling R-1 decides "alow"; a decision is allow or deny'],
      [['`a`', 'allow', '', 'x'], 'ruling R-1 holds "x" in Content, which is no git object id'],
    ] as const) {
      const first = readRulings([table(headers, [1, 'R-1', ...bad], [2, '**r-1**', ...good])]);
      expect(first, message).toEqual({ rulings: [], problems: [{ line: 1, message }, again('R-1', 1, 2)], ids: new Set(['R-1']), doubled: new Map([['R-1', [1, 2]]]) });
      const second = readRulings([table(headers, [1, 'R-1', ...good], [2, '`R-1`', ...bad])]);
      expect(second.rulings, message).toHaveLength(1);
      expect(second.problems, message).toEqual([again('R-1', 1, 2)]);
      expect(second.doubled, message).toEqual(new Map([['R-1', [1, 2]]]));
    }
  });
});

describe('an id over the whole text of a brief (ADR-0006, amended 2026-12-23)', () => {
  const reader = createReader();
  const HEAD = '| Ruling | Paths | Decision | Note |\n| --- | --- | --- | --- |\n';
  const ROW = '| R-1 | `a` | allow | n |\n';
  const read = (text: string) => readRulings(reader.sectionTables(text, 'Rulings').tables, text);
  /** A brief whose ruling R-1 stands on line 5, with this below it. */
  const below = (rest: string) => read(`## Rulings\n\n${HEAD}${ROW}\n${rest}`);
  const of = (...codes: number[]): string => String.fromCharCode(...codes);

  it.each([
    ['in a comment', `<!--\n${ROW}-->\n`, 8],
    ['in a fence', `\`\`\`text\n${ROW}\`\`\`\n`, 8],
    ['under another heading', `## Read\n\n${HEAD}${ROW}`, 11],
    ['under the same heading again', `## Rulings\n\n${HEAD}${ROW}`, 11],
    ['in a table of another header', '| Date | Replaces |\n| --- | --- |\n| today | R-1 |\n', 9],
    ['in small letters and marked, in a table that ends there', '| **`r-1`**|\n', 7],
    ['with other signs around it', '| (~~R-1~~.) |\n', 7],
    ['between pipes a backslash stands before', 'a \\| R-1 \\| b\n', 7],
    ['as the last cell of a comment, with no pipe after it', '<!-- | R-1 -->\n', 7],
    ['at the end of a line, with no pipe after it', 'seen | R-1\n', 7],
  ])('is seen where the id is a whole cell a second time, %s', (_, rest, line) => {
    const { rulings, problems, doubled } = below(rest);
    expect(rulings.map((row) => row.id)).toContain('R-1');
    expect(doubled).toEqual(new Map([['R-1', [5, line]]]));
    expect(problems).toEqual([again('R-1', 5, line)]);
  });

  it.each([
    ['in the note of another ruling', '| R-2 | `b` | allow | replaces R-1 |\n'],
    ['in prose', '\nSee R-1.\n\nR-1\n\n- R-1: one column\n'],
    ['as a part of a longer id', '\n| R-12 | R-1-1 | X-R-1 |\n'],
    ['more than once in its own row', ''],
  ])('is not seen a second time %s', (what, rest) => {
    const text = `## Rulings\n\n${HEAD}${what.includes('own') ? '| R-1 | `a` | allow | R-1 |\n' : ROW}${rest}`;
    const { rulings, problems, doubled } = read(text);
    expect(rulings[0]!.id).toBe('R-1');
    expect(doubled.size).toBe(0);
    expect(problems).toEqual([]);
  });

  it('is counted by the lines that git, the reader or an editor ends, and named by the reader\'s', () => {
    for (const end of [[13, 10], [10], [13], [11], [12], [0x1c], [0x1d], [0x1e], [0x85], [0x2028], [0x2029]]) {
      const { doubled } = below(`x${of(...end)}| R-1 | b |${of(...end)}| R-1 | c |`);
      const line = end.includes(10) || end.includes(13) ? [8, 9] : [7, 7];
      expect([...doubled], end.join(' ')).toEqual([['R-1', [5, ...line]]]);
    }
    const twice = read(`## Rulings\n\n${HEAD}| R-1 | \`a\` | allow | n${of(0x2028)}| R-1 | \`b\` | allow | n |\n`);
    expect(twice.problems).toEqual([{ line: 5, message: 'ruling R-1 stands twice on line 5, so neither counts; give each a new id of its own' }]);
  });

  it('is counted where an editor, or the reader, ends the line before its first pipe and git does not', () => {
    const { doubled, rulings } = read(`## Rulings\n\n${HEAD}R-1${of(0x2028)}| \`a\` | allow | n |\n\n<!--\n${ROW}-->\n`);
    expect(rulings.map((row) => row.id)).toEqual(['R-1']);
    expect(doubled).toEqual(new Map([['R-1', [5, 8]]]));
    for (const end of [13, 12, 0x85, 0x2029]) {
      expect([...below(`R-1${of(end)}| \`a\` | allow | n |\n`).doubled], String(end)).toEqual([['R-1', [5, 7]]]);
    }
    // A brief that ends every line so is one line of git's, and is counted by the same numbers.
    expect([...below(`<!--\n${ROW}-->\n`.replaceAll('\n', '\r')).doubled]).toEqual([['R-1', [5, 8]]]);
  });

  it('is counted on the line of a row that the text does not show it on, as a reader of another kind can have it', () => {
    const { doubled } = readRulings([table(HEADERS, [3, 'R-1', '`a`', 'allow', 'n'], [9, 'R-2', '`a`', 'allow', 'n'])], '| R-1 |\n\n| &#82;-1 | a | allow |\n| R-1 |\n');
    expect(doubled).toEqual(new Map([['R-1', [1, 3, 4]]]));
  });

  it('is no id where no other row can be compared with it', () => {
    for (const id of ['?!', '`R|1`', `R${of(0x2028)}1`]) {
      const { rulings, problems, ids } = read(`## Rulings\n\n${HEAD}| ${id} | \`a\` | allow | n |\n`);
      expect(rulings, id).toEqual([]);
      expect(ids.size, id).toBe(0);
      expect(problems, id).toEqual([{ line: 5, message: `ruling ${id.replaceAll('`', '')} has an id no other row can be compared with; give it one with a letter or a digit and no | in it` }]);
    }
  });

  it('is the same with other signs at its ends, and each line is reported once whatever they are', () => {
    const { rulings, problems, doubled } = read(`## Rulings\n\n${HEAD}${['7', '#7', '(7)'].map((id) => `| ${id} | \`a\` | allow | n |\n`).join('')}`);
    expect(rulings.map((row) => row.id)).toEqual(['7', '#7', '(7)']);
    expect([...doubled.keys()]).toEqual(['7', '#7', '(7)']);
    expect(problems).toEqual([again('7', 5, 6), again('7', 5, 7)]);
  });

  it('is reported among the rows that cannot be read, in the order of the lines', () => {
    const { problems } = read(`<!-- | R-1 | -->\n\n## Rulings\n\n${HEAD}| R-2 | \`a\` | alow | n |\n${ROW}| R-3 | | allow | n |\n`);
    expect(problems.map((problem) => problem.line)).toEqual([7, 8, 9]);
    expect(problems[1]).toEqual(again('R-1', 1, 8));
  });
});

describe('the line of a message that says a ruling', () => {
  const named = (message: string): string[] => [...namedIn(message)];

  it('is read as it is written, on a line of its own, with words after it or none', () => {
    expect(rulingLine('R-001-1', 'allow')).toBe('ruling R-001-1: allow');
    expect(named(rulingLine('R-001-1', 'allow'))).toEqual(['ruling R-001-1: allow']);
    expect(named('ruling R-001-1: allow, bound\n\nruling R-001-2: deny\r\nruling R-001-3: allow.\n')).toEqual(['ruling R-001-1: allow', 'ruling R-001-2: deny', 'ruling R-001-3: allow']);
    expect(named('Rule on the round\n\nSee the memo.\nruling R-001-1: allow\n')).toEqual(['ruling R-001-1: allow']);
    expect(named('ruling R-001-1: allow the migration: deny the rest')).toEqual(['ruling R-001-1: allow']);
  });

  it('has the id as a row\'s id is read', () => {
    expect(named('ruling R-auth-2: allow\nruling R-my_brief-1: allow\nruling `r-3`: allow\nruling 7: allow\nruling the second one: deny')).toEqual([
      'ruling R-AUTH-2: allow',
      'ruling R-MYBRIEF-1: allow',
      'ruling R-3: allow',
      'ruling 7: allow',
      'ruling THE SECOND ONE: deny',
    ]);
  });

  it('is read after a byte order mark at the start of the message, and there alone', () => {
    const MARK = String.fromCharCode(0xfeff);
    expect(named(`${MARK}ruling R-001-1: allow\nruling R-001-2: allow`)).toEqual(['ruling R-001-1: allow', 'ruling R-001-2: allow']);
    for (const message of [`Rule on the round\n${MARK}ruling R-001-1: allow\n`, `${MARK}${MARK}ruling R-001-1: allow`, `${MARK} ruling R-001-1: allow`]) expect(named(message)).toEqual([]);
  });

  it('is not one that only holds it, or says another word', () => {
    for (const line of [
      ' ruling R-001-1: allow',
      '\truling R-001-1: allow',
      '* ruling R-001-1: allow',
      '> ruling R-001-1: allow',
      'Revert "ruling R-001-1: allow"',
      'Ruling R-001-1: allow',
      'a ruling R-001-1: allow',
      '\rruling R-001-1: allow',
      'ruling R-001-1 allow',
      'ruling R-001-1:allow',
      'ruling R-001-1 : allow',
      'ruling  R-001-1: allow',
      'ruling : allow',
      'ruling: allow',
      'ruling R-001-1: Allow',
      'ruling R-001-1: allowed',
      'ruling R-001-1: allow-list',
      'ruling R-001-1: allow_all',
      'ruling R-001-1: allow2',
      'ruling R-001-1: allow\u00e9',
      'ruling R-001-1: maybe',
      '',
    ])
      expect(named(line), JSON.stringify(line)).toEqual([]);
  });
});

describe('ids', () => {
  it('takes one more than the highest number taken for the brief', () => {
    expect(nextId('E', '012', [])).toBe('E-012-1');
    expect(nextId('E', '012', ['E-012-1', 'E-012-3', 'E-012-2'])).toBe('E-012-4');
    expect(nextId('R', '012', ['R-012-9', 'R-012-10'])).toBe('R-012-11');
    // Whatever order they are taken in, and with numbers left out between them.
    expect(nextId('R', '012', ['R-012-5', 'R-012-3'])).toBe('R-012-6');
  });

  it('is free whatever number an id has, one past those a number tells apart among them', () => {
    const past = [999_999_999, 1_000_000_000, 2 ** 53, 2 ** 53 + 2];
    expect(nextId('R', '1', past.map((n) => `R-1-${n}`))).toBe('R-1-1000000001');
    expect(nextId('R', '1', [`R-1-${2 ** 53}`, 'R-1-1e999'])).toBe('R-1-1');
    expect(nextId('R', '1', ['R-1-1000000000'])).toBe('R-1-1');
    expect(nextId('R', '1', ['R-1-999999999'])).toBe('R-1-1000000000');
    expect(nextId('R', '1', [...idsOn('| r-1-4 |\n<!-- | R-1-9 | R-1-10x | -->\nR-1-12\n')].map(([id]) => id))).toBe('R-1-10');
  });

  it('ignores ids of other briefs, other prefixes, and ones that are not numbered', () => {
    expect(nextId('R', '012', ['R-013-5', 'E-012-7', 'R-0120-3', 'R-012-x', 'R-012-2.5', 'R-012-'])).toBe('R-012-1');
    expect(nextId('R', '1', ['R-12-4'])).toBe('R-1-1');
  });

  it('compares a brief id with letters without case, since rulings are read in capitals', () => {
    const taken = readRulings([table(HEADERS, [1, 'R-auth-1', '`a`', 'allow', ''])]).rulings.map((r) => r.id);
    expect(taken).toEqual(['R-AUTH-1']);
    expect(nextId('R', 'auth', taken)).toBe('R-auth-2');
  });

  it('counts a brief id that is read without its marks as the rows of it are read', () => {
    const { ids } = readRulings([table(HEADERS, [1, 'R-my_brief-1', '`a`', 'allow', ''], [2, 'R-my_brief-2', '', 'allow', ''])]);
    expect(nextId('R', 'my_brief', [...ids])).toBe('R-my_brief-3');
    expect(nextId('E', 'my_brief', ['E-my_brief-4'])).toBe('E-my_brief-5');
  });

  it("writes a slug brief's id as the brief spells it, in lower case, and counts within that brief alone", () => {
    // R-ROTATE-TOKENS-1 reads as a serial id to dev-method's no-serial-ids
    // check; the brief's own spelling does not. Rulings stay counted within
    // a brief (docs/records/2026-12-13-a-branch-names-the-longest-brief.md).
    expect(nextId('R', 'rotate-tokens', [])).toBe('R-rotate-tokens-1');
    expect(nextId('E', 'rotate-tokens', [])).toBe('E-rotate-tokens-1');
    const taken = readRulings([table(HEADERS, [1, 'R-rotate-tokens-1', '`a`', 'allow', ''], [2, 'R-rotate-1', '`b`', 'allow', ''])]).rulings.map((r) => r.id);
    expect(nextId('R', 'rotate-tokens', taken)).toBe('R-rotate-tokens-2');
    expect(renderRow(nextId('R', 'rotate-tokens', taken), ['a'], 'allow', 'n')).toBe('| R-rotate-tokens-2 | `a` | allow | n |');
    // A brief whose id opens another's counts its own rulings alone.
    expect(nextId('R', 'rotate', taken)).toBe('R-rotate-2');
    expect(nextId('R', 'rotate', ['R-ROTATE-TOKENS-7'])).toBe('R-rotate-1');
  });
});

const REQUEST: EscalationRequest = {
  id: 'E-012-1',
  brief: '012',
  briefFile: 'briefs/012_rotate-tokens.md',
  paths: ['src/db/schema.ts', 'migrations/**'],
  reason: '  Rotation needs a rotated_at column.\n',
  options: [
    { label: 'Allow', consequence: 'one additive column' },
    { label: 'Refuse', consequence: 'rotation keeps no timestamp' },
  ],
  recommendation: ' Allow; the column is additive. ',
  created: '2026-09-26T00:00:00.000Z',
  branch: 'brief/012-rotate',
  head: '0123456789abcdef0123456789abcdef01234567',
};

describe('the brief an id names (ADR-0006, amended 2026-12-23)', () => {
  /** Which of these ids may be one of the brief. */
  const of = (brief: string | null, ...ids: string[]): string[] => ids.filter(idsOf(brief));

  it('is its own alone for an id as rule gives it, whatever the number', () => {
    expect(of('001', 'R-001-1', 'R-001-27', `R-001-${'9'.repeat(40)}`, 'R-002-1', 'R-1-1', 'R-0001-1', 'R-AUTH-1', 'R-001-1-1', 'R-0-01-1')).toEqual(['R-001-1', 'R-001-27', `R-001-${'9'.repeat(40)}`]);
    expect(of('auth', 'R-AUTH-1', 'R-AUTH-STORE-1', 'R-AUT-1', 'R-AUTHS-1', 'R-001-1')).toEqual(['R-AUTH-1']);
    expect(of('auth-store', 'R-AUTH-STORE-1', 'R-STORE-1', 'R-AUTH-1', 'R-AUTH-STORE-1-2')).toEqual(['R-AUTH-STORE-1']);
    expect(of('my_brief', 'R-MYBRIEF-1', 'R-BRIEF-1')).toEqual(['R-MYBRIEF-1']);
  });

  it('is each for an id of another form', () => {
    const other = ['1', 'A', 'R-1', 'R1', 'R--1', 'R-', 'R-A', 'R-A-', 'R-A-B', 'R-A-1B', 'R-A-1.', 'AUTH-1', 'X-001-1', 'E-001-1', 'RR-002-1', 'A R-002-1', '-1', 'NO HYPHEN'];
    expect(of('001', ...other)).toEqual(other);
    expect(of(null, ...other)).toEqual(other);
  });

  it('is none where the id of the brief is not known, though a program without types leaves it out', () => {
    expect(of(null, 'R-001-1', 'R-NULL-1')).toEqual([]);
    expect(of(undefined as unknown as null, 'R-001-1', 'R-UNDEFINED-1')).toEqual([]);
  });

  it('is of the ids that nextId gives, whatever the brief is named', () => {
    for (const brief of ['001', '12', 'auth', 'a-1', '-', 'x y', `stra${String.fromCharCode(0xdf)}e`, '*bold*']) expect(of(brief, readRulings([table(HEADERS, [1, nextId('R', brief, []), 'a', 'allow', ''])]).rulings[0]!.id), brief).toHaveLength(1);
  });

  it('has the id of the brief read once', () => {
    const read = vi.spyOn(String.prototype, 'toUpperCase');
    const isOwn = idsOf('auth');
    for (let n = 1; n <= 100; n += 1) isOwn(`R-AUTH-${n}`);
    expect(read).toHaveBeenCalledTimes(1);
    read.mockRestore();
  });
});

describe('the memo a person rules on', () => {
  it('says what, why, the choices, the recommendation and how to rule', () => {
    expect(renderMemo(REQUEST)).toBe(
      [
        '# Escalation E-012-1',
        '',
        'Brief 012 (`briefs/012_rotate-tokens.md`) on `brief/012-rotate` at `0123456789ab`, raised 2026-09-26T00:00:00.000Z.',
        '',
        '## What the round needs to change',
        '',
        '- `src/db/schema.ts`',
        '- `migrations/**`',
        '',
        '## Why',
        '',
        'Rotation needs a rotated_at column.',
        '',
        '## Options',
        '',
        '1. **Allow** - one additive column',
        '2. **Refuse** - rotation keeps no timestamp',
        '',
        '## The agent recommends',
        '',
        'Allow; the column is additive.',
        '',
        '## To rule',
        '',
        'Allow: `spec-harness rule E-012-1 --allow --note "<what exactly is allowed>"`',
        'Refuse: `spec-harness rule E-012-1 --deny --note "<why>"`',
        '',
        "Either writes a row into the brief's rulings table and prints the command that commits it signed. The ruling counts once that commit is signed with a key the base branch lists in its allowed signers and has the line `ruling <id>: <decision>` in its message; any other row allows nothing.",
        '',
      ].join('\n'),
    );
  });

  it('gives a choice whose cost was not given as the choice alone, with no dash that leads nowhere', () => {
    const memo = renderMemo({ ...REQUEST, options: [{ label: 'Refuse', consequence: '' }, { label: 'Allow', consequence: 'one column' }] });
    expect(memo).toContain('## Options\n\n1. **Refuse**\n2. **Allow** - one column\n\n## The agent recommends');
  });

  it('leaves out what the request does not have', () => {
    const memo = renderMemo({ ...REQUEST, options: [], recommendation: null, branch: null, head: null });
    expect(memo).toContain('Brief 012 (`briefs/012_rotate-tokens.md`), raised 2026-09-26T00:00:00.000Z.');
    expect(memo).not.toContain('## Options');
    expect(memo).not.toContain('## The agent recommends');
    expect(memo).toContain('## To rule');
  });
});

describe('the row a ruling writes', () => {
  it('quotes each path and escapes what would break the table', () => {
    expect(renderRow('R-012-1', ['src/db/schema.ts', 'a|b.ts'], 'allow', 'Add rotated_at | only.\nNo other change. ')).toBe(
      '| R-012-1 | `src/db/schema.ts`, `a\\|b.ts` | allow | Add rotated_at \\| only. No other change. |',
    );
    expect(renderRow('R-1', ['a'], 'deny', 'x\r\ny')).toBe('| R-1 | `a` | deny | x y |');
  });

  it('writes the blobs a bound ruling is bound to, quoted, in a fifth cell', () => {
    expect(renderRow('R-1', ['a', 'b'], 'allow', 'n', [A, B])).toBe(`| R-1 | \`a\`, \`b\` | allow | n | \`${A}\`, \`${B}\` |`);
    expect(renderRow('R-1', ['a'], 'allow', 'n', null)).toBe('| R-1 | `a` | allow | n |');
  });

  it('writes a row the reader reads back as the same ruling', () => {
    const reader = createReader();
    const text = `# B\n\n## Rulings\n\n| Ruling | Paths | Decision | Note |\n| --- | --- | --- | --- |\n${renderRow('R-1-1', ['src/a|b.ts', 'c.ts'], 'allow', 'x | y')}\n`;
    const { rulings } = readRulings(reader.sectionTables(text, 'Rulings').tables);
    expect(rulings).toEqual([{ id: 'R-1-1', paths: ['src/a\\|b.ts', 'c.ts'], decision: 'allow', note: 'x \\| y', line: 7, content: null }]);
  });
});

describe('adding a ruling to a brief', () => {
  const reader = createReader();
  const row = '| R-012-2 | `src/b.ts` | allow | ok |';
  const add = (text: string): string => addRulingRow(text, 'Rulings', row, reader.sectionTables(text, 'Rulings'));

  it('leaves a blank line between a new table and prose written right under the heading', () => {
    const text = ['# 012 - Rotate', '', '## Rulings', 'None yet, ask first.', ''].join('\n');
    const added = add(text);
    expect(added.split('\n')).toEqual([
      '# 012 - Rotate',
      '',
      '## Rulings',
      '',
      '| Ruling | Paths | Decision | Note |',
      '| --- | --- | --- | --- |',
      row,
      '',
      'None yet, ask first.',
      '',
    ]);
    // A table read back ends at its row: the prose is not a row of it.
    expect(reader.sectionTables(added, 'Rulings').tables[0]?.rows).toHaveLength(1);
  });

  it('adds no blank line when one already follows the heading', () => {
    const text = ['## Rulings', '', 'Prose.', ''].join('\n');
    expect(add(text).split('\n').slice(0, 6)).toEqual(['## Rulings', '', '| Ruling | Paths | Decision | Note |', '| --- | --- | --- | --- |', row, '']);
  });

  it('adds a row for a caller that gives the two lines alone, and none that it cannot bind', () => {
    const text = '## Rulings\n\n| Ruling | Paths | Decision | Note |\n| --- | --- | --- | --- |\n';
    const { headingLine, tableEndLine } = reader.sectionTables(text, 'Rulings');
    expect(addRulingRow(text, 'Rulings', row, { headingLine, tableEndLine })).toBe(`${text}${row}\n`);
    expect(() => addRulingRow(text, 'Rulings', row, { headingLine, tableEndLine }, true)).toThrow("a row that is bound to its content needs the line of its table's header, which sectionTables gives");
  });

  it('appends under the rulings table, leaving every other line as it was', () => {
    const text = [
      '# 012 - Rotate',
      '',
      '## Rulings',
      '',
      '| Ruling | Paths | Decision | Note |',
      '| --- | --- | --- | --- |',
      '| R-012-1 | `src/a.ts` | allow | first |',
      '',
      'Prose under the table.',
      '',
      '## Report',
      '',
    ].join('\n');
    expect(add(text)).toBe(text.replace('| first |\n', `| first |\n${row}\n`));
  });

  it('starts a table under a rulings section that has none', () => {
    const text = '# 012\n\n## Rulings\n\nNone yet.\n\n## Report\n';
    expect(add(text)).toBe(`# 012\n\n## Rulings\n\n| Ruling | Paths | Decision | Note |\n| --- | --- | --- | --- |\n${row}\n\nNone yet.\n\n## Report\n`);
  });

  it('starts the section at the end when the brief has none', () => {
    expect(add('# 012\n\n## Intent\n\nx\n')).toBe(`# 012\n\n## Intent\n\nx\n\n## Rulings\n\n| Ruling | Paths | Decision | Note |\n| --- | --- | --- | --- |\n${row}\n`);
    // A last line of spaces is blank: no second blank line after it.
    expect(add('# 012\n   ')).toBe(`# 012\n   \n## Rulings\n\n| Ruling | Paths | Decision | Note |\n| --- | --- | --- | --- |\n${row}`);
    // A brief that already ends in a blank line gets no second one.
    expect(add('# 012\n\nx\n\n')).toBe(`# 012\n\nx\n\n## Rulings\n\n| Ruling | Paths | Decision | Note |\n| --- | --- | --- | --- |\n${row}\n`);
    // An empty brief reads as one empty line, which the new section keeps as its final newline.
    expect(addRulingRow('', 'Decisions', row, { headingLine: null, tableEndLine: null })).toBe(
      `## Decisions\n\n| Ruling | Paths | Decision | Note |\n| --- | --- | --- | --- |\n${row}\n`,
    );
  });

  it('keeps CRLF line endings, and a brief without a final newline without one', () => {
    const crlf = '# 012\r\n\r\n## Rulings\r\n\r\n| Ruling | Paths | Decision | Note |\r\n| --- | --- | --- | --- |\r\n| R-012-1 | `a` | allow | x |\r\n';
    expect(add(crlf)).toBe(`${crlf}${row}\r\n`);
    const bare = '# 012\n\n## Rulings\n\n| Ruling | Paths | Decision | Note |\n| --- | --- | --- | --- |\n| R-012-1 | `a` | allow | x |';
    expect(add(bare)).toBe(`${bare}\n${row}`);
    expect(add('# 012')).toBe(`# 012\n\n## Rulings\n\n| Ruling | Paths | Decision | Note |\n| --- | --- | --- | --- |\n${row}`);
  });

  it('puts the row under the last one where a line above the table ends in a lone carriage return', () => {
    const above = '# 012\n\nOne\rtwo\rthree.\n\n## Rulings\n\n| Ruling | Paths | Decision | Note |\n| --- | --- | --- | --- |\n| R-012-1 | `a` | allow | x |\n';
    const under = '\nProse.\n\n## Report\n\nDone.\n';
    const added = add(above + under);
    expect(added).toBe(`${above}${row}\n${under}`);
    expect(readRulings(reader.sectionTables(added, 'Rulings').tables).rulings.map((r) => r.id)).toEqual(['R-012-1', 'R-012-2']);
    // Under a heading as well, and in a brief that ends its lines so throughout.
    expect(add('One\rtwo.\n\n## Rulings\n\n## Report\n')).toBe(`One\rtwo.\n\n## Rulings\n\n| Ruling | Paths | Decision | Note |\n| --- | --- | --- | --- |\n${row}\n\n## Report\n`);
    expect(add('# 012\r\r## Rulings\r\r| Ruling | Paths | Decision | Note |\r| --- | --- | --- | --- |\r')).toBe(`# 012\r\r## Rulings\r\r| Ruling | Paths | Decision | Note |\r| --- | --- | --- | --- |\r${row}\r`);
  });

  it('ends the row as the line above it, and leaves every other line ending as it was', () => {
    const above = '# 012\r\n\nOne.\r\n\n## Rulings\r\n\n| Ruling | Paths | Decision | Note |\n| --- | --- | --- | --- |\r\n| R-012-1 | `a` | allow | x |';
    const under = '\n\r\nTwo.\r\n## Report\nDone.';
    expect(add(`${above}\n${under}`)).toBe(`${above}\n${row}\n${under}`);
    expect(add(`${above}\r\n${under}`)).toBe(`${above}\r\n${row}\r\n${under}`);
    // Under a line with no ending, the row follows the one before that line, not the first of the brief.
    expect(add(above)).toBe(`${above}\r\n${row}`);
    expect(add(`One.\r\n\n## Rulings\n\n| Ruling | Paths | Decision | Note |\n| --- | --- | --- | --- |`)).toBe(`One.\r\n\n## Rulings\n\n| Ruling | Paths | Decision | Note |\n| --- | --- | --- | --- |\n${row}`);
    // A new section at the end takes the ending of the last line.
    expect(add('# 012\n\nOne.\r\n')).toBe(`# 012\n\nOne.\r\n\r\n## Rulings\r\n\r\n| Ruling | Paths | Decision | Note |\r\n| --- | --- | --- | --- |\r\n${row}\r\n`);
  });

  it('starts a table under a rulings heading that ends the brief', () => {
    const table = `| Ruling | Paths | Decision | Note |\n| --- | --- | --- | --- |\n${row}`;
    expect(add('# 012\n\n## Rulings\n')).toBe(`# 012\n\n## Rulings\n\n${table}\n`);
    expect(add('# 012\n\n## Rulings')).toBe(`# 012\n\n## Rulings\n\n${table}`);
    // A line of spaces parts the table from the prose as an empty one does.
    expect(add('## Rulings\n  \nProse.\n')).toBe(`## Rulings\n\n${table}\n  \nProse.\n`);
  });

  it('widens the header and the delimiter of a table for a bound row, and leaves every other line of it', () => {
    const bound = `| R-012-2 | \`src/b.ts\` | allow | ok | \`${A}\` |`;
    const addBound = (text: string): string => addRulingRow(text, 'Rulings', bound, reader.sectionTables(text, 'Rulings'), true);
    const crlf = '# 012\r\n\r\n## Rulings\r\n\r\n| Ruling | Paths | Decision | Note |\r\n| --- | --- | --- | --- |\r\n| R-012-1 | `a` | allow | x |\r\n';
    const widened = crlf.replace('| Note |', '| Note | Content |').replace('| --- |\r\n| R', '| --- | --- |\r\n| R');
    expect(addBound(crlf)).toBe(`${widened}${bound}\r\n`);
    // Each of the two keeps its own ending, below a lone carriage return and above lines that end otherwise.
    const mixed = 'One\rtwo.\r\n\n## Rulings\n\n| Ruling | Paths | Decision | Note |\r\n| --- | --- | --- | --- |\n| R-012-1 | `a` | allow | x |  \r\n\nProse.\r\n';
    expect(addBound(mixed)).toBe(
      `One\rtwo.\r\n\n## Rulings\n\n| Ruling | Paths | Decision | Note | Content |\r\n| --- | --- | --- | --- | --- |\n| R-012-1 | \`a\` | allow | x |  \r\n${bound}\r\n\nProse.\r\n`,
    );
  });

  it('writes a bound row under a Content column, adding it to a table that has none, and the reader reads it back', () => {
    const bound = `| R-012-2 | \`src/b.ts\` | allow | ok | \`${A}\` |`;
    const addBound = (text: string): string => addRulingRow(text, 'Rulings', bound, reader.sectionTables(text, 'Rulings'), true);
    const old = ['## Rulings', '', '| Ruling | Paths | Decision | Note |', '| --- | --- | --- | --- |', '| R-012-1 | `a` | allow | x |', '', 'Prose.', ''].join('\n');
    const widened = addBound(old);
    expect(widened.split('\n')).toEqual(['## Rulings', '', '| Ruling | Paths | Decision | Note | Content |', '| --- | --- | --- | --- | --- |', '| R-012-1 | `a` | allow | x |', bound, '', 'Prose.', '']);
    expect(readRulings(reader.sectionTables(widened, 'Rulings').tables).rulings.map((r) => [r.id, r.content])).toEqual([
      ['R-012-1', null],
      ['R-012-2', [A]],
    ]);
    // A table that has the column is not given a second; one whose lines end without a pipe gets one before the cell.
    expect(addBound(widened)).toBe(widened.replace(`${bound}\n`, `${bound}\n${bound}\n`));
    const bare = ['## Rulings', '', 'Ruling | Paths | Decision | Note', '--- | --- | --- | ---', 'R-012-1 | `a` | allow | x', ''].join('\n');
    expect(addBound(bare).split('\n').slice(2, 6)).toEqual(['Ruling | Paths | Decision | Note | Content', '--- | --- | --- | --- | ---', 'R-012-1 | `a` | allow | x', bound]);
    // The header is the one the reader found, under lines of prose that hold a pipe and look like one.
    const above = ['## Rulings', '', '| Ruling | Paths | Decision | Note |', 'Rows are read | in order'];
    for (const count of [1, 2]) {
      const prose = [...above.slice(0, 2), ...above.slice(4 - count), '| Ruling | Paths | Decision | Note |', '| --- | --- | --- | --- |', '| R-012-1 | `a` | allow | x |', ''];
      const text = prose.join('\n');
      const read = addBound(text);
      expect(read.split('\n')).toEqual([...prose.slice(0, -4), '| Ruling | Paths | Decision | Note | Content |', '| --- | --- | --- | --- | --- |', '| R-012-1 | `a` | allow | x |', bound, '']);
      expect(readRulings(reader.sectionTables(read, 'Rulings').tables).rulings.map((r) => r.content)).toEqual([null, [A]]);
    }
    // The header is the first line of the table, past a row that holds the word.
    const worded = ['## Rulings', '', '| Ruling | Paths | Decision | Note |', '| --- | --- | --- | --- |', '| R-012-1 | `a` | allow | content |', ''].join('\n');
    expect(addBound(worded).split('\n')[2]).toBe('| Ruling | Paths | Decision | Note | Content |');
    // A new table, and a new section, have the column from the start.
    expect(addBound('## Rulings\n\nNone.\n').split('\n').slice(2, 5)).toEqual(['| Ruling | Paths | Decision | Note | Content |', '| --- | --- | --- | --- | --- |', bound]);
    expect(addBound('# 012\n')).toBe(`# 012\n\n## Rulings\n\n| Ruling | Paths | Decision | Note | Content |\n| --- | --- | --- | --- | --- |\n${bound}\n`);
    // An unbound row leaves a table without the column as it is.
    expect(add(old)).toBe(old.replace('| x |\n', `| x |\n${row}\n`));
    // A table indented, with spaces after its lines, keeps its indent and loses the spaces; one with a pipe only at the end of its lines gets the cell before it.
    const indented = ['## Rulings', '', '  | Ruling | Paths | Decision | Note |  ', '  | --- | --- | --- | --- |  ', '  | R-012-1 | `a` | allow | x |', ''].join('\n');
    expect(addBound(indented).split('\n').slice(2, 4)).toEqual(['  | Ruling | Paths | Decision | Note | Content |', '  | --- | --- | --- | --- | --- |']);
    const open = ['## Rulings', '', '  | Ruling | Paths | Decision | Note  ', '  | --- | --- | --- | ---  ', '  | R-012-1 | `a` | allow | x', ''].join('\n');
    expect(addBound(open).split('\n').slice(2, 4)).toEqual(['  | Ruling | Paths | Decision | Note | Content', '  | --- | --- | --- | --- | ---']);
    const ended = ['## Rulings', '', 'Ruling | Paths | Decision | Note |', '--- | --- | --- | --- |', 'R-012-1 | `a` | allow | x |', ''].join('\n');
    expect(addBound(ended).split('\n').slice(2, 4)).toEqual(['Ruling | Paths | Decision | Note | Content |', '--- | --- | --- | --- | --- |']);
    // A table on the text's first line is read from there.
    const top = ['| Ruling | Paths | Decision | Note |', '| --- | --- | --- | --- |', '| R-012-1 | `a` | allow | x |', ''].join('\n');
    const first = { tables: [{ headers: ['Ruling', 'Paths', 'Decision', 'Note'], rows: [] }], headingLine: null, tableLine: 1, tableEndLine: 3 };
    expect(addRulingRow(top, 'Rulings', bound, first, true).split('\n')).toEqual(['| Ruling | Paths | Decision | Note | Content |', '| --- | --- | --- | --- | --- |', '| R-012-1 | `a` | allow | x |', bound, '']);
  });

  it('writes under the configured section, found as spec-brief finds sections', () => {
    const text = '# 012\n\n## 3. **Decisions:**\n\n| Ruling | Paths | Decision |\n| --- | --- | --- |\n';
    const where = reader.sectionTables(text, 'Decisions');
    expect(addRulingRow(text, 'Decisions', row, where)).toBe(`${text}${row}\n`);
  });
});

describe('the signers a ruling is verified against (ADR-0006)', () => {
  it('are the base tip\'s lines that the merge base has too, read without the space around them', () => {
    const a = 'a@example.com namespaces="git" ssh-ed25519 AAAA';
    const b = 'b@example.com namespaces="git" ssh-ed25519 BBBB';
    expect(signersAtBoth(`${a}\n${b}\n`, `${a}\n`)).toBe(`${a}\n`);
    expect(signersAtBoth(`${a}\r\n${b}\r\n`, `  ${a}\n`)).toBe(`${a}\r\n`);
    expect(signersAtBoth(`${b}\n`, `${a}\n`)).toBe('');
    expect(signersAtBoth(`${a}\n${b}`, `${b}\n${a}`)).toBe(`${a}\n${b}`);
  });
});
