/**
 * Escalations an agent raises and the rulings a person signs.
 *
 * A brief says what a round may not touch. When the round cannot be done
 * without touching it, the agent stops and asks; a person decides; and the
 * decision becomes a row in the brief's rulings table:
 *
 * ```markdown
 * ## Rulings
 *
 * | Ruling | Paths | Decision | Note |
 * | --- | --- | --- | --- |
 * | R-012-1 | `src/db/schema.ts` | allow | Add rotated_at; no other schema change. |
 * ```
 *
 * A fifth column, `Content`, binds a ruling to what the person approved:
 * one git object id for each path, the blob git stores for the file as it
 * stood when the person ruled (ADR-0006, amended 2026-12-06).
 *
 * A row is text, and an agent can write text. What makes a row a ruling is
 * a commit that holds it and names it in its message: signed, with a key
 * listed in the allowed signers file as the base branch has it (ADR-0006).
 * The row states the decision; the signature says a person made it; the
 * base branch says whose signatures count. A hash of the row, which the
 * agent could compute as well as anyone, would say none of that.
 *
 * The request itself lives outside the work tree while it waits
 * (`<git-common-dir>/spec-harness/escalations/`): it is in-flight state, and
 * only its outcome belongs in the record (spec-core ADR-0005).
 */

import { createLineIndex, splitLines, stripBom } from './vendor/spec-core/text/index.js';

export interface EscalationOption {
  readonly label: string;
  readonly consequence: string;
}

export interface EscalationRequest {
  readonly id: string;
  readonly brief: string;
  readonly briefFile: string;
  readonly paths: readonly string[];
  readonly reason: string;
  readonly options: readonly EscalationOption[];
  readonly recommendation: string | null;
  readonly created: string;
  readonly branch: string | null;
  readonly head: string | null;
}

export interface RulingRow {
  readonly id: string;
  readonly paths: readonly string[];
  readonly decision: 'allow' | 'deny';
  readonly note: string;
  /** 1-based line of the row in the brief. */
  readonly line: number;
  /**
   * The blob of each path, in the order of `paths`, as the person approved
   * it, or `null` for a ruling bound to no content.
   */
  readonly content: readonly string[] | null;
}

/** A table as the Markdown scanner reads it: header cells, and rows with their lines. */
export interface TableView {
  readonly headers: readonly string[];
  readonly rows: readonly { readonly cells: readonly string[]; readonly line: number }[];
}

/**
 * The longest brief whose rulings are looked for, in characters. Reading one
 * is this process's own work, which no limit on git's covers, and a hook that
 * reads past its own limit holds the write and cannot say what the brief
 * holds (limit.ts): a longer brief's rulings do not count, whatever it says,
 * and the reason names its length (ADR-0006, amended 2026-12-23).
 */
export const LONGEST = 1_000_000;

export type RulingProblem = { readonly line: number; readonly message: string };

/** A git object id, of SHA-1 or of SHA-256, in the lower-case hex git writes it in. */
const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/**
 * Whether a ruling's path is a pattern, which names no one file a content
 * can be bound to: it holds a character a glob reads.
 */
export function isPattern(path: string): boolean {
  return /[*?[\]{}()!]/.test(path);
}

/** Why a ruling's Content cannot be read, or `null` where it can. */
function contentProblem(id: string, paths: readonly string[], content: readonly string[]): string | null {
  const pattern = paths.find(isPattern);
  if (pattern !== undefined) return `ruling ${id} binds content to ${pattern}, a pattern; content is bound to files alone`;
  if (content.length !== paths.length) return `ruling ${id} holds ${content.length} object ids in Content for ${paths.length} in Paths; it holds one for each path, in their order`;
  const bad = content.find((object) => !OBJECT_ID.test(object));
  return bad === undefined ? null : `ruling ${id} holds "${bad}" in Content, which is no git object id`;
}

function normal(text: string): string {
  return text.replace(/[*_`]/g, '').trim().toLowerCase();
}

/**
 * Whether a brief has a line beside those `read` that a ruling to allow
 * something can stand on, under whatever heading: one with a `|` that says so,
 * read as a cell is. A line of another table can be taken for one, and no
 * such ruling is missed.
 */
export function mayAllow(text: string, read: ReadonlySet<number>): boolean {
  return splitLines(text).some((line, at) => !read.has(at + 1) && line.includes('|') && normal(line).includes('allow'));
}

/** A ruling's id as it is read from its cell, whatever wrote it: in capitals, with no mark of emphasis. */
export function readId(cell: string): string {
  return normal(cell).toUpperCase();
}

/**
 * What ends a line for an editor, beside the ends that git or the reader has.
 * The vertical tab is written by its number: Stryker makes \V of \v, which
 * `u` refuses, and no mutant of the file loads then.
 */
const EDITOR_END = /[\x0b\f\x1c-\x1e\x85\p{Zl}\p{Zp}]/u;

/**
 * An id as the rows of a brief are compared by it: from its first letter or
 * digit to its last. An id can begin and end with any other sign, and what
 * else stands in its cell, such as the end of a comment, is not told from
 * one.
 */
function bare(cell: string): string {
  const id = readId(cell);
  const start = id.search(/[\p{L}\p{N}]/u);
  let end = start;
  // mutation-equivalent next-line Regex `/[\p{L}\p{N}]+/gu` -> `/[\p{L}\p{N}]/gu`: the last run ends where its last character does
  for (const run of id.matchAll(/[\p{L}\p{N}]+/gu)) end = run.index + run[0].length;
  return id.slice(start, end);
}

/**
 * Every id a text holds as the whole of a cell, with the reader's number of
 * its line, once for each line an editor shows it on. Whether the reader
 * finds a table there is not asked. A mention in a longer cell, as in the
 * note of a ruling that replaces another, is none.
 *
 * A line is git's, which has a row whole. An editor or the reader can end it
 * before its first `|`, and the id alone is then no less one of a row.
 */
export function* idsOn(text: string): Generator<readonly [string, number]> {
  let line = 0;
  for (const written of text.split('\n')) {
    const isRow = written.includes('|');
    for (const part of (written.endsWith('\r') ? written.slice(0, -1) : written).split('\r')) {
      line += 1;
      if (!isRow) continue;
      for (const shown of part.split(EDITOR_END)) {
        for (const id of new Set(shown.split('|').map(bare))) if (id !== '') yield [id, line];
      }
    }
  }
}

/** The globs a paths cell names: backtick-quoted, or comma-separated. */
export function pathsOf(cell: string): string[] {
  const quoted = [...cell.matchAll(/`([^`]+)`/g)].map((match) => (match[1] as string).trim());
  if (quoted.length > 0) return quoted.filter((path) => path !== '');
  return cell
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part !== '');
}

/** What the tables of a brief's rulings section hold. */
export interface RulingsRead {
  readonly rulings: RulingRow[];
  readonly problems: RulingProblem[];
  /** The id of every row that has one, whether the row can be read or not. */
  readonly ids: Set<string>;
  /**
   * The ids that stand on more than one line, each with its lines. A signer
   * who names one can mean what stands on any of them, so none counts, not
   * even the first row, which is among `rulings` all the same (ADR-0006,
   * amended 2026-12-23).
   */
  readonly doubled: Map<string, readonly number[]>;
}

/** The first two lines of an id that stands on more than one, for a person to find both. */
export function standsOn([first, other]: readonly number[]): string {
  return first === other ? `stands twice on line ${first}` : `stands on lines ${first} and ${other}`;
}

/**
 * The lines each ruling's id stands on, given the id in each line that the
 * reader has as a row. The reader has the tables of one section alone, and a
 * person who signs sees the whole brief: a row in a comment, in a fence or
 * under another heading as well.
 */
function linesOf(rows: ReadonlyMap<number, string>, text: string): Map<string, number[]> {
  const lines = new Map<string, number[]>([...rows.values()].map((id) => [id, []]));
  const unseen = new Map(rows);
  for (const [id, line] of idsOn(text)) {
    lines.get(id)?.push(line);
    if (unseen.get(line) === id) unseen.delete(line);
  }
  // A row whose id the reader has and the text does not show stands there too.
  for (const [line, id] of unseen) lines.get(id)!.push(line);
  for (const on of lines.values()) on.sort((one, other) => one - other);
  return lines;
}

/**
 * The rulings in a brief's rulings section, from its tables. A table whose
 * header does not name the columns is not a rulings table; a row that cannot
 * be read is a problem to report, never a ruling. Given the text of the
 * brief, an id is looked for in the whole of it, and without it in the
 * tables alone.
 */
// mutation-equivalent next-line StringLiteral `''` -> `"Stryker was here!"`: a text with no `|` in it holds no id
export function readRulings(tables: readonly TableView[], text = ''): RulingsRead {
  const rulings: RulingRow[] = [];
  const problems: RulingProblem[] = [];
  const ids = new Set<string>();
  /** The id in each line that is a row, as the rows are compared by it. */
  const rows = new Map<number, string>();
  for (const table of tables) {
    const headers = table.headers.map(normal);
    const at = (...names: string[]): number => headers.findIndex((header) => names.includes(header));
    const idColumn = at('ruling', 'id');
    const pathsColumn = at('paths', 'path', 'files');
    const decisionColumn = at('decision');
    const noteColumn = at('note', 'notes', 'reason');
    const contentColumn = at('content');
    if (idColumn < 0 || pathsColumn < 0 || decisionColumn < 0) continue;
    for (const row of table.rows) {
      const id = readId(row.cells[idColumn] ?? '');
      const paths = pathsOf(row.cells[pathsColumn] ?? '');
      const decision = normal(row.cells[decisionColumn] ?? '');
      if (id === '') {
        problems.push({ line: row.line, message: 'a ruling row has no id' });
        continue;
      }
      if (![...idsOn(`|${id}|`)].some(([found]) => found === bare(id))) {
        problems.push({ line: row.line, message: `ruling ${id} has an id no other row can be compared with; give it one with a letter or a digit and no | in it` });
        continue;
      }
      // Asked before the row is read any further: a row that cannot be read
      // has its id all the same, for the person who sees the two.
      rows.set(row.line, bare(id));
      if (ids.has(id)) continue;
      ids.add(id);
      if (paths.length === 0) {
        problems.push({ line: row.line, message: `ruling ${id} names no path` });
        continue;
      }
      if (decision !== 'allow' && decision !== 'deny') {
        problems.push({ line: row.line, message: `ruling ${id} decides "${decision}"; a decision is allow or deny` });
        continue;
      }
      // A table without the column reads no cell for it, as one with an empty cell.
      const content = pathsOf(row.cells[contentColumn] ?? '');
      const problem = content.length === 0 ? null : contentProblem(id, paths, content);
      if (problem !== null) {
        problems.push({ line: row.line, message: problem });
        continue;
      }
      rulings.push({ id, paths, decision, note: (row.cells[noteColumn] ?? '').trim(), line: row.line, content: content.length === 0 ? null : content });
    }
  }
  const lines = linesOf(rows, text);
  for (const [id, [first, ...others]] of lines) {
    for (const line of others) problems.push({ line, message: `ruling ${id} ${standsOn([first!, line])}, so neither counts; give each a new id of its own` });
  }
  problems.sort((one, other) => one.line - other.line);
  const doubled = new Map([...ids].map((id): [string, readonly number[]] => [id, lines.get(bare(id))!]).filter(([, on]) => on.length > 1));
  return { rulings, problems, ids, doubled };
}

/**
 * The line of a commit's message that says a ruling. It is what `rule`
 * prints to commit with, and a signed commit is the one that wrote a ruling
 * where its message has it (ADR-0006, amended 2026-12-23).
 */
export function rulingLine(id: string, decision: string): string {
  return `ruling ${id}: ${decision}`;
}

/**
 * The rulings a commit's message names, each as {@link rulingLine} writes it
 * with its id as it is read. A line names one where it begins with it and
 * the decision is a whole word there, whatever follows. One that is indented
 * or quoted names none: `git merge --squash`, and a merge that lists what it
 * brings, write the subjects of other commits so. git can also write
 * another's words where a line begins, as it does with the message of an
 * annotated tag that is merged and of the commits a rebase squashes: what the
 * signer leaves in the message, the signer names (ADR-0006).
 *
 * A byte order mark before the first line is passed over, as an editor or a
 * shell writes one into the file a message is taken from.
 */
export function namedIn(message: string): Set<string> {
  const named = new Set<string>();
  for (const line of stripBom(message).split('\n')) {
    // mutation-equivalent next-line ArrayDeclaration `[]` -> `["Stryker was here"]`: the first place, where a match has its whole text, is passed over, so neither gives an id
    const [, id, decision] = /^ruling (\S|\S.*?\S): (allow|deny)(?![\p{L}\p{N}_-])/u.exec(line) ?? [];
    if (id !== undefined) named.add(rulingLine(readId(id), decision as string));
  }
  return named;
}

/**
 * Ids are numbered on from the highest below this. From 2 ** 53 on, a number
 * and the next can be the same, and one more than an id's would be its own.
 */
const COUNTED = 1_000_000_000;

/** What each id of a brief begins with, of an escalation or of a ruling, before its number. */
function stemOf(prefix: 'E' | 'R', brief: string): string {
  return `${prefix}-${brief}-`;
}

/**
 * Whether an id, as it is read, has the form `rule` gives one, which names the
 * brief it is of: `R-<brief>-<number>`.
 */
export function namesBrief(id: string): boolean {
  const stem = id.slice(0, id.lastIndexOf('-') + 1);
  return stem.startsWith('R-') && stem.length > 'R--'.length && /^\d+$/.test(id.slice(stem.length));
}

/**
 * Whether a ruling's id may be one of the brief `brief`. An id as `rule`
 * gives it names its brief, so it is of that one alone: a person who signs a
 * commit for one brief signs what else it holds, and `R-002-1` in the message
 * is no word on the row of that id in another. Where the brief's own id is
 * not known, no such id is of it. An id of any other form names no brief, and
 * may be of each (ADR-0006, amended 2026-12-23).
 */
export function idsOf(brief: string | null): (id: string) => boolean {
  // Read here, and not for each id that is asked about.
  const own = typeof brief === 'string' ? readId(stemOf('R', brief)) : null;
  return (id) => !namesBrief(id) || id.slice(0, id.lastIndexOf('-') + 1) === own;
}

/**
 * The next free escalation id for a brief, given the ids already taken. Both
 * are compared as `readRulings` reads an id, in capitals and without marks:
 * a brief named `auth` has `R-AUTH-1` taken when this writes `R-auth-2`, and
 * one named `my_brief` has `R-MYBRIEF-1`.
 */
export function nextId(prefix: 'E' | 'R', brief: string, taken: readonly string[]): string {
  let highest = 0;
  const stem = stemOf(prefix, brief);
  const read = readId(stem);
  const ids = new Set(taken.map(readId));
  for (const id of ids) {
    if (!id.startsWith(read)) continue;
    const n = Number(id.slice(read.length));
    // mutation-equivalent next-line EqualityOperator `n > highest` -> `n >= highest`: a number equal to the highest is the highest already
    if (Number.isInteger(n) && n > highest && n < COUNTED) highest = n;
  }
  while (ids.has(`${read}${highest + 1}`)) highest += 1;
  return `${stem}${highest + 1}`;
}

/** The memo a person reads to rule: what, why, the choices, and what each costs. */
export function renderMemo(request: EscalationRequest): string {
  const lines = [
    `# Escalation ${request.id}`,
    '',
    `Brief ${request.brief} (\`${request.briefFile}\`)${request.branch === null ? '' : ` on \`${request.branch}\``}${request.head === null ? '' : ` at \`${request.head.slice(0, 12)}\``}, raised ${request.created}.`,
    '',
    '## What the round needs to change',
    '',
    ...request.paths.map((path) => `- \`${path}\``),
    '',
    '## Why',
    '',
    request.reason.trim(),
    '',
  ];
  if (request.options.length > 0) {
    lines.push('## Options', '');
    // A choice whose cost was not given is written as the choice alone,
    // with no dash that leads nowhere.
    request.options.forEach((option, index) => lines.push(`${index + 1}. **${option.label}**${option.consequence === '' ? '' : ` - ${option.consequence}`}`));
    lines.push('');
  }
  if (request.recommendation !== null) lines.push('## The agent recommends', '', request.recommendation.trim(), '');
  lines.push(
    '## To rule',
    '',
    `Allow: \`spec-harness rule ${request.id} --allow --note "<what exactly is allowed>"\``,
    `Refuse: \`spec-harness rule ${request.id} --deny --note "<why>"\``,
    '',
    'Either writes a row into the brief\'s rulings table and prints the command that commits it signed. The ruling counts once that commit is signed with a key the base branch lists in its allowed signers and has the line `ruling <id>: <decision>` in its message; any other row allows nothing.',
    '',
  );
  return lines.join('\n');
}

/** A text as a cell of a table holds it. */
export function cell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
}

/** The table row a ruling writes, with the blobs it is bound to where it is. */
export function renderRow(id: string, paths: readonly string[], decision: 'allow' | 'deny', note: string, content: readonly string[] | null = null): string {
  const bound = content === null ? '' : ` ${content.map((object) => `\`${object}\``).join(', ')} |`;
  return `| ${id} | ${paths.map((path) => `\`${cell(path)}\``).join(', ')} | ${decision} | ${cell(note)} |${bound}`;
}

/** A line of a table with one more cell at its end, and a pipe before it where the line ends without one. */
function widened(line: string, text: string): string {
  const own = line.trimEnd();
  return own.endsWith('|') ? `${own} ${text} |` : `${own} | ${text}`;
}

/**
 * The brief with a ruling row added: under the rulings section's table when
 * there is one, or in a new section at the end. The row is put in where a
 * line ends, by the line table the reader's line numbers are read from, and
 * is ended as the line above it is; every other character is left as it
 * was, but for the two lines a `Content` column widens.
 *
 * `where` is what `sectionTables` says of the section. It was once two of its
 * fields, and a caller of the library that gives those alone still adds a
 * row that is bound to nothing.
 */
export function addRulingRow(
  text: string,
  section: string,
  row: string,
  where: { readonly tables?: readonly TableView[]; readonly headingLine: number | null; readonly tableLine?: number | null; readonly tableEndLine: number | null },
  bound = false,
): string {
  const index = createLineIndex(text);
  /** Where a line's ending ends, which is where the next line starts. */
  const past = (line: number): number => (line < index.lineCount ? index.lineStart(line + 1) : text.length);
  const endingOf = (line: number): string => text.slice(index.lineEnd(line), past(line));
  const below = (line: number, added: readonly string[]): string => {
    const ending = endingOf(line);
    if (ending !== '') return text.slice(0, past(line)) + added.map((one) => one + ending).join('') + text.slice(past(line));
    // Only the last line has no ending. What is added takes the one of the
    // line before it, and leaves the text without a final one; an empty text
    // has no line to follow, and is given one.
    const own = endingOf(line - 1) || '\n';
    return text === '' ? added.map((one) => one + own).join('') : text + added.map((one) => own + one).join('');
  };
  const header = bound ? ['| Ruling | Paths | Decision | Note | Content |', '| --- | --- | --- | --- | --- |'] : ['| Ruling | Paths | Decision | Note |', '| --- | --- | --- | --- |'];
  if (where.tableEndLine !== null) {
    const added = below(where.tableEndLine, [row]);
    // mutation-equivalent next-line OptionalChaining `where.tables?.at(-1)?.headers` -> `where.tables?.at(-1).headers`: the line a table ends on is given with the table
    if (!bound || where.tables?.at(-1)?.headers.some((name) => normal(name) === 'content')) return added;
    // A bound row is read by a column, which the table is given. The header
    // is where the reader says it is: a line of prose above it can hold a
    // pipe too. It and the delimiter, the next line, stand above the row, so
    // their offsets are the text's.
    const top = where.tableLine ?? null;
    if (top === null) throw new Error("a row that is bound to its content needs the line of its table's header, which sectionTables gives");
    return added.slice(0, index.lineStart(top)) + widened(index.lineText(top), 'Content') + endingOf(top) + widened(index.lineText(top + 1), '---') + added.slice(index.lineEnd(top + 1));
  }
  if (where.headingLine !== null) {
    // A line of prose right under the table would read as one more row.
    const prose = where.headingLine < index.lineCount && index.lineText(where.headingLine + 1).trim() !== '';
    return below(where.headingLine, ['', ...header, row, ...(prose ? [''] : [])]);
  }
  const gap = index.lineText(index.lineCount).trim() === '' ? [] : [''];
  return below(index.lineCount, [...gap, `## ${section}`, '', ...header, row]);
}

/**
 * The allowed-signers text that lists the signers two texts both list: the
 * base tip's lines, each kept where the merge base had it too, read without
 * the space around it, as a CRLF checkout or an editor leaves it. A signer
 * added to the base while the round ran is not yet one (ADR-0006).
 */
export function signersAtBoth(tip: string, start: string): string {
  const before = new Set(start.split('\n').map((line) => line.trim()));
  return tip
    .split('\n')
    .filter((line) => before.has(line.trim()))
    .join('\n');
}
