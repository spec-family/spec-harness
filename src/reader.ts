/**
 * The document reader, on spec-core's Markdown scanner: nothing inside code
 * or a comment is ever taken for a section, a table, a link or a probe.
 */

import type { Citation, DocumentReader, SectionTables, UnreadableFrontMatterLine } from './document.js';
import type { CodeBlock } from './probe.js';
import type { TableView } from './rulings.js';
import { findEntry, readFrontMatter, scanMarkdown, type FrontMatter, type MarkdownScan } from './vendor/spec-core/markdown/index.js';
import { splitLines } from './vendor/spec-core/text/index.js';

/**
 * A text without the colons and the spaces at its end, which are looked for
 * from there.
 */
function trimColons(text: string): string {
  let end = text.length;
  // mutation-equivalent next-line ConditionalExpression `end > 0` -> `true`: the character before the first is the empty text, which is neither a colon nor a space
  // mutation-equivalent next-line EqualityOperator `end > 0` -> `end >= 0`: the character before the first is the empty text, which is neither a colon nor a space
  while (end > 0 && /[:\s]/.test(text.charAt(end - 1))) end -= 1;
  return text.slice(0, end);
}

/** Section names compare without case, emphasis, a leading number or a trailing colon. */
export function sameSection(heading: string, name: string): boolean {
  // mutation-equivalent next-line Regex `/^\s*\d+[.)]?\s+/` -> `/^\s*\d+[.)]?\s/`: what is left of the spaces after the number is trimmed in the same line
  const normal = (text: string): string => trimColons(text.replace(/[*_`]/g, '').replace(/^\s*\d+[.)]?\s+/, '')).trim().toLowerCase();
  return normal(heading) === normal(name);
}

/**
 * The lines of closed YAML front matter spec-core's reader passes over, since
 * none is `key: value`, each with its reason. The reader reports a problem on
 * a line it read too - a key declared twice - and one on the opening line for
 * TOML front matter; neither is a line passed over, and only these are. A
 * byte-order mark, which the reader leaves out, sits on the opening line,
 * never one of these, so the text's own lines give each as written.
 */
function unreadLines(text: string, front: FrontMatter | null): UnreadableFrontMatterLine[] {
  if (front === null) return [];
  const read = new Set(front.entries.map((entry) => entry.line));
  const lines = splitLines(text);
  return front.problems
    .filter((problem) => problem.line > 0 && !read.has(problem.line))
    .map((problem) => ({ line: problem.line + 1, text: lines[problem.line] as string, reason: problem.message }));
}

// Copied from spec-guard's src/parser.ts, the same at every tag from v0.30.0
// to v0.37.0: the harness reads spec-guard through its command line alone
// (ADR-0002), so it keeps copies, and tests/guard-patterns.test.ts holds
// them to the patterns of the spec-guard installed beside it.
export const DIRECTIVE_RE = /<!--\s*@([a-zA-Z][\w-]*)([\s\S]*?)-->/g;
export const DIRECTIVE_SHAPE_RE = /<!--\s*@([a-zA-Z][\w-]*)/g;
export const ATTRIBUTE_RE = /([a-zA-Z][\w-]*)(?:\s*=\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|([^\s"'=<>`]+)))?/g;

/** A kind spec-guard runs as an assertion: it lowercases every kind before it asks. */
const asserts = (kind: string): boolean => kind.toLowerCase().startsWith('assert');

/**
 * The `@assert` openings of a document, as spec-guard finds them. It reads
 * directives in the text with code, raw HTML and front matter blanked, and
 * finds in the text as written each opening that blanked, which it records as
 * masked: so does this. One opening it does not count: one in a quoted value
 * of an enclosing `@assert` comment is the text that assertion is about, as
 * `pattern="<!-- @assert-count"` is, and spec-guard reads it as that value.
 */
function assertOpenings(text: string, scanned: MarkdownScan): number[] {
  const view = text.slice(0, scanned.bom) + scanned.masks.directives;
  const masked = [...text.matchAll(DIRECTIVE_SHAPE_RE)].filter((match) => asserts(match[1]!) && !view.startsWith('<!--', match.index)).map((match) => match.index);
  const valued = new Set<number>();
  for (const comment of view.matchAll(DIRECTIVE_RE)) {
    if (!asserts(comment[1]!)) continue;
    const body = comment[2]!;
    // The body ends where the comment's `-->` begins.
    const at = comment.index + comment[0].length - 3 - body.length;
    // A name or an unquoted value holds no `<`, so an opening in an attribute is in its quoted value.
    for (const attribute of body.matchAll(ATTRIBUTE_RE)) for (const inner of attribute[0].matchAll(DIRECTIVE_SHAPE_RE)) valued.add(at + attribute.index + inner.index);
  }
  const visible = [...view.matchAll(DIRECTIVE_SHAPE_RE)].filter((match) => asserts(match[1]!) && !valued.has(match.index)).map((match) => match.index);
  return [...masked, ...visible].sort((a, b) => a - b);
}

function scanOf(text: string, cache: { text: string; scan: MarkdownScan } | null): MarkdownScan {
  // The scan kept spares a scan of the same text and changes no answer, so
  // the mutant that never uses it is equivalent.
  return cache !== null && cache.text === text ? cache.scan : scanMarkdown(text);
}

export function createReader(): DocumentReader {
  // Commands read the same brief several times in a row; one scan serves them.
  // It spares a scan and changes no answer, so the mutant that keeps nothing
  // is equivalent.
  let last: { text: string; scan: MarkdownScan } | null = null;
  const scan = (text: string): MarkdownScan => {
    const result = scanOf(text, last);
    last = { text, scan: result };
    return result;
  };

  return {
    codeBlocks(text: string): CodeBlock[] {
      const scanned = scan(text);
      // No space is a match too, so there is one at the start of every line:
      // the match is never null, and the anchor is equivalent to its mutant.
      const spaces = (line: string): number => /^ */.exec(line)![0].length;
      return scanned.blocks
        .filter((block) => block.kind === 'fenced')
        .map((block) => {
          const first = block.line + 1;
          const last = block.closed ? block.endLine - 1 : block.endLine;
          // A fence in a block quote or a list item: its content is the code
          // without the quote markers and without the fence's own indent, as
          // CommonMark reads it, so a probe file is written as it was meant.
          const indent = spaces(scanned.lines[block.line - 1]?.content ?? '');
          const lines: string[] = [];
          for (let line = first; line <= last; line += 1) {
            const content = scanned.lines[line - 1]?.content ?? '';
            lines.push(content.slice(Math.min(indent, spaces(content))));
          }
          return { info: block.info, content: lines.join('\n'), line: block.line };
        });
    },

    sectionAt(text: string, line: number): string | null {
      let found: string | null = null;
      for (const heading of scan(text).headings) {
        if (heading.line > line) break;
        if (heading.level >= 2) found = heading.text;
      }
      return found;
    },

    sectionsAt(text: string, line: number): string[] {
      const open: { level: number; text: string }[] = [];
      for (const heading of scan(text).headings) {
        if (heading.line > line) break;
        if (heading.level < 2) continue;
        while (open.length > 0 && open[open.length - 1]!.level >= heading.level) open.pop();
        open.push({ level: heading.level, text: heading.text });
      }
      return open.map((section) => section.text);
    },

    sectionTables(text: string, section: string): SectionTables {
      const scanned = scan(text);
      const headings = scanned.headings;
      const index = headings.findIndex((heading) => heading.level >= 2 && sameSection(heading.text, section));
      if (index < 0) return { tables: [], headingLine: null, tableLine: null, tableEndLine: null };
      const heading = headings[index] as (typeof headings)[number];
      const next = headings.slice(index + 1).find((candidate) => candidate.level <= heading.level);
      const endLine = next === undefined ? scanned.index.lineCount + 1 : next.line;
      const tables = scanned.tables.filter((table) => table.line > heading.endLine && table.line < endLine);
      const views: TableView[] = tables.map((table) => ({
        headers: table.headers.map((cell) => cell.text),
        rows: table.rows.map((row) => ({ cells: row.cells.map((cell) => cell.text), line: row.line })),
      }));
      const lastTable = tables[tables.length - 1];
      return { tables: views, headingLine: heading.endLine, tableLine: lastTable?.line ?? null, tableEndLine: lastTable?.endLine ?? null };
    },

    citations(text: string): Citation[] {
      return scan(text)
        .links.filter((link) => !link.image && link.form !== 'autolink' && link.form !== 'definition')
        .map((link) => ({ target: link.target, line: link.line }));
    },

    assertOpenings(text: string): number[] {
      return assertOpenings(text, scan(text));
    },

    titleAndStatus(text: string): {
      title: string | null;
      status: string | null;
      unclosedFrontMatter: boolean;
      unreadableFrontMatter: UnreadableFrontMatterLine[];
    } {
      const scanned = scan(text);
      const title = scanned.headings.find((heading) => heading.level === 1)?.text ?? null;
      const front = readFrontMatter(text);
      let status: string | null = null;
      // The status is read under `status` alone: a key in another language,
      // such as `狀態`, is another key (ADR-0001).
      const entry = findEntry(front, 'status');
      if (entry !== undefined && entry.value.kind === 'scalar') status = entry.value.scalar.text || null;
      // TOML front matter gives no status, closed or not, so closing it would
      // change nothing the context packet shows; only YAML's is worth saying.
      return {
        title,
        status,
        unclosedFrontMatter: scanned.unclosedFrontMatter?.kind === 'yaml',
        unreadableFrontMatter: unreadLines(text, front),
      };
    },
  };
}
