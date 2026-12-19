/**
 * The gate every document a sibling prints passes through, and the only
 * place one is parsed (ADR-0002, amended 2026-12-20): spec-guard's run over
 * the briefs and its query, spec-brief's archive plan and its list of the
 * briefs. Each is checked for who printed it, where every release read
 * writes that, then for a version this release knows, checked by type, then
 * for every list that version always writes, and read into typed values.
 * A document that fails any of them is an error that names the tool and
 * what it printed: the command that asked stops with exit 2, as for any
 * sibling that printed something it cannot read, rather than crash halfway
 * through the document or count what it could not read as clean. Fields the
 * harness does not read are not checked, so a sibling may add to its
 * documents freely.
 *
 * Nothing parsed leaves this module but the typed reading: a caller holds a
 * `ForeignAnswer`, and a field of sibling output it has not passed the
 * checks for is out of its reach.
 */

import type { ArchiveReason } from './audit.js';
import type { BriefInputs, InputDirectory, InputFile } from './briefs.js';
import type { SiblingRun } from './siblings.js';
import type { BriefProblem, BriefRow } from './types.js';
import { lineStarts, locate } from './vendor/spec-core/text/index.js';

export class SiblingOutputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SiblingOutputError';
  }
}

/** Where spec-guard places a directive. */
export interface Spec {
  readonly file: string;
  readonly line: number;
}

export interface QueryRule {
  readonly document: string;
  readonly line: number;
  readonly kind: string;
  readonly description: string;
  readonly reason: string | null;
  /** Absent from a document that says nothing of it, which is in force. */
  readonly inForce: boolean;
}

export interface GuardResult {
  readonly ok: boolean;
  readonly description: string;
  readonly message: string;
  readonly spec?: Spec | undefined;
}

export interface GuardError {
  readonly message: string;
  readonly raw: string;
  readonly spec?: Spec | undefined;
}

/** A directive spec-guard recorded and did not run, with why. */
export interface NotRun {
  readonly spec: Spec;
  /** The directive, `@<kind>`, as a finding names it. */
  readonly subject: string;
  readonly reason: string;
}

/** The line of an offset, in a text, as one release of spec-guard counts lines. */
export type LineCounter = (text: string) => (offset: number) => number;

/** What each document a sibling prints reads as, once it passed the gate. */
export interface Foreign {
  /** `spec-guard <files> --ignore-status --json`: its results, the directives it could not read, and what it recorded of the rest. */
  readonly 'guard run': {
    readonly results: readonly GuardResult[];
    readonly errors: readonly GuardError[];
    /** The directives it recorded and did not run. */
    readonly notRun: readonly NotRun[];
    /** Where it placed each entry that stands for an `@assert` opening it found: what an opening it recorded nothing for is told by. */
    readonly covering: readonly Spec[];
    /** Whether it records a comment never closed, as spec-guard does from 0.36.0. */
    readonly recordsNeverClosed: boolean;
    /** How it counted the lines it placed its entries on, so that an opening is placed on the line its entry is. */
    readonly lines: LineCounter;
  };
  /** `spec-guard query <paths> --json`: the spec files read, the patterns that matched none, and the rules of each result, in order. */
  readonly 'guard query': { readonly specFiles: readonly string[]; readonly unmatchedSpecs: readonly string[]; readonly results: readonly (readonly QueryRule[])[] };
  /** `spec-brief archive <id> --dry-run --format json`: what it would refuse and warn about. */
  readonly 'brief archive': { readonly blocking: readonly ArchiveReason[]; readonly warnings: readonly ArchiveReason[] };
  /** `spec-brief list --archived --format json`: the briefs, and what the answer was read from, or `null` where it is not to be given again. */
  readonly 'brief list': { readonly rows: readonly BriefRow[]; readonly inputs: BriefInputs | null };
}

export type ForeignKind = keyof Foreign;

/**
 * What a sibling printed, parsed and not yet read: its exit code and what it
 * said on stderr, which a caller checks first, and its document, read by
 * `read()` and refused there if it fails a check.
 */
export interface ForeignAnswer<K extends ForeignKind> {
  readonly code: number;
  readonly stderr: string;
  read(): Foreign[K];
}

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Reads fields of one document, naming the tool, its command and the field in every refusal. */
function reader(printer: string) {
  const refuse = (where: string, expected: string): never => {
    throw new SiblingOutputError(`${printer} printed ${where} that is not ${expected}`);
  };
  const absent = (where: string): never => {
    throw new SiblingOutputError(`${printer} printed a document without ${where}`);
  };
  const object = (value: unknown, where: string): Json => (isObject(value) ? value : refuse(where, 'an object'));
  return {
    object,
    /** An object the document always writes. */
    requiredObject(value: unknown, where: string): Json {
      return value === undefined ? absent(where) : object(value, where);
    },
    /**
     * A list the document always writes, so that one absent is a document
     * of another shape, never an empty list: read as one, a run whose
     * unreadable directives moved to another field reads as one with none.
     */
    requiredList(value: unknown, where: string): unknown[] {
      if (value === undefined) return absent(where);
      return Array.isArray(value) ? value : refuse(where, 'a list');
    },
    /**
     * A list a document may leave out, `undefined` where it does: what that
     * says is the caller's to decide, and to write beside the call.
     */
    optionalList(value: unknown, where: string): unknown[] | undefined {
      if (value === undefined) return undefined;
      return Array.isArray(value) ? value : refuse(where, 'a list');
    },
    text(value: unknown, where: string): string {
      return typeof value === 'string' ? value : refuse(where, 'text');
    },
    optionalText(value: unknown, where: string): string | undefined {
      return value === undefined ? undefined : typeof value === 'string' ? value : refuse(where, 'text');
    },
    number(value: unknown, where: string): number {
      return typeof value === 'number' ? value : refuse(where, 'a number');
    },
    optionalNumber(value: unknown, where: string): number | undefined {
      return value === undefined ? undefined : typeof value === 'number' ? value : refuse(where, 'a number');
    },
    flag(value: unknown, where: string): boolean {
      return typeof value === 'boolean' ? value : refuse(where, 'true or false');
    },
    refuse,
  };
}

type Reader = ReturnType<typeof reader>;

/** The fields a version is written in. */
type VersionField = 'formatVersion' | 'schemaVersion';

/** A document of one version read, once it is known to be of that version. */
type Reading<K extends ForeignKind> = (read: Reader, top: Json) => Foreign[K];

interface Kind<K extends ForeignKind> {
  /** The sibling that prints it. */
  readonly sibling: 'spec-guard' | 'spec-brief';
  /** The sibling and its command, as every refusal names them. */
  readonly printer: string;
  /** The document, as a refusal of one without a version names it. */
  readonly noun: string;
  /**
   * The `command` written beside `tool` in every document that writes
   * `schemaVersion`: spec-guard writes both wherever it writes that field,
   * from 0.35.0 (`envelope`, cli.ts), and neither beside `formatVersion`
   * alone; spec-brief writes them in every version read.
   */
  readonly command: string;
  /**
   * Each field a version is written in, oldest first, with the versions of
   * it read, each by its own reading. A document is read by the newest field
   * it writes. Keyed by number, so that a version written as text is no key.
   */
  readonly versions: ReadonlyMap<VersionField, ReadonlyMap<number, Reading<K>>>;
}

const KINDS: { readonly [K in ForeignKind]: Kind<K> } = {
  // spec-guard wrote `formatVersion` 1 to 0.34, `schemaVersion` 1 beside it
  // in 0.35.0, and from 0.36.0 `schemaVersion` 2 alone, which moved the
  // unreadable directives from `errors` to `findings` and records each
  // directive in `directives`. 0.35.0 counts lines as spec-core does, where
  // a lone `\r` ends one, and the releases before it at `\n` alone.
  'guard run': {
    sibling: 'spec-guard',
    printer: 'spec-guard',
    noun: 'a run',
    command: 'check',
    versions: new Map([
      ['formatVersion', new Map([[1, guardRun(versionOne(newlineLines))]])],
      [
        'schemaVersion',
        new Map([
          [1, guardRun(versionOne(documentLines))],
          [2, guardRun(versionTwo)],
        ]),
      ],
    ]),
  },
  'guard query': {
    sibling: 'spec-guard',
    printer: 'spec-guard query',
    noun: 'an answer',
    command: 'query',
    versions: new Map([
      ['formatVersion', new Map([[1, guardQuery]])],
      [
        'schemaVersion',
        new Map([
          [1, guardQuery],
          [2, guardQuery],
        ]),
      ],
    ]),
  },
  // Version 2 changed only `matrix`, which the harness never reads; 1, the
  // version of spec-brief 0.1.0, is no longer read.
  'brief archive': {
    sibling: 'spec-brief',
    printer: 'spec-brief archive',
    noun: 'a plan',
    command: 'archive',
    versions: new Map([
      [
        'schemaVersion',
        new Map([
          [2, archivePlan],
          [3, archivePlan],
        ]),
      ],
    ]),
  },
  'brief list': {
    sibling: 'spec-brief',
    printer: 'spec-brief list',
    noun: 'a list',
    command: 'list',
    versions: new Map([
      [
        'schemaVersion',
        new Map([
          [2, briefList],
          [3, briefList],
        ]),
      ],
    ]),
  },
};

/** The versions of a kind this release reads, as a refusal names them: `formatVersion 1`, `schemaVersion 2`. */
export function foreignVersions(kind: ForeignKind): readonly string[] {
  return [...KINDS[kind].versions].flatMap(([field, readings]) => [...readings.keys()].map((version) => `${field} ${version}`));
}

/**
 * What a sibling printed, parsed at once: text that is no JSON is refused
 * here, before a caller reads the exit code, as it was before the gate.
 * The checks wait for `read()`, so that a caller that reads an exit code
 * first says what it says of that code.
 */
export function readForeign<K extends ForeignKind>(kind: K, printed: SiblingRun): ForeignAnswer<K> {
  let document: unknown;
  try {
    document = JSON.parse(printed.stdout);
  } catch {
    const said = (printed.stderr.trim() || printed.stdout.trim()).split('\n').slice(0, 3).join(' ');
    throw new SiblingOutputError(`${KINDS[kind].sibling} exited ${printed.code} without JSON${said ? `: ${said}` : ''}`);
  }
  return { code: printed.code, stderr: printed.stderr, read: () => checked(kind, document) };
}

/** A document checked in the gate's order, and read: an object, from the sibling, of a version read, with the lists it writes. */
function checked<K extends ForeignKind>(kind: K, document: unknown): Foreign[K] {
  const { sibling, printer, noun, command, versions } = KINDS[kind];
  const read = reader(printer);
  const top = read.object(document, 'a document');
  const labels = foreignVersions(kind);
  const reads = `this spec-harness reads ${labels.slice(0, -1).join(', ')} and ${labels.at(-1)!}: upgrade spec-harness, or pin ${sibling} to a release this one reads`;
  const fields = [...versions.keys()];
  const field = fields.findLast((name) => top[name] !== undefined);
  if (field === undefined) throw new SiblingOutputError(`${printer} printed ${noun} without ${fields.toReversed().join(' or ')}; ${reads}`);
  // Who printed it is checked wherever every release writes it, before the
  // version: a document of another tool, or of another command, is said to
  // be one, not one of a version unknown. Unchecked, a check with no
  // assertions would read as a query with no rules.
  if (field === 'schemaVersion') {
    identity(printer, sibling, top, 'tool', sibling);
    identity(printer, sibling, top, 'command', command);
  }
  const version = top[field];
  // The type is checked before the version is looked up, and said apart:
  // a version written as text is no version, whatever number it spells.
  if (typeof version !== 'number') {
    throw new SiblingOutputError(`${printer} printed ${field} ${JSON.stringify(version)}${typeof version === 'string' ? ', text' : ''} where ${sibling} writes a number; ${reads}`);
  }
  const reading = versions.get(field)!.get(version);
  if (reading === undefined) throw new SiblingOutputError(`${printer} printed ${field} ${version}; ${reads}`);
  return reading(read, top);
}

/** Refuses a document that does not name the sibling, or the command, it was asked of. */
function identity(printer: string, sibling: string, top: Json, field: 'tool' | 'command', expected: string): void {
  const value = top[field];
  if (value === expected) return;
  const printed = value === undefined ? `no ${field}` : `${field} ${JSON.stringify(value)}`;
  throw new SiblingOutputError(`${printer} printed ${printed} where ${sibling} writes "${expected}"`);
}

/** The rules in each of the results of a query, in order. */
function readQueryRules(read: Reader, top: Json): QueryRule[][] {
  return read.requiredList(top['results'], 'results').map((value, index) => {
    const result = read.object(value, `results[${index}]`);
    return read.requiredList(result['rules'], `results[${index}].rules`).map((ruleValue, at) => {
      const where = `results[${index}].rules[${at}]`;
      const rule = read.object(ruleValue, where);
      const reason = rule['reason'];
      if (reason !== undefined && reason !== null && typeof reason !== 'string') read.refuse(`${where}.reason`, 'text or null');
      const inForce = rule['inForce'];
      return {
        document: read.text(rule['document'], `${where}.document`),
        line: read.number(rule['line'], `${where}.line`),
        kind: read.text(rule['kind'], `${where}.kind`),
        description: read.text(rule['description'], `${where}.description`),
        reason: typeof reason === 'string' ? reason : null,
        inForce: inForce === undefined ? true : read.flag(inForce, `${where}.inForce`),
      };
    });
  });
}

/** A query's answer: the spec files read, the spec patterns that matched no file, as written, and the rules of each result. */
function guardQuery(read: Reader, top: Json): Foreign['guard query'] {
  const texts = (values: readonly unknown[], where: string): string[] => values.map((value, index) => read.text(value, `${where}[${index}]`));
  return {
    specFiles: texts(read.requiredList(top['specFiles'], 'specFiles'), 'specFiles'),
    // The one absent list read as empty: spec-guard writes the patterns that
    // matched no file only where one did, "Absent when each matched one"
    // (query.ts, since 0.30.0).
    unmatchedSpecs: texts(read.optionalList(top['unmatchedSpecs'], 'unmatchedSpecs') ?? [], 'unmatchedSpecs'),
    results: readQueryRules(read, top),
  };
}

/** A result spec-guard ran and found failed, as written, with where it is in the document. */
interface FailedResult {
  readonly result: Json;
  readonly where: string;
  readonly spec: Spec | undefined;
}

/**
 * What a version of the run says beyond its results: which directives it
 * could not read, which it did not run, which entries stand for an
 * `@assert` opening, whether it records a comment never closed, and how it
 * counts lines. Every field is the version's to say, so a version added
 * must say how its lines are counted.
 */
type RunReading = (read: Reader, top: Json, results: readonly GuardResult[], failed: readonly FailedResult[]) => Omit<Foreign['guard run'], 'results'>;

/**
 * The results of a spec-guard run over briefs, and what its version says of
 * the rest. A document without a list its version writes is refused: read
 * as no list, every unreadable directive, or every one not run, would pass
 * unseen.
 */
function guardRun(rest: RunReading): Reading<'guard run'> {
  return (read, top) => {
    const failed: FailedResult[] = [];
    const results = read.requiredList(top['results'], 'results').map((value, index) => {
      const where = `results[${index}]`;
      const result = read.object(value, where);
      const entry = {
        ok: read.flag(result['ok'], `${where}.ok`),
        description: read.text(result['description'], `${where}.description`),
        message: read.text(result['message'], `${where}.message`),
        spec: placed(read, result['spec'], `${where}.spec`),
      };
      if (!entry.ok) failed.push({ result, where, spec: entry.spec });
      return entry;
    });
    return { results, ...rest(read, top, results, failed) };
  };
}

/** Where spec-guard placed a result or an error, by `file` and `line`, if it did. */
function placed(read: Reader, value: unknown, where: string): Spec | undefined {
  if (value === undefined) return undefined;
  return place(read, value, where);
}

/** Where spec-guard placed what it always places, by `file` and `line`. */
function place(read: Reader, value: unknown, where: string): Spec {
  const at = read.requiredObject(value, where);
  return { file: read.text(at['file'], `${where}.file`), line: read.number(at['line'], `${where}.line`) };
}

/** The places of the entries that are placed: one placed nowhere stands for no opening. */
function places(entries: readonly { readonly spec?: Spec | undefined }[]): Spec[] {
  return entries.flatMap((entry) => (entry.spec === undefined ? [] : [entry.spec]));
}

/** Lines ended at `\n` alone, as spec-guard counted them before 0.35.0 (text.ts, `lineStarts`): a lone `\r` ends none. */
function newlineLines(text: string): (offset: number) => number {
  return (offset) => text.slice(0, offset).split('\n').length;
}

/** Lines ended at `\n`, `\r\n` and a lone `\r`, by spec-core's own table, as spec-guard counts them from 0.35.0 (parser.ts, `documentLineStarts`). */
function documentLines(text: string): (offset: number) => number {
  const starts = lineStarts(text);
  return (offset) => locate(starts, offset).line;
}

/**
 * A run of `formatVersion` or `schemaVersion` 1: its unreadable directives in
 * `errors`, and in `maskedDirectives` the `@assert` comments it found in
 * code, raw HTML or front matter, each not run. It records nothing of a
 * comment never closed, and every entry stands for an `@assert` opening:
 * every kind it runs is one, and it lists no other there.
 */
function versionOne(lines: LineCounter): RunReading {
  return (read, top, results) => {
    const errors = versionOneErrors(read, top);
    const notRun = read.requiredList(top['maskedDirectives'], 'maskedDirectives').map((value, index) => {
      const where = `maskedDirectives[${index}]`;
      const masked = read.object(value, where);
      // Worded as spec-guard 0.36.0 words the same directive, so a brief reads alike on both.
      return { spec: place(read, masked['spec'], `${where}.spec`), subject: '@assert', reason: `inside ${read.text(masked['inside'], `${where}.inside`)}` };
    });
    return { errors, notRun, covering: [...places(results), ...places(errors), ...notRun.map((entry) => entry.spec)], recordsNeverClosed: false, lines };
  };
}

/** The unreadable directives of a run of `schemaVersion` 1: `errors`, each placed by `spec` where spec-guard places it. */
function versionOneErrors(read: Reader, top: Json): GuardError[] {
  return read.requiredList(top['errors'], 'errors').map((value, index) => {
    const where = `errors[${index}]`;
    const error = read.object(value, where);
    return {
      message: read.text(error['message'], `${where}.message`),
      raw: read.optionalText(error['raw'], `${where}.raw`) ?? '',
      spec: placed(read, error['spec'], `${where}.spec`),
    };
  });
}

/**
 * The unreadable directives of a run of `schemaVersion` 2, from `findings`,
 * where spec-guard lists every defect of the run, the failed results among
 * them. `results` cannot say which directive went unread, so every finding
 * is accounted for, and one that is not counts as unreadable: a finding of
 * the rule `invalid-directive` is one; a finding that restates a failed
 * result, its rule the result's `kind` at the result's `file` and `line`,
 * is that failure, one finding for each; any other error is unreadable
 * under its own rule, so that a rule spec-guard renames or adds is never
 * read as a run with nothing unread. A warning or a note fails nothing in
 * spec-guard's own run, and fails nothing here.
 */
function versionTwoErrors(read: Reader, top: Json, failed: readonly FailedResult[]): GuardError[] {
  const unclaimed = failed.map(({ result, where, spec }) => ({
    kind: read.text(result['kind'], `${where}.kind`),
    spec: spec ?? read.refuse(`${where}.spec`, 'an object'),
  }));
  return read.requiredList(top['findings'], 'findings').flatMap((value, index) => {
    const where = `findings[${index}]`;
    const finding = read.object(value, where);
    const rule = read.text(finding['rule'], `${where}.rule`);
    const severity = read.text(finding['severity'], `${where}.severity`);
    if (!SEVERITIES.includes(severity)) read.refuse(`${where}.severity`, `one of ${SEVERITIES.join(', ')}`);
    const message = read.text(finding['message'], `${where}.message`);
    const spec = { file: read.text(finding['file'], `${where}.file`), line: read.number(finding['line'], `${where}.line`) };
    const raw = read.optionalText(finding['raw'], `${where}.raw`) ?? '';
    if (rule === 'invalid-directive') return [{ message, raw, spec }];
    const restated = unclaimed.findIndex((entry) => entry.kind === rule && entry.spec.file === spec.file && entry.spec.line === spec.line);
    if (restated !== -1) {
      unclaimed.splice(restated, 1);
      return [];
    }
    return severity === 'error' ? [{ message: `${rule}: ${message}`, raw, spec }] : [];
  });
}

const SEVERITIES: readonly string[] = ['error', 'warning', 'note'];

/**
 * A run of `schemaVersion` 2: its unreadable directives in `findings`, and
 * in `directives` one record of each `@assert` comment it found, closed,
 * hidden in code or the first never closed. Those records alone stand for
 * the openings: `results` beside them would count a directive that ran
 * twice, and cover a second opening on its line that nothing recorded.
 */
function versionTwo(read: Reader, top: Json, _results: readonly GuardResult[], failed: readonly FailedResult[]): Omit<Foreign['guard run'], 'results'> {
  const errors = versionTwoErrors(read, top, failed);
  const covering: Spec[] = [];
  const notRun = read.requiredList(top['directives'], 'directives').flatMap((value, index) => {
    const where = `directives[${index}]`;
    const directive = read.object(value, where);
    const spec = place(read, directive['spec'], `${where}.spec`);
    const subject = `@${read.text(directive['kind'], `${where}.kind`)}`;
    covering.push(spec);
    const reason = notRunReason(read, directive, where);
    return reason === undefined ? [] : [{ spec, subject, reason }];
  });
  return { errors, notRun, covering, recordsNeverClosed: true, lines: documentLines };
}

/**
 * Why a directive of a run of `schemaVersion` 2 was not run, or `undefined`
 * for one that was, or that could not be read, which `errors` holds. An
 * outcome this release does not know is never read as run.
 */
function notRunReason(read: Reader, directive: Json, where: string): string | undefined {
  const outcome = directive['outcome'];
  if (typeof outcome !== 'string') return 'spec-guard gave no outcome';
  if (ACCOUNTED.includes(outcome)) return undefined;
  if (outcome === 'not-run') return read.text(directive['reason'], `${where}.reason`);
  return `spec-guard gave the outcome "${outcome}"`;
}

/** The outcomes another list accounts for: `results` for those run, `errors` for one that could not be read. */
const ACCOUNTED: readonly string[] = ['passed', 'failed', 'invalid'];

/**
 * What an archive would refuse and warn about. spec-brief writes the plan,
 * both of its lists and whether it refuses, in every version read, so a
 * document without one is of another shape, never a plan that refuses
 * nothing. spec-brief gives a reason without a hint where it has no next
 * step, and the reason is carried as it gave it: a field it left out is
 * undefined, which JSON leaves out too.
 */
function archivePlan(read: Reader, top: Json): Foreign['brief archive'] {
  const plan = read.requiredObject(top['plan'], 'plan');
  const reasons = (key: 'blocking' | 'warnings'): ArchiveReason[] =>
    read.requiredList(plan[key], `plan.${key}`).map((value, index) => {
      const where = `plan.${key}[${index}]`;
      const reason = read.object(value, where);
      const severity = read.text(reason['severity'], `${where}.severity`);
      if (!SEVERITIES.includes(severity)) read.refuse(`${where}.severity`, 'error, warning or note');
      const hint = read.optionalText(reason['hint'], `${where}.hint`);
      const file = read.optionalText(reason['file'], `${where}.file`);
      const line = read.optionalNumber(reason['line'], `${where}.line`);
      const path = read.optionalText(reason['path'], `${where}.path`);
      const carried = {
        rule: read.text(reason['rule'], `${where}.rule`),
        severity: severity as ArchiveReason['severity'],
        message: read.text(reason['message'], `${where}.message`),
        hint,
        file,
        line,
        path,
      };
      return carried as ArchiveReason;
    });
  const blocking = reasons('blocking');
  const warnings = reasons('warnings');
  // spec-brief refuses exactly where a reason blocks the archive
  // (`refused: plan.blocking.length > 0`, report.ts, 0.2.0 to 0.17.0). A
  // plan that says otherwise contradicts itself, and read by its list alone,
  // one spec-brief refused would read as one it allows.
  const refused = blocking.length > 0;
  if (read.flag(plan['refused'], 'plan.refused') !== refused) read.refuse('plan.refused', `${refused}, with ${blocking.length} reason(s) in plan.blocking`);
  return { blocking, warnings };
}

/** The briefs spec-brief lists, and what its answer was read from. */
function briefList(read: Reader, top: Json): Foreign['brief list'] {
  const rows = read.requiredList(top['briefs'], 'briefs').map((value, index) => briefRow(read, value, `briefs[${index}]`));
  return { rows, inputs: inputsOf(top['inputs']) };
}

function briefRow(read: Reader, value: unknown, where: string): BriefRow {
  const row = read.object(value, where);
  const file = read.text(row['file'], `${where}.file`);
  const problems = problemsOf(read, row['problems'], `${where}.problems`);
  // spec-brief lists a brief whose id it cannot read, with `id: null`. A
  // branch may name that brief, so the list is refused whole: read without
  // the row, a brief found would be one unknown.
  if (row['id'] === null) {
    const why = problems === undefined ? '' : problems.map((problem) => problem.message).join('; ');
    throw new SiblingOutputError(`spec-brief cannot read the id of ${file}${why === '' ? '' : `: ${why}`}; fix it, so the harness can tell which brief it is`);
  }
  const phase = row['phase'];
  const tasks = row['tasks'];
  const wave = row['wave'];
  const texts = (key: 'dependsOn' | 'affectedFiles' | 'protectedFiles' | 'waitingOn'): string[] =>
    read.requiredList(row[key], `${where}.${key}`).map((item, index) => read.text(item, `${where}.${key}[${index}]`));
  const nullable = (key: 'title' | 'status' | 'type'): string | null => {
    const text = row[key];
    return text === null || text === undefined ? null : read.text(text, `${where}.${key}`);
  };
  return {
    id: read.text(row['id'], `${where}.id`),
    file,
    title: nullable('title'),
    phase: phase === 'live' || phase === 'archived' ? phase : read.refuse(`${where}.phase`, '"live" or "archived"'),
    status: nullable('status'),
    type: nullable('type'),
    wave: typeof wave === 'number' ? wave : null,
    dependsOn: texts('dependsOn'),
    affectedFiles: texts('affectedFiles'),
    protectedFiles: texts('protectedFiles'),
    tasks: {
      total: isObject(tasks) && typeof tasks['total'] === 'number' ? tasks['total'] : 0,
      checked: isObject(tasks) && typeof tasks['checked'] === 'number' ? tasks['checked'] : 0,
    },
    ready: row['ready'] === true,
    waitingOn: texts('waitingOn'),
    ...(problems === undefined ? {} : { problems }),
  };
}

/**
 * What a row says spec-brief could not read of the brief, none where it read
 * the whole. A row without the list is one of a spec-brief older than
 * 0.15.0 that `tools` names, whose version is not checked: it cannot say,
 * and is not read as saying none (types.ts, versions.ts PROBLEMS_SINCE).
 */
function problemsOf(read: Reader, value: unknown, where: string): BriefProblem[] | undefined {
  return read.optionalList(value, where)?.map((item, index) => {
    const at = `${where}[${index}]`;
    const problem = read.object(item, at);
    const field = problem['field'];
    return {
      rule: read.text(problem['rule'], `${at}.rule`),
      field: field === null ? null : read.text(field, `${at}.field`),
      line: read.number(problem['line'], `${at}.line`),
      message: read.text(problem['message'], `${at}.message`),
    };
  });
}

const DIGEST = /^[0-9a-f]{64}$/;

function inputPath(value: unknown): value is string {
  return typeof value === 'string' && value !== '';
}

function digestOf(value: unknown): string | null | undefined {
  return value === null || (typeof value === 'string' && DIGEST.test(value)) ? value : undefined;
}

function inputFiles(value: unknown): InputFile[] | null {
  if (!Array.isArray(value)) return null;
  const files: InputFile[] = [];
  for (const item of value) {
    if (!isObject(item) || !inputPath(item['path'])) return null;
    const sha256 = digestOf(item['sha256']);
    if (sha256 === undefined) return null;
    files.push({ path: item['path'], sha256 });
  }
  return files;
}

function inputDirectories(value: unknown): InputDirectory[] | null {
  if (!Array.isArray(value)) return null;
  const directories: InputDirectory[] = [];
  for (const item of value) {
    if (!isObject(item) || !inputPath(item['path'])) return null;
    const entries = item['entries'];
    // A name listed twice is a list that is not of one directory's files.
    if (entries !== null && (!Array.isArray(entries) || !entries.every((entry) => typeof entry === 'string') || new Set(entries).size !== entries.length)) return null;
    directories.push({ path: item['path'], entries });
  }
  return directories;
}

/**
 * What a list says its answer was read from, where it may be given again;
 * `null` where it lists nothing, where `keep` is anything but `true`, where
 * it names nothing, and where anything on it is in a form not read here.
 * Each is a doubt, and a doubt starts spec-brief as before (ADR-0002). The
 * rows are read whatever this answers: a list of inputs this cannot read
 * keeps an answer from being given again, and changes nothing of it.
 */
function inputsOf(inputs: unknown): BriefInputs | null {
  if (!isObject(inputs) || inputs['keep'] !== true || typeof inputs['tool'] !== 'string') return null;
  const files = inputFiles(inputs['files']);
  const directories = inputDirectories(inputs['directories']);
  const git = inputs['git'];
  let asked: BriefInputs['git'];
  if (git === null) {
    asked = null;
  } else {
    if (!isObject(git)) return null;
    const index = digestOf(git['index']);
    const ignores = inputFiles(git['ignores']);
    if (index === undefined || ignores === null) return null;
    asked = { index, ignores };
  }
  // A list that names nothing is an answer that cannot be told from one that
  // was read from nowhere.
  if (files === null || directories === null || files.length + directories.length === 0) return null;
  return { tool: inputs['tool'], files, directories, git: asked };
}
