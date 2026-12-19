import { describe, expect, it } from 'vitest';

import { readArchivePlan, readGuardRun, readQueryRules, readQueryUnmatched } from '../../src/answers.js';
import { SiblingOutputError } from '../../src/briefs.js';

/** The message a reader refuses a document with, which the command prints before exiting 2. */
function refusal(read: () => unknown): string {
  try {
    read();
  } catch (error) {
    expect(error).toBeInstanceOf(SiblingOutputError);
    return (error as Error).message;
  }
  throw new Error('the document was read');
}

describe('spec-guard query', () => {
  const rule = (extra: Record<string, unknown> = {}) => ({ document: 'docs/adr/0001.md', line: 5, kind: 'assert-absence', description: 'd', ...extra });

  it('reads each result\'s rules, a missing list as an empty one, a missing reason as none and a missing inForce as in force', () => {
    const document = {
      results: [{ path: 'src', rules: [rule({ reason: 'gone', inForce: false, bounds: { max: 0 } }), rule({ reason: null }), rule()] }, { path: 'lib' }],
    };
    expect(readQueryRules(document)).toEqual([
      [
        { document: 'docs/adr/0001.md', line: 5, kind: 'assert-absence', description: 'd', reason: 'gone', inForce: false },
        { document: 'docs/adr/0001.md', line: 5, kind: 'assert-absence', description: 'd', reason: null, inForce: true },
        { document: 'docs/adr/0001.md', line: 5, kind: 'assert-absence', description: 'd', reason: null, inForce: true },
      ],
      [],
    ]);
    expect(readQueryRules({ formatVersion: 1 })).toEqual([]);
  });

  it('refuses a document of another shape, naming the field', () => {
    const query = (document: unknown) => refusal(() => readQueryRules(document));
    for (const document of [null, 5, [], 'x']) expect(query(document)).toBe('spec-guard query printed a document that is not an object');
    expect(query({ results: 5 })).toBe('spec-guard query printed results that is not a list');
    expect(query({ results: ['src'] })).toBe('spec-guard query printed results[0] that is not an object');
    expect(query({ results: [{ rules: {} }] })).toBe('spec-guard query printed results[0].rules that is not a list');
    expect(query({ results: [{}, { rules: [rule(), 7] }] })).toBe('spec-guard query printed results[1].rules[1] that is not an object');
    const field = (extra: Record<string, unknown>) => query({ results: [{ rules: [rule(extra)] }] });
    expect(field({ document: undefined })).toBe('spec-guard query printed results[0].rules[0].document that is not text');
    expect(field({ line: '5' })).toBe('spec-guard query printed results[0].rules[0].line that is not a number');
    expect(field({ kind: 3 })).toBe('spec-guard query printed results[0].rules[0].kind that is not text');
    expect(field({ description: null })).toBe('spec-guard query printed results[0].rules[0].description that is not text');
    expect(field({ reason: 5 })).toBe('spec-guard query printed results[0].rules[0].reason that is not text or null');
    expect(field({ inForce: 'yes' })).toBe('spec-guard query printed results[0].rules[0].inForce that is not true or false');
  });

  it('reads the spec patterns that matched no file, and none from a document that says nothing of them', () => {
    expect(readQueryUnmatched({ specFiles: ['docs/a.md'], unmatchedSpecs: ['rfcs/*.md', 'notes/**/*.md'], results: [] })).toEqual(['rfcs/*.md', 'notes/**/*.md']);
    // As every release before 0.22.0 writes it, and 0.22.0 where each pattern matched.
    expect(readQueryUnmatched({ specFiles: ['docs/a.md'], results: [] })).toEqual([]);
    expect(readQueryUnmatched({ unmatchedSpecs: [] })).toEqual([]);
  });

  it('refuses patterns of another shape, naming the field', () => {
    const unmatched = (document: unknown) => refusal(() => readQueryUnmatched(document));
    for (const document of [null, 5, [], 'x']) expect(unmatched(document)).toBe('spec-guard query printed a document that is not an object');
    expect(unmatched({ unmatchedSpecs: 'rfcs/*.md' })).toBe('spec-guard query printed unmatchedSpecs that is not a list');
    expect(unmatched({ unmatchedSpecs: ['rfcs/*.md', 5] })).toBe('spec-guard query printed unmatchedSpecs[1] that is not text');
  });
});

describe('a spec-guard run', () => {
  const result = (extra: Record<string, unknown> = {}) => ({ ok: false, description: 'd', message: 'm', kind: 'assert-absence', ...extra });
  const results = [result({ spec: { file: 'briefs/001.md', line: 22, column: 1 } }), result({ ok: true })];
  const read = {
    results: [
      { ok: false, description: 'd', message: 'm', spec: { file: 'briefs/001.md', line: 22 } },
      { ok: true, description: 'd', message: 'm', spec: undefined },
    ],
  };
  const invalid = (extra: Record<string, unknown> = {}) => ({ rule: 'invalid-directive', severity: 'error', message: 'e', hint: 'h', file: 'briefs/001.md', line: 3, column: 1, ...extra });
  const failure = (extra: Record<string, unknown> = {}) => ({ rule: 'assert-absence', severity: 'error', message: 'd: m', hint: 'h', file: 'briefs/001.md', line: 22, column: 1, ...extra });

  it('reads the results and the errors of schemaVersion 1, where each is placed if anywhere, and a missing raw as empty', () => {
    const errors = [{ message: 'e', raw: '<!-- x -->', spec: { file: 'briefs/001.md', line: 3 } }, { message: 'nowhere' }];
    const expected = {
      ...read,
      errors: [
        { message: 'e', raw: '<!-- x -->', spec: { file: 'briefs/001.md', line: 3 } },
        { message: 'nowhere', raw: '', spec: undefined },
      ],
    };
    // spec-guard 0.35.0 writes both, and before it formatVersion alone.
    expect(readGuardRun({ schemaVersion: 1, formatVersion: 1, results, errors })).toEqual(expected);
    expect(readGuardRun({ formatVersion: 1, results, errors })).toEqual(expected);
    expect(readGuardRun({ schemaVersion: 1, results: [], errors: [] })).toEqual({ results: [], errors: [] });
  });

  it('reads the unreadable directives of schemaVersion 2 from the invalid-directive findings, and a failed result\'s finding as that failure', () => {
    const findings = [failure(), invalid({ raw: '<!-- x -->' }), invalid({ message: 'unwritten', file: 'docs/adr/0003.md', line: 9 })];
    expect(readGuardRun({ schemaVersion: 2, results, findings })).toEqual({
      ...read,
      errors: [
        { message: 'e', raw: '<!-- x -->', spec: { file: 'briefs/001.md', line: 3 } },
        { message: 'unwritten', raw: '', spec: { file: 'docs/adr/0003.md', line: 9 } },
      ],
    });
    // A failed assertion is read from results, never twice from its finding.
    expect(readGuardRun({ schemaVersion: 2, results, findings: [failure()] }).errors).toEqual([]);
    // Unreadable whatever its severity: the rule says so.
    expect(readGuardRun({ schemaVersion: 2, results: [], findings: [invalid({ severity: 'note' })] }).errors).toEqual([
      { message: 'e', raw: '', spec: { file: 'briefs/001.md', line: 3 } },
    ]);
    // schemaVersion decides: a formatVersion left beside it names nothing.
    expect(readGuardRun({ schemaVersion: 2, formatVersion: 1, results: [], findings: [invalid()] }).errors).toHaveLength(1);
  });

  it('counts an error finding that restates no failed result as unreadable, under its rule, so that a rule spec-guard renames or adds never reads as none', () => {
    const errors = (document: Record<string, unknown>) => readGuardRun({ schemaVersion: 2, ...document }).errors;
    const at = (line: number, file = 'briefs/001.md') => ({ file, line });
    expect(errors({ results: [], findings: [invalid({ rule: 'unreadable-directive', raw: '<!-- x -->' })] })).toEqual([
      { message: 'unreadable-directive: e', raw: '<!-- x -->', spec: at(3) },
    ]);
    expect(errors({ results: [], findings: [failure()] })).toEqual([{ message: 'assert-absence: d: m', raw: '', spec: at(22) }]);
    expect(errors({ results, findings: [failure({ rule: 'assert-presence' })] })).toEqual([{ message: 'assert-presence: d: m', raw: '', spec: at(22) }]);
    expect(errors({ results, findings: [failure({ file: 'briefs/002.md' })] })).toEqual([{ message: 'assert-absence: d: m', raw: '', spec: at(22, 'briefs/002.md') }]);
    expect(errors({ results, findings: [failure({ line: 23 })] })).toEqual([{ message: 'assert-absence: d: m', raw: '', spec: at(23) }]);
    // One finding restates one failed result; a second is not that failure.
    expect(errors({ results, findings: [failure(), failure()] })).toEqual([{ message: 'assert-absence: d: m', raw: '', spec: at(22) }]);
    // A result that passed is no failure for a finding to restate.
    expect(errors({ results: [result({ ok: true, spec: at(22) })], findings: [failure()] })).toHaveLength(1);
    // A warning or a note fails nothing in spec-guard's run.
    expect(errors({ results: [], findings: [failure({ severity: 'warning' }), failure({ severity: 'note' })] })).toEqual([]);
  });

  it('refuses a document of another version, naming the field and the version it printed, the ones it reads and what to do', () => {
    const run = (document: unknown) => refusal(() => readGuardRun(document));
    const next = '; this spec-harness reads 1 and 2: upgrade spec-harness, or pin spec-guard to a release this one reads';
    expect(run({ schemaVersion: 3, results: [], findings: [] })).toBe(`spec-guard printed schemaVersion 3${next}`);
    expect(run({ schemaVersion: 0, results: [], errors: [] })).toBe(`spec-guard printed schemaVersion 0${next}`);
    expect(run({ schemaVersion: '2', results: [], findings: [] })).toBe(`spec-guard printed schemaVersion "2"${next}`);
    expect(run({ schemaVersion: null, formatVersion: 1, results: [], errors: [] })).toBe(`spec-guard printed schemaVersion null${next}`);
    expect(run({ formatVersion: 3, results: [], errors: [] })).toBe(`spec-guard printed formatVersion 3${next}`);
    expect(run({ results: [], errors: [] })).toBe(`spec-guard printed a run without schemaVersion${next}`);
    expect(run({})).toBe(`spec-guard printed a run without schemaVersion${next}`);
  });

  it('refuses a document without the lists its version writes, rather than read one as empty', () => {
    const run = (document: unknown) => refusal(() => readGuardRun(document));
    // spec-guard 0.36.0 moved errors to findings: a reader of the old field would see none.
    expect(run({ schemaVersion: 2, results: [], errors: [] })).toBe('spec-guard printed a document without findings');
    expect(run({ schemaVersion: 2, results: [] })).toBe('spec-guard printed a document without findings');
    expect(run({ schemaVersion: 1, results: [], findings: [] })).toBe('spec-guard printed a document without errors');
    expect(run({ schemaVersion: 1, errors: [] })).toBe('spec-guard printed a document without results');
    expect(run({ schemaVersion: 2, findings: [] })).toBe('spec-guard printed a document without results');
  });

  it('refuses a document of another shape, naming the field', () => {
    const run = (document: unknown) => refusal(() => readGuardRun(document));
    const one = (extra: Record<string, unknown>) => ({ schemaVersion: 1, results: [], errors: [], ...extra });
    const two = (extra: Record<string, unknown>) => ({ schemaVersion: 2, results: [], findings: [], ...extra });
    expect(run(null)).toBe('spec-guard printed a document that is not an object');
    expect(run(one({ results: 5 }))).toBe('spec-guard printed results that is not a list');
    expect(run(one({ results: [5] }))).toBe('spec-guard printed results[0] that is not an object');
    expect(run(one({ results: [result({ ok: 'false' })] }))).toBe('spec-guard printed results[0].ok that is not true or false');
    expect(run(one({ results: [result({ description: undefined })] }))).toBe('spec-guard printed results[0].description that is not text');
    expect(run(one({ results: [result({ message: 5 })] }))).toBe('spec-guard printed results[0].message that is not text');
    expect(run(one({ results: [result({ spec: 'briefs/001.md' })] }))).toBe('spec-guard printed results[0].spec that is not an object');
    expect(run(one({ results: [result({ spec: { file: 5, line: 1 } })] }))).toBe('spec-guard printed results[0].spec.file that is not text');
    expect(run(one({ results: [result({ spec: { file: 'a.md', line: '1' } })] }))).toBe('spec-guard printed results[0].spec.line that is not a number');
    expect(run(one({ errors: { message: 'e' } }))).toBe('spec-guard printed errors that is not a list');
    expect(run(one({ errors: ['e'] }))).toBe('spec-guard printed errors[0] that is not an object');
    expect(run(one({ errors: [{ raw: 'x' }] }))).toBe('spec-guard printed errors[0].message that is not text');
    expect(run(one({ errors: [{ message: 'e', raw: 5 }] }))).toBe('spec-guard printed errors[0].raw that is not text');
    expect(run(one({ errors: [{ message: 'e', spec: { line: 1 } }] }))).toBe('spec-guard printed errors[0].spec.file that is not text');
    expect(run(two({ results: { ok: true } }))).toBe('spec-guard printed results that is not a list');
    expect(run(two({ findings: { rule: 'invalid-directive' } }))).toBe('spec-guard printed findings that is not a list');
    expect(run(two({ findings: ['e'] }))).toBe('spec-guard printed findings[0] that is not an object');
    expect(run(two({ findings: [invalid({ rule: 5 })] }))).toBe('spec-guard printed findings[0].rule that is not text');
    expect(run(two({ findings: [invalid({ message: undefined })] }))).toBe('spec-guard printed findings[0].message that is not text');
    expect(run(two({ findings: [invalid({ raw: 5 })] }))).toBe('spec-guard printed findings[0].raw that is not text');
    expect(run(two({ findings: [invalid({ file: undefined })] }))).toBe('spec-guard printed findings[0].file that is not text');
    expect(run(two({ findings: [invalid({ line: '3' })] }))).toBe('spec-guard printed findings[0].line that is not a number');
    expect(run(two({ findings: [invalid({ severity: 5 })] }))).toBe('spec-guard printed findings[0].severity that is not text');
    expect(run(two({ findings: [invalid({ severity: 'fatal' })] }))).toBe('spec-guard printed findings[0].severity that is not one of error, warning, note');
    // A failed result is matched to its finding by its kind and its place.
    expect(run(two({ results: [result({ kind: undefined, spec: { file: 'a.md', line: 1 } })] }))).toBe('spec-guard printed results[0].kind that is not text');
    expect(run(two({ results: [result()] }))).toBe('spec-guard printed results[0].spec that is not an object');
    expect(readGuardRun(two({ results: [result({ ok: true, kind: undefined })] })).results).toHaveLength(1);
  });
});

describe('spec-brief archive', () => {
  const reason = (extra: Record<string, unknown> = {}) => ({ rule: 'open-task', severity: 'error', message: 'm', ...extra });

  it('reads what it refuses and warns about, carrying a reason\'s hint, file, line and path only where it gives them', () => {
    const full = reason({ hint: 'h', file: 'briefs/001.md', line: 19, path: 'src/db/schema.ts', brief: '001' });
    expect(readArchivePlan({ plan: { blocking: [full], warnings: [reason({ severity: 'warning' })] } })).toEqual({
      blocking: [{ rule: 'open-task', severity: 'error', message: 'm', hint: 'h', file: 'briefs/001.md', line: 19, path: 'src/db/schema.ts' }],
      warnings: [{ rule: 'open-task', severity: 'warning', message: 'm' }],
    });
    expect(readArchivePlan({ plan: { blocking: [reason({ severity: 'note' })] } }).blocking[0]).toMatchObject({ severity: 'note' });
    expect(readArchivePlan({})).toEqual({ blocking: [], warnings: [] });
    expect(readArchivePlan({ plan: {} })).toEqual({ blocking: [], warnings: [] });
  });

  it('refuses a document of another shape, naming the field', () => {
    const archive = (document: unknown) => refusal(() => readArchivePlan(document));
    expect(archive(5)).toBe('spec-brief archive printed a document that is not an object');
    expect(archive({ plan: 5 })).toBe('spec-brief archive printed plan that is not an object');
    expect(archive({ plan: { blocking: {} } })).toBe('spec-brief archive printed plan.blocking that is not a list');
    expect(archive({ plan: { warnings: [null] } })).toBe('spec-brief archive printed plan.warnings[0] that is not an object');
    const field = (extra: Record<string, unknown>) => archive({ plan: { blocking: [reason(extra)] } });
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
