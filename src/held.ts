/**
 * A ruling as one version of its brief holds it, and what makes it the same
 * ruling in another version (ADR-0006, amended 2026-12-23).
 */

import { namesBrief, readRulings, type RulingRow, type TableView } from './rulings.js';
import { findEntry, isNull, readFrontMatter } from './vendor/spec-core/markdown/index.js';
import { createLineIndex } from './vendor/spec-core/text/index.js';

export interface Held {
  readonly row: RulingRow;
  /**
   * Its line as git counts lines, by LF alone. The reader ends one at a lone
   * CR too, as an editor does, so each CR above a row had blame asked about a
   * line further down.
   */
  readonly line: number;
  /**
   * The id that the front matter gives the brief, for a ruling whose own id
   * names one; `null` where it gives none, and for any other ruling.
   */
  readonly brief: string | null;
  /** The row as it is written, and every part as it is read. */
  readonly exact: string;
  /** Every part as it is read, the note and {@link brief} among them, however it is written. */
  readonly parts: string;
}

export interface Version {
  /** The rulings by id, but for each id that stands on more than one line of the brief. */
  readonly rulings: ReadonlyMap<string, Held>;
  /** Those ids, with their lines. None of their rows is a ruling of this version. */
  readonly doubled: ReadonlyMap<string, readonly number[]>;
}

/** A version that holds no brief, or one with nothing in it. */
export const NOTHING: Version = { rulings: new Map(), doubled: new Map() };

/**
 * The id that a brief's front matter gives it, read as spec-brief reads one:
 * `null` where there is none, and where the value is empty or no single one.
 * Whether spec-brief takes the brief's id from here is not asked: compared
 * then with now, a line that has another use is the same in both.
 */
function frontId(text: string): string | null {
  const value = findEntry(readFrontMatter(text), 'id')?.value;
  return value?.kind === 'scalar' && !isNull(value.scalar) ? value.scalar.text : null;
}

/**
 * The rulings of a brief's text that are `wanted`, given the tables of its
 * rulings section. No version is made another way, so none is without the
 * ids that stand twice in the text.
 */
export function versionOf(text: string, tables: readonly TableView[], wanted: (row: RulingRow) => boolean = () => true): Version {
  const { rulings, doubled } = readRulings(tables, text);
  const index = createLineIndex(text);
  const id = frontId(text);
  const held = new Map<string, Held>();
  // The breaks are counted on the way down the rows, which stand in the
  // order of their lines.
  let line = 1;
  let next = text.indexOf('\n');
  for (const row of rulings.filter(wanted)) {
    // mutation-equivalent next-line EqualityOperator `next < start` -> `next <= start`: the line of a row does not begin with its own end
    for (const start = index.lineStart(row.line); next >= 0 && next < start; next = text.indexOf('\n', next + 1)) line += 1;
    if (doubled.has(row.id)) continue;
    const brief = namesBrief(row.id) ? id : null;
    const parts = JSON.stringify([row.id, row.paths, row.decision, row.note, row.content, brief]);
    held.set(row.id, { row, line, brief, exact: `${index.lineText(row.line)}\n${parts}`, parts });
  }
  return { rulings: held, doubled };
}
