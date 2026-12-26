/**
 * What the mutation gate reads, and when it runs: the Stryker configuration
 * held to the sources and to the family's rules, and the workflows to
 * spec-core's (spec-core's ADR-0010; ADR-0010, amended 2026-12-06).
 *
 * No run says what it was never handed or never started for, so the
 * arrangement is held here. A source of which Stryker makes a mutant is in
 * the list, every pull request runs the mutants of the lines it changes,
 * every mutant runs weekly and before a release, and the workflow those
 * runs call is the one the vendored scripts came with. The comments that
 * leave a mutant out or explain it are held to the family's form here too,
 * so that `npm test` says so before the plan does.
 *
 * This file reads the disk and loads Stryker's instrumenter, and in a
 * mutation run's sandbox the sources it would read are Stryker's copies: it
 * is not in the mutation suite.
 */

import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { minimatch } from 'minimatch';
import { describe, expect, it } from 'vitest';

import { configProblems, directiveProblems, instrument, mutatedFiles, mutatesWith, readBaseline } from '../scripts/vendor/spec-core/mutation/lib.mjs';
import { PREFIX } from './temporary.js';
import { under, written } from './workflows.js';

const ROOT = join(import.meta.dirname, '..');
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8');

// The configurations, by a URL: the compiler is handed no JavaScript, and
// the mutation suite is the one vitest file Stryker loads.
const load = async <T>(name: string): Promise<T> => ((await import(pathToFileURL(join(ROOT, name)).href)) as { default: T }).default;
const stryker = await load<Record<string, unknown> & { mutate: string[]; disableTypeChecks: string; vitest: unknown; thresholds: Record<string, unknown> }>('stryker.config.mjs');
const vitestMutation = await load<{ test: { exclude: string[] } }>('vitest.mutation.config.ts');

/** This repository's own sources, at any depth. The vendored spec-core is mutated in spec-core (tests/vendor.test.ts). */
const sources = readdirSync(join(ROOT, 'src'), { recursive: true, encoding: 'utf8' })
  .map((name) => `src/${name.replaceAll('\\', '/')}`)
  .filter((file) => file.endsWith('.ts') && !file.startsWith('src/vendor/'))
  .sort();

/**
 * The files a list leaves out of which Stryker would have made a mutant,
 * each with how many: what a run by that list never reads. The list is read
 * as Stryker reads it, and the mutants are its instrumenter's, both by the
 * vendored scripts the gate's plan runs.
 */
async function unread(patterns: readonly string[], files: readonly string[]): Promise<string[]> {
  const takes = await mutatesWith([...patterns], ROOT);
  const found: string[] = [];
  for (const file of files.filter((name) => !takes(name))) {
    const made = (await instrument(ROOT, {}, new Map([[file, true]]))).length;
    if (made > 0) found.push(`${file}: ${made} mutant(s) that no run makes`);
  }
  return found;
}

/**
 * The mutants that are a regular expression node does not compile, each with
 * its place and why. Stryker writes every mutant of a file into one copy of
 * it, and a literal is compiled as the file is read, so one such mutant fails
 * the dry run, and the gate ends before its first mutant. A pattern handed to
 * `RegExp` as a text fails in its own mutant alone, and is not asked about;
 * nor is a mutant that a comment leaves out, which Stryker does not write.
 */
async function uncompiled(root: string, files: readonly string[]): Promise<string[]> {
  const mutants = await instrument(root, {}, new Map(files.map((file) => [file, true])));
  return mutants.flatMap(({ file, sl, mutator, status, replacement }) => {
    const [, pattern, flags] = (mutator === 'Regex' && status !== 'Ignored' && /^\/(.*)\/([a-z]*)$/s.exec(replacement ?? '')) || [];
    if (pattern === undefined) return [];
    try {
      new RegExp(pattern, flags);
      return [];
    } catch (error) {
      return [`${file}:${sl}: ${(error as Error).message}`];
    }
  });
}

/** spec-core's workflow, pinned by the commit the vendored scripts were copied from. */
const VENDORED = (JSON.parse(read('scripts/vendor/spec-core/VENDOR.json')) as { commit: string }).commit;
const CALL = `uses: spec-family/spec-core/.github/workflows/mutation.yml@${VENDORED}`;

describe('what the gate mutates', () => {
  it('is every source Stryker makes a mutant of: a file the list leaves out has none', async () => {
    expect(sources).toEqual(expect.arrayContaining(['src/cli.ts', 'src/index.ts', 'src/literal.ts', 'src/types.ts', 'src/workspace.ts']));
    expect(await unread(stryker.mutate, sources)).toEqual([]);
  }, 60_000);

  it('is found short by a list that leaves out a file with a value, and not by one that leaves out a file of none', async () => {
    const short = await unread([...stryker.mutate, '!src/literal.ts'], sources);
    expect(short).toHaveLength(1);
    expect(short[0]).toMatch(/^src\/literal\.ts: [1-9]\d* mutant\(s\) that no run makes$/);
    // A file of types or re-exports is no finding wherever it is left out, and a file a list holds is not asked about.
    expect(await unread(['src/**/*.ts', '!src/types.ts', '!src/index.ts'], ['src/types.ts', 'src/index.ts'])).toEqual([]);
    expect(await unread(['src/**/*.ts'], ['src/literal.ts'])).toEqual([]);
  }, 60_000);

  it('takes a source added later, at the top or under a directory of its own, and not the vendored spec-core', async () => {
    const takes = await mutatesWith(stryker.mutate, ROOT);
    for (const later of ['src/later.ts', 'src/later/part.ts']) expect(takes(later), later).toBe(true);
    expect(takes('src/vendor/spec-core/markdown/scan.ts')).toBe(false);
  });

  it('leaves the copy of spec-core untouched, which would otherwise fail its hash in every run', () => {
    // `disableTypeChecks` prepends a line to every file it matches: a vendored
    // file rewritten that way fails its hash in tests/vendor.test.ts, and the
    // dry run of every mutation run with it.
    // minimatch is the matcher Stryker reads the glob with.
    for (const file of ['src/vendor/spec-core/markdown/scan.ts', 'src/vendor/spec-core/markdown/links.ts']) expect(minimatch(file, stryker.disableTypeChecks), file).toBe(false);
    for (const file of ['src/cli.ts', 'src/workspace.ts', 'src/later/part.ts']) expect(minimatch(file, stryker.disableTypeChecks), file).toBe(true);
  });

  it("holds nothing the family's plan refuses: no exclusion of a mutator, no ignorer, no incremental file and no break", () => {
    // The plan refuses these too, on the pull request that adds one; here
    // `npm test` says so before a push.
    expect(configProblems(stryker)).toEqual([]);
    expect(stryker.thresholds['break']).toBeNull();
    expect(configProblems({ ...stryker, thresholds: { break: 95 } })).toHaveLength(1);
    // The workflow sets four mutants at once, one to each of the runner's cores.
    expect(stryker).not.toHaveProperty('concurrency');
  });

  it("explains or leaves out a mutant only in the family's form, one mutator to a comment, each comment alone above its line and naming a mutant", async () => {
    // Read with Stryker's own parser and its directive expression, as the
    // plan reads them: a disable of several mutators, of `all`, with no
    // reason, stacked, after code or in a block comment fails here, as does a
    // `mutation-equivalent` comment that does not read as one.
    const files = await mutatedFiles(ROOT, stryker.mutate);
    expect(files).toEqual(expect.arrayContaining(['src/cli.ts', 'src/workspace.ts']));
    expect(files.filter((file) => file.startsWith('src/vendor/'))).toEqual([]);
    expect(await directiveProblems(ROOT, files)).toEqual([]);
  }, 60_000);

  it('has no mutant that is a regular expression node refuses, which would end every run before its first mutant', async () => {
    expect(await uncompiled(ROOT, await mutatedFiles(ROOT, stryker.mutate))).toEqual([]);

    // Found where there is one, at its line, and not where the mutant compiles without `u` or stands in a text.
    const root = mkdtempSync(join(tmpdir(), PREFIX));
    try {
      writeFileSync(join(root, 'a.ts'), String.raw`export const A = /\v/;
export const B = /\v/u;
export const C = new RegExp('\\v', 'u');
`);
      expect(await uncompiled(root, ['a.ts'])).toEqual([expect.stringMatching(/^a\.ts:2: Invalid regular expression: .*\\V/)]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

  it('keeps this file out of the mutation suite, where it would read the sources as Stryker wrote them', () => {
    expect(vitestMutation.test.exclude).toContain('tests/mutation-gate.test.ts');
  });
});

describe('when the gate runs', () => {
  const ci = under(written(read('.github/workflows/ci.yml')), 'jobs');
  const lines = written(read('.github/workflows/mutation.yml'));
  const weekly = under(lines, 'jobs');
  const release = under(written(read('.github/workflows/release.yml')), 'jobs');

  it("is every pull request, on the lines it changes from its merge base, through spec-core's workflow at the vendored scripts' commit", () => {
    expect(VENDORED).toMatch(/^[0-9a-f]{40}$/);
    expect(under(ci, 'mutation')).toEqual([
      "if: github.event_name == 'pull_request'",
      CALL,
      'with:',
      '  scope: diff',
      '  base: origin/${{ github.base_ref }}',
      '  gate: true',
      '  build: build',
    ]);
    // Required through the one check the ruleset names; on a push to main the
    // job is skipped, which that check passes.
    expect(under(ci, 'all-green')).toContain('needs: [test, minimum, coverage, mutation]');
  });

  it('is every mutant weekly, Monday 06:00 UTC, and before a release, set beside the record of those known, and on no push', () => {
    expect(under(lines, 'on')).toEqual(['schedule:', "  - cron: '0 6 * * 1'", 'workflow_dispatch:', 'workflow_call:']);
    expect(under(weekly, 'full')).toEqual([CALL, 'with:', '  scope: full', '  baseline: mutation-baseline.json', '  gate-baseline: true', '  build: build']);
    // The record parses as the report reads it.
    expect(readBaseline(JSON.parse(read('mutation-baseline.json')))).toBeInstanceOf(Map);
    // The release packs nothing the run has not passed.
    expect(under(release, 'sweep')).toEqual(['uses: ./.github/workflows/mutation.yml', 'permissions:', '  contents: read']);
    expect(under(release, 'pack')[0]).toBe('needs: [ci, sweep]');
    expect(under(release, 'publish')[0]).toBe('needs: pack');
    expect(under(release, 'github-release')[0]).toBe('needs: [pack, publish]');
  });

  it('calls spec-core at the one commit everywhere, which Dependabot leaves to a re-vendor', () => {
    const calls = ['ci.yml', 'mutation.yml', 'release.yml'].flatMap((name) =>
      written(read(`.github/workflows/${name}`)).flatMap((line) => (/spec-family\/spec-core/.test(line) ? [`${name}: ${line.trim()}`] : [])),
    );
    expect(calls).toEqual([`ci.yml: ${CALL}`, `mutation.yml: ${CALL}`]);
    const actions = under(written(read('.github/dependabot.yml')), 'updates').join('\n');
    expect(actions).toContain("- dependency-name: 'spec-family/spec-core*'");
  });

  it('has no other run of Stryker: no script or workflow starts one but through the vendored configuration', () => {
    const scripts = (JSON.parse(read('package.json')) as { scripts: Record<string, string> }).scripts;
    expect(Object.entries(scripts).filter(([, script]) => /\bstryker\b/.test(script))).toEqual([['test:mutation', 'stryker run']]);
    for (const name of readdirSync(join(ROOT, '.github/workflows'))) expect(read(`.github/workflows/${name}`), name).not.toMatch(/stryker run/);
  });
});
