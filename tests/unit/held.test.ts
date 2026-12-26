import { describe, expect, it, vi } from 'vitest';

import { versionOf } from '../../src/held.js';
import { createReader } from '../../src/reader.js';

const reader = createReader();
const versionIn = (text: string) => versionOf(text, reader.sectionTables(text, 'Rulings').tables);
const versionWith = (front: string, id: string) => versionIn(`---\n${front}---\n${HEADER}| ${id} | \`a\` | allow | n |\n`).rulings.get(id)!;
const HEADER = '## Rulings\n\n| Ruling | Paths | Decision | Note |\n| --- | --- | --- | --- |\n';
const CR = String.fromCharCode(13);

describe('a version of a brief', () => {
  it('has each ruling on the line that git counts, by LF alone', () => {
    const text = `a${CR}b${CR}\n${HEADER}| R-1 | \`a\` | allow | n |${CR}\n\n${HEADER.split('\n').slice(2).join('\n')}| R-2 | \`b\` | deny | n |\n| R-3 | \`c\` | allow | n |`;
    const { rulings, doubled } = versionIn(text);
    const lines = text.split('\n');
    expect([...rulings].map(([id, { line }]) => [id, lines[line - 1]!.slice(2, 5)])).toEqual([['R-1', 'R-1'], ['R-2', 'R-2'], ['R-3', 'R-3']]);
    expect(rulings.get('R-1')!.row.line).toBeGreaterThan(rulings.get('R-1')!.line);
    expect(doubled.size).toBe(0);
  });

  it('has each ruling on its line where the first line is empty', () => {
    const text = `\n${HEADER}| R-1 | \`a\` | allow | n |\n`;
    expect(text.split('\n')[versionIn(text).rulings.get('R-1')!.line - 1]).toBe('| R-1 | `a` | allow | n |');
  });

  it('tells how a row is written from what it says, its note included', () => {
    const [plain, padded, noted] = ['| R-1 | `a` | allow | n |', '|  R-1 | `a` | allow | n |', '| R-1 | `a` | allow | m |'].map((row) => versionIn(`${HEADER}${row}\n`).rulings.get('R-1')!);
    expect(padded!.parts).toBe(plain!.parts);
    expect(padded!.exact).not.toBe(plain!.exact);
    expect(noted!.parts).not.toBe(plain!.parts);
    // The same bytes under another header say something else.
    const other = versionIn(`${HEADER.replace('| Paths | Decision | Note |', '| Note | Decision | Paths |')}| R-1 | \`a\` | allow | n |\n`).rulings.get('R-1')!;
    expect(other.exact).not.toBe(plain!.exact);
  });

  it.each([
    ['its id', '| R-2 | `a` | allow | n |  |'],
    ['its paths', '| R-1 | `**` | allow | n |  |'],
    ['the number of its paths', '| R-1 | `a`, `b` | allow | n |  |'],
    ['its decision', '| R-1 | `a` | deny | n |  |'],
    ['its note', '| R-1 | `a` | allow | m |  |'],
    ['what it is bound to', `| R-1 | \`a\` | allow | n | ${'1'.repeat(40)} |`],
  ])('tells %s from another', (_, changed) => {
    const header = HEADER.replace('Note |', 'Note | Content |').replace('--- |\n', '--- | --- |\n');
    const [one, other] = ['| R-1 | `a` | allow | n |  |', changed].map((row) => [...versionIn(`${header}${row}\n`).rulings.values()][0]!);
    expect(one!.row).toMatchObject({ id: 'R-1', paths: ['a'], decision: 'allow', note: 'n' });
    expect(other!.parts).not.toBe(one!.parts);
    expect(other!.exact).not.toBe(one!.exact);
  });

  it('has the id that the front matter gives the brief in each ruling whose own id names a brief, and in no other', () => {
    const one = versionWith('id: "002"\n', 'R-002-1');
    expect(one.brief).toBe('002');
    for (const front of ['id: "001"\n', 'id: 2\n', '', 'id:\n', 'id: null\n', 'id: [002]\n']) {
      const other = versionWith(front, 'R-002-1');
      expect(other.parts, front).not.toBe(one.parts);
      expect(other.exact, front).not.toBe(one.exact);
    }
    // The same id, however it is written and whatever stands beside it.
    for (const front of ['id: 002\n', "id: '002' # the number\n", 'status: active\nid: "002"\nowner: me\n']) {
      const { brief, parts, exact } = versionWith(front, 'R-002-1');
      expect({ brief, parts, exact }, front).toEqual({ brief: '002', parts: one.parts, exact: one.exact });
    }
    for (const id of ['R-1', '1', 'AUTH-1', 'X-002-1', 'R-002-A']) expect(versionWith('id: "002"\n', id), id).toEqual({ ...versionWith('id: "001"\n', id), brief: null });
  });

  it('has no id of a brief whose front matter gives none, an empty one or several', () => {
    for (const front of ['', 'id:\n', 'id: ~\n', 'id: [002]\n', 'name: "002"\n']) expect(versionWith(front, 'R-002-1').brief, front).toBeNull();
  });

  it('counts the lines of its rows on one way down its text', () => {
    const rows = Array.from({ length: 5_000 }, (_, n) => `| R-${n + 1} | \`a\` | allow | n |\n`).join('');
    const text = `${HEADER}${rows}`;
    const { tables } = reader.sectionTables(text, 'Rulings');
    const { indexOf } = String.prototype;
    let passed = 0;
    const spy = vi.spyOn(String.prototype, 'indexOf').mockImplementation(function (this: string, sought: string, from = 0) {
      const at = indexOf.call(this, sought, from);
      if (this.length === text.length) passed += (at < 0 ? text.length : at) - from;
      return at;
    });
    try {
      expect(versionOf(text, tables).rulings.get('R-5000')!.line).toBe(5_004);
    } finally {
      spy.mockRestore();
    }
    // The line table's passes, and this one.
    expect(passed).toBeLessThanOrEqual(text.length * 5);
  });
});
