/**
 * What spec-guard and spec-brief answer in JSON, besides the brief list
 * briefs.ts reads: a query's rules, a run's results and errors, and an
 * archive's plan. Each is checked for the fields the harness reads, with the
 * types it reads them as, and a document of another shape is an error that
 * names the tool and the field (ADR-0002): the command that asked stops with
 * exit 2, as for any sibling that printed something it cannot read, rather
 * than crash halfway through the document or count what it could not read as
 * clean. Fields the harness does not read are not checked, so a sibling may
 * add to its documents freely.
 */

import type { ArchiveReason } from './audit.js';
import { SiblingOutputError } from './briefs.js';

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Reads fields of one document, naming the tool, its command and the field in every refusal. */
function reader(printer: string) {
  const refuse = (where: string, expected: string): never => {
    throw new SiblingOutputError(`${printer} printed ${where} that is not ${expected}`);
  };
  return {
    object(value: unknown, where: string): Json {
      return isObject(value) ? value : refuse(where, 'an object');
    },
    /** A list that is absent is an empty one. */
    list(value: unknown, where: string): unknown[] {
      if (value === undefined) return [];
      return Array.isArray(value) ? (value as unknown[]) : refuse(where, 'a list');
    },
    /**
     * A list the document always writes, so that one absent is a document
     * of another shape, never an empty list: read as one, a run whose
     * unreadable directives moved to another field reads as one with none.
     */
    requiredList(value: unknown, where: string): unknown[] {
      if (value === undefined) throw new SiblingOutputError(`${printer} printed a document without ${where}`);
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

/** The rules in each of the results of `spec-guard query --json`, in order. */
export function readQueryRules(document: unknown): QueryRule[][] {
  const read = reader('spec-guard query');
  const top = read.object(document, 'a document');
  return read.list(top['results'], 'results').map((value, index) => {
    const result = read.object(value, `results[${index}]`);
    return read.list(result['rules'], `results[${index}].rules`).map((ruleValue, at) => {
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

/**
 * The spec patterns `spec-guard query --json` says matched no file, as
 * written. A document that says nothing of them names none: spec-guard has
 * written the field since 0.22.0, and only where there is such a pattern.
 */
export function readQueryUnmatched(document: unknown): string[] {
  const read = reader('spec-guard query');
  const top = read.object(document, 'a document');
  return read.list(top['unmatchedSpecs'], 'unmatchedSpecs').map((value, index) => read.text(value, `unmatchedSpecs[${index}]`));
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

/**
 * The versions of a run's document this harness reads, each with where it
 * lists the directives spec-guard could not read. spec-guard wrote
 * `formatVersion` 1 to 0.34, `schemaVersion` 1 beside it in 0.35.0, and
 * from 0.36.0 `schemaVersion` 2 alone, which moved them from `errors` to
 * `findings`. `results` is the same in both. Keyed by what the document
 * holds, so that a version written as text is no key.
 */
const GUARD_RUN_VERSIONS: ReadonlyMap<unknown, RunErrors> = new Map<unknown, RunErrors>([
  [1, versionOneErrors],
  [2, versionTwoErrors],
]);

/** A result spec-guard ran and found failed, as written, with where it is in the document. */
interface FailedResult {
  readonly result: Json;
  readonly where: string;
  readonly spec: Spec | undefined;
}

type RunErrors = (read: Reader, top: Json, failed: readonly FailedResult[]) => GuardError[];

/**
 * The results and the unreadable directives of a spec-guard run over briefs,
 * `--json`. The version decides where the unreadable ones are, and a
 * document of another version, or without the list its version writes, is
 * refused: read as no list, every unreadable directive would pass unseen.
 */
export function readGuardRun(document: unknown): { results: GuardResult[]; errors: GuardError[] } {
  const read = reader('spec-guard');
  const top = read.object(document, 'a document');
  // spec-guard before 0.35.0 wrote only `formatVersion`.
  const field = top['schemaVersion'] === undefined ? 'formatVersion' : 'schemaVersion';
  const version = top[field];
  const errorsOf = GUARD_RUN_VERSIONS.get(version);
  if (errorsOf === undefined) {
    const printed = version === undefined ? 'a run without schemaVersion' : `${field} ${JSON.stringify(version)}`;
    throw new SiblingOutputError(
      `spec-guard printed ${printed}; this spec-harness reads ${[...GUARD_RUN_VERSIONS.keys()].join(' and ')}: upgrade spec-harness, or pin spec-guard to a release this one reads`,
    );
  }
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
  return { results, errors: errorsOf(read, top, failed) };
}

type Reader = ReturnType<typeof reader>;

/** Where spec-guard placed a result or an error, by `file` and `line`. */
function placed(read: Reader, value: unknown, where: string): Spec | undefined {
  if (value === undefined) return undefined;
  const at = read.object(value, where);
  return { file: read.text(at['file'], `${where}.file`), line: read.number(at['line'], `${where}.line`) };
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
 * What `spec-brief archive --dry-run --format json` would refuse and warn
 * about. A document with no plan plans nothing to refuse. spec-brief gives a
 * reason without a hint where it has no next step, and the reason is carried
 * as it gave it: a field it left out is undefined, which JSON leaves out too.
 */
export function readArchivePlan(document: unknown): { blocking: ArchiveReason[]; warnings: ArchiveReason[] } {
  const read = reader('spec-brief archive');
  const top = read.object(document, 'a document');
  if (top['plan'] === undefined) return { blocking: [], warnings: [] };
  const plan = read.object(top['plan'], 'plan');
  const reasons = (key: 'blocking' | 'warnings'): ArchiveReason[] =>
    read.list(plan[key], `plan.${key}`).map((value, index) => {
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
  return { blocking: reasons('blocking'), warnings: reasons('warnings') };
}
