/**
 * The order a mutant's test files run in, in a mutation run
 * (vitest.mutation.config.ts; ADR-0010, amended 2026-10-09, 2026-11-09 and
 * 2026-11-12): a file that failed when the worker last ran it first, then
 * the quickest, with the record of the last verdicts the workers of a run
 * share through a file.
 *
 * The order is the mutation suite's and no mutant is under it. This file
 * reaches nothing under src/, so it cannot kill one, and it loads vitest's
 * node side to set the order beside vitest's own: it is left out of the
 * mutation suite, where every static mutant would run it. What a mutation
 * run reports is held here too, as vitest resolves it from the same file,
 * and the suite's bound on a test, which sits under Stryker's clock.
 *
 * These tests moved here from tests/mutation-shards.test.ts when the shards
 * of the old full sweep went (ADR-0010, amended 2026-12-06).
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BaseSequencer, type TestModule, type TestModuleState, type TestSpecification, type Vitest } from 'vitest/node';

import { PREFIX } from './temporary.js';

const ROOT = join(import.meta.dirname, '..');

const load = async <T>(name: string): Promise<T> => ((await import(pathToFileURL(join(ROOT, name)).href)) as { default: T }).default;

// The configuration and the order it names, from one import, so that they are
// the same class.
const mutationSuite = async () =>
  (await import(pathToFileURL(join(ROOT, 'vitest.mutation.config.ts')).href)) as typeof import('../vitest.mutation.config.js');

/**
 * The reporters vitest gives a run of a suite on a GitHub runner, where every
 * step has GITHUB_ACTIONS set to true, resolved by vitest itself from the
 * configuration file, as Stryker's runner has it resolve them: it names none
 * of its own. Vitest 5 reads the variable once, when it is first imported, so
 * the suite is resolved in a process started with it.
 */
function onARunner(name: string): string[] {
  const resolve = [
    "import { resolveConfig } from 'vitest/node';",
    `const { test } = await resolveConfig({ root: ${JSON.stringify(ROOT)}, config: ${JSON.stringify(join(ROOT, name))} });`,
    "const names = test.reporters.map((reporter) => (Array.isArray(reporter) ? String(reporter[0]) : 'inline'));",
    // After anything vitest prints on the way.
    "process.stdout.write('@reporters@' + JSON.stringify(names));",
  ].join('\n');
  const env = { ...process.env, GITHUB_ACTIONS: 'true' };
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', resolve], { cwd: ROOT, env, encoding: 'utf8' });
  return JSON.parse(out.slice(out.lastIndexOf('@reporters@') + '@reporters@'.length)) as string[];
}

describe("the order a mutant's test files run in", () => {
  // What a worker's cache holds for each file after it last ran it, and the
  // size of each file on the disk, which vitest 5 reads where a file has no
  // time.
  type Timed = Record<string, { duration: number; failed: boolean }>;
  const TIMED: Timed = {
    'tests/integration/sandbox.test.ts': { duration: 46_000, failed: false },
    'tests/integration/cli.test.ts': { duration: 7_000, failed: false },
    'tests/unit/briefs.test.ts': { duration: 12, failed: false },
    'tests/unit/config.test.ts': { duration: 15, failed: false },
  };
  const SIZES: Record<string, number> = {
    'tests/integration/sandbox.test.ts': 60_000,
    'tests/integration/cli.test.ts': 45_000,
    'tests/integration/audit.test.ts': 44_000,
    'tests/unit/briefs.test.ts': 8_000,
    'tests/unit/config.test.ts': 10_000,
    'tests/unit/git.test.ts': 2_000,
  };
  const FOUND = Object.keys(SIZES);

  // Files of those sizes, where both sequencers look for them, in a folder
  // of each test's own: the record is the module's, and a file it has not
  // seen is one no worker has run.
  let work = '';
  beforeEach(() => {
    work = mkdtempSync(join(tmpdir(), PREFIX)).split(sep).join('/');
    for (const [file, size] of Object.entries(SIZES)) {
      mkdirSync(dirname(join(work, file)), { recursive: true });
      writeFileSync(join(work, file), 'x'.repeat(size));
    }
  });
  afterEach(() => rmSync(work, { recursive: true, force: true }));

  // The order's own record, told of a file's end as vitest tells a reporter.
  const ended = async (file: string, state: TestModuleState) => {
    const { lastRun } = await mutationSuite();
    lastRun.onTestModuleEnd({ moduleId: `${work}/${file}`, state: () => state } as unknown as TestModule);
  };
  // A run of every file the worker has timed, in which those named failed and
  // the rest passed.
  const ran = async (failed: readonly string[]) => {
    for (const file of Object.keys(TIMED)) await ended(file, failed.includes(file) ? 'failed' : 'passed');
  };

  const worker = (timed: Timed, found = FOUND) => {
    const asked: string[] = [];
    const ctx = {
      config: { root: work, shard: { index: 1, count: 2 } },
      cache: {
        getTestSpecificationResult: (file: TestSpecification) => {
          const key = file.moduleId.slice(work.length + 1);
          asked.push(key);
          return timed[key];
        },
      },
    } as unknown as Vitest;
    const files = found.map(
      (file) => ({ moduleId: `${work}/${file}`, project: { name: '', config: { isolate: true, sequence: { groupOrder: 0 } } } }) as unknown as TestSpecification,
    );
    return { ctx, files, asked };
  };
  const names = (files: TestSpecification[]) => files.map((file) => file.moduleId.slice(`${work}/tests/`.length).replace('.test.ts', ''));
  // The run's order, of the files as found and as found backwards: an order
  // that only kept what it was given would pass one of the two.
  const ours = async (timed: Timed, found = FOUND) => {
    const { QuickestFirst } = await mutationSuite();
    const { ctx, files, asked } = worker(timed, found);
    const order = names(await new QuickestFirst(ctx).sort(files));
    expect(names(await new QuickestFirst(ctx).sort([...files].reverse()))).toEqual(order);
    return { order, asked };
  };

  it('runs the quickest file first, and a file the worker has not timed after those it has, the smaller first', async () => {
    expect((await ours(TIMED)).order).toEqual(['unit/briefs', 'unit/config', 'integration/cli', 'integration/sandbox', 'unit/git', 'integration/audit']);
  });

  it('runs a file that failed when the worker last ran it before any that passed, however long it takes, and of two that failed the quicker', async () => {
    await ran(['tests/integration/sandbox.test.ts']);
    expect((await ours(TIMED)).order).toEqual(['integration/sandbox', 'unit/briefs', 'unit/config', 'integration/cli', 'unit/git', 'integration/audit']);
    // A run of one file, which fails; the other has not run since it failed.
    await ended('tests/unit/config.test.ts', 'failed');
    expect((await ours(TIMED)).order).toEqual(['unit/config', 'integration/sandbox', 'unit/briefs', 'integration/cli', 'unit/git', 'integration/audit']);
  });

  it("takes no failure from vitest's cache, which keeps one from a narrowed run until a run of the whole file passes", async () => {
    // Every file passed when the worker last ran it, and the cache still has
    // the longest failed.
    await ran([]);
    const kept = { ...TIMED, 'tests/integration/sandbox.test.ts': { duration: 46_000, failed: true } };
    expect((await ours(kept)).order).toEqual(['unit/briefs', 'unit/config', 'integration/cli', 'integration/sandbox', 'unit/git', 'integration/audit']);
  });

  it("keeps a file's verdict through a run that skips it or does not reach it, until a run runs it", async () => {
    await ran(['tests/unit/config.test.ts']);
    for (const state of ['skipped', 'pending', 'queued'] as const) await ended('tests/unit/config.test.ts', state);
    await ended('tests/unit/briefs.test.ts', 'passed');
    expect((await ours(TIMED)).order).toEqual(['unit/config', 'unit/briefs', 'integration/cli', 'integration/sandbox', 'unit/git', 'integration/audit']);
    await ended('tests/unit/config.test.ts', 'passed');
    expect((await ours(TIMED)).order).toEqual(['unit/briefs', 'unit/config', 'integration/cli', 'integration/sandbox', 'unit/git', 'integration/audit']);
  });

  it('differs from the order vitest would give in that alone, and asks the cache what vitest asks it', async () => {
    const failed = { ...TIMED, 'tests/unit/config.test.ts': { duration: 15, failed: true } };
    const timed = Object.keys(TIMED);
    await ran(['tests/unit/config.test.ts']);

    // Vitest's own: the failed file, then the longest, which is why a mutant
    // that only a unit test kills waited for the sandbox tests.
    const theirs = worker(failed, timed);
    expect(names(await new BaseSequencer(theirs.ctx).sort(theirs.files))).toEqual(['unit/config', 'integration/sandbox', 'integration/cli', 'unit/briefs']);
    const sweep = await ours(failed, timed);
    expect(sweep.order).toEqual(['unit/config', 'unit/briefs', 'integration/cli', 'integration/sandbox']);

    // A question vitest's cache stopped answering would find nothing, every
    // file would count as never run, and the order would quietly be by size.
    expect(new Set(sweep.asked)).toEqual(new Set(theirs.asked));
    expect(new Set(sweep.asked)).toEqual(new Set(Object.keys(TIMED)));
  });

  it('gives a shard of the suite the files vitest gives it', async () => {
    const { QuickestFirst } = await mutationSuite();
    const { ctx, files } = worker(TIMED);
    const theirs = names(await new BaseSequencer(ctx).shard(files));
    expect(theirs).toHaveLength(3);
    expect(names(await new QuickestFirst(ctx).shard(files))).toEqual(theirs);
  });

  /**
   * A sandbox of two test files, in a folder of its own and where both
   * suites look for tests: `short`, whose test takes 50 ms, and `long`, whose
   * tests take 200, none and none, the second failing.
   */
  const sandboxes: string[] = [];
  afterEach(() => {
    for (const root of sandboxes.splice(0)) rmSync(root, { recursive: true, force: true });
  });
  function sandbox(): string {
    const root = mkdtempSync(join(tmpdir(), PREFIX));
    sandboxes.push(root);
    mkdirSync(join(root, 'tests/unit'), { recursive: true });
    const pause = (ms: number) => `await new Promise((end) => setTimeout(end, ${ms}));`;
    writeFileSync(join(root, 'tests/unit/short.test.ts'), `test('short holds', async () => { ${pause(50)} });`);
    writeFileSync(join(root, 'tests/unit/long.test.ts'), `test('long holds', async () => { ${pause(200)} }); test('long breaks', () => { throw new Error('broken'); }); test('long quick', () => {});`);
    return root;
  }

  /**
   * Stryker's vitest runner as it runs one mutant after another, in a process
   * of its own run in the sandbox, as Stryker runs a worker: a vitest made
   * from a suite's configuration with the options the runner gives it, and
   * runs of both files narrowed by a test name pattern, each after clearing
   * the files of the run before. Of each run, the order vitest ran the two
   * files in, as the sequencer it resolved gave that order inside the run,
   * and whether vitest's cache had `long` failed after it. `worker` names the
   * process as Stryker names its workers; `others` is a record another worker
   * writes to the shared file after the run of that index, by the files'
   * names.
   */
  type Run = { order: string[]; failed: boolean };
  type Others = { after: number; record: Record<string, boolean> };
  function asStrykerRuns(config: string, root: string, patterns: readonly string[], { worker, others }: { worker?: string; others?: Others } = {}): Run[] {
    const script = `
      import { writeFileSync } from 'node:fs';
      import { createVitest } from 'vitest/node';
      process.chdir(${JSON.stringify(root)});
      const ctx = await createVitest('test', {
        root: ${JSON.stringify(root)},
        config: ${JSON.stringify(join(ROOT, config))},
        globals: true, watch: false, pool: 'forks', maxWorkers: 1, maxConcurrency: 1, bail: 1, coverage: { enabled: false },
      });
      const name = (file) => file.moduleId.slice(file.moduleId.lastIndexOf('/') + 1, -'.test.ts'.length);
      const orders = [];
      const { sort } = ctx.config.sequence.sequencer.prototype;
      ctx.config.sequence.sequencer.prototype.sort = async function (files) {
        const sorted = await sort.call(this, files);
        orders.push(sorted.map(name));
        return sorted;
      };
      const id = (file) => ctx.config.root + '/tests/unit/' + file + '.test.ts';
      const files = ['short', 'long'].map(id);
      const long = ctx.getRootProject().createSpecification(files[1]);
      const others = ${JSON.stringify(others ?? null)};
      const results = [];
      for (const [index, pattern] of ${JSON.stringify(patterns)}.entries()) {
        ctx.state.filesMap.clear();
        for (const project of ctx.projects) project.config.testNamePattern = new RegExp(pattern);
        await ctx.start(files);
        results.push({ order: orders.at(-1), failed: ctx.cache.getTestSpecificationResult(long).failed });
        if (others?.after === index) {
          const record = Object.fromEntries(Object.entries(others.record).map(([file, failed]) => [id(file), failed]));
          writeFileSync(${JSON.stringify(join(root, '.vitest-order-record.json'))}, JSON.stringify(record));
        }
      }
      await ctx.close();
      process.exitCode = 0;
      process.stdout.write('@runs@' + JSON.stringify(results));
    `;
    const env = { ...process.env };
    delete env['STRYKER_MUTATOR_WORKER'];
    if (worker !== undefined) env['STRYKER_MUTATOR_WORKER'] = worker;
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: ROOT, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return JSON.parse(out.slice(out.lastIndexOf('@runs@') + '@runs@'.length)) as Run[];
  }
  const orders = (runs: Run[]) => runs.map(({ order }) => order);

  /** The record the sandbox's shared file holds, by the files' names, or none. */
  function held(root: string): Record<string, boolean> | undefined {
    const file = join(root, '.vitest-order-record.json');
    if (!existsSync(file)) return undefined;
    const record = JSON.parse(readFileSync(file, 'utf8')) as Record<string, boolean>;
    return Object.fromEntries(Object.entries(record).map(([id, failed]) => [id.slice(id.lastIndexOf('/') + 1, -'.test.ts'.length), failed]));
  }

  // The mutation suite's, resolved from its file as Stryker's runner
  // resolves it. Until 2026-12-06 the core sweep's suite took the order and
  // the record from it, and both were run here.
  it.each(['vitest.mutation.config.ts'])("runs first, inside the next run, the file that failed in the run before, then the quicker whole file, in runs narrowed as Stryker narrows them, where vitest 5's cache keeps an older failure (%s)", (config) => {
    const runs = asStrykerRuns(config, sandbox(), ['holds$', 'short holds$|long breaks$', 'holds$', 'short holds$|long quick$', 'holds$']);
    // The smaller first, as neither has a time; then the quicker; then the
    // one that failed in the run before; then, as it passed there, the
    // quicker again; and after a run of its one quick test, still `short`, by
    // the cache's time, the whole file's: a record of each run's time, which
    // would run `long` first there, swept no better in spec-core (its
    // ADR-0007, 2026-11-09). A record emptied at the start of each run, as an
    // `onInit` of the reporter would empty it, runs the quicker first in the
    // third.
    expect(runs.map(({ order }) => order)).toEqual([
      ['short', 'long'],
      ['short', 'long'],
      ['long', 'short'],
      ['short', 'long'],
      ['short', 'long'],
    ]);
    // Why the order keeps a record: from the second run on vitest's cache has
    // `long` failed, and by it the fourth run would run `long` first. Where it
    // does not, vitest forgets a failure as 4 did, and spec-core's ADR-0008
    // says what a sweep must show before the record goes.
    expect(runs.map(({ failed }) => failed)).toEqual([false, true, true, true, true]);
  });

  it.each(['vitest.mutation.config.ts'])('begins a worker Stryker starts with the record the workers before it left in the sandbox, and a process that is not one of its workers with none, writing none (%s)', (config) => {
    const root = sandbox();
    // The first worker of a run: the smaller first, as neither has a time,
    // then the quicker, which passes, and `long`, which fails. It leaves its
    // record in the sandbox, and vitest leaves the times in its cache.
    expect(orders(asStrykerRuns(config, root, ['holds$', 'short holds$|long breaks$'], { worker: '1' }))).toEqual([
      ['short', 'long'],
      ['short', 'long'],
    ]);
    expect(held(root)).toEqual({ short: false, long: true });

    // A process that is not a worker reads no record: the quicker first, by
    // the times vitest's cache kept, which is how a worker Stryker started
    // after a timeout began with the record in its memory alone. It leaves
    // the file as it found it.
    expect(orders(asStrykerRuns(config, root, ['holds$']))).toEqual([['short', 'long']]);
    expect(held(root)).toEqual({ short: false, long: true });

    // A worker started in its place begins with `long` failed, as the first
    // left it, and as vitest 4's cache file had it.
    expect(orders(asStrykerRuns(config, root, ['holds$'], { worker: '2' }))).toEqual([['long', 'short']]);
    expect(held(root)).toEqual({ short: false, long: false });
  });

  it("reads the sandbox's record once, when the worker starts, and from then on goes by the worker's own runs, writing its record whole after each", () => {
    const root = sandbox();
    const config = 'vitest.mutation.config.ts';
    asStrykerRuns(config, root, ['holds$', 'short holds$|long breaks$'], { worker: '1' });
    // The second worker begins with `long` failed and passes it. Another
    // worker then writes `long` failed again, and this one runs the quicker
    // first, by its own run: a record read back before each sort would be
    // vitest 5's cache again, a file failed in every worker once it failed in
    // one (spec-core's ADR-0008, amended 2026-11-12).
    const runs = asStrykerRuns(config, root, ['holds$', 'holds$'], { worker: '2', others: { after: 0, record: { short: false, long: true } } });
    expect(orders(runs)).toEqual([
      ['long', 'short'],
      ['short', 'long'],
    ]);
    // And over what the other wrote, its own record, whole.
    expect(held(root)).toEqual({ short: false, long: false });
  });
});

describe("the order's record, shared through a file", () => {
  let work = '';
  beforeEach(() => {
    work = mkdtempSync(join(tmpdir(), PREFIX));
  });
  afterEach(() => rmSync(work, { recursive: true, force: true }));

  it("is kept in the folder of one of Stryker's workers, and nowhere for any other process", async () => {
    const { recordFile, RECORD_FILE } = await mutationSuite();
    expect(recordFile({ STRYKER_MUTATOR_WORKER: '3' }, work)).toBe(join(work, RECORD_FILE));
    expect(recordFile({ STRYKER_MUTATOR_WORKER: '0' }, work)).toBe(join(work, RECORD_FILE));
    expect(recordFile({}, work)).toBeUndefined();
    expect(recordFile({ STRYKER_MUTATOR_WORKER: undefined, MUTATION_SHARD: '2' }, work)).toBeUndefined();
  });

  it('reads back what was written, and writes it whole over what was there, leaving no file of its own beside it', async () => {
    const { readRecord, writeRecord } = await mutationSuite();
    const file = join(work, 'record.json');
    writeRecord(file, new Map([['/s/tests/a.test.ts', true], ['/s/tests/b.test.ts', false]]));
    expect(readRecord(file)).toEqual(new Map([['/s/tests/a.test.ts', true], ['/s/tests/b.test.ts', false]]));
    writeRecord(file, new Map([['/s/tests/b.test.ts', true]]));
    expect(readRecord(file)).toEqual(new Map([['/s/tests/b.test.ts', true]]));
    expect(readdirSync(work)).toEqual(['record.json']);
  });

  it('reads nothing from a file that is missing, unreadable or not a record, and keeps only the verdicts that are true or false', async () => {
    const { readRecord } = await mutationSuite();
    const file = join(work, 'record.json');
    expect(readRecord(file)).toEqual(new Map());
    for (const text of ['', '{"a": tr', 'null', '[["a", true]]', '"a"', '7']) {
      writeFileSync(file, text);
      expect(readRecord(file), text).toEqual(new Map());
    }
    writeFileSync(file, JSON.stringify({ a: true, b: false, c: 'true', d: 1, e: null, f: { failed: true } }));
    expect(readRecord(file)).toEqual(new Map([['a', true], ['b', false]]));
    expect(readRecord(work)).toEqual(new Map());
  });

  it('writes nothing where it cannot, and does not stop the run for it', async () => {
    const { readRecord, writeRecord } = await mutationSuite();
    const file = join(work, 'gone', 'record.json');
    expect(() => writeRecord(file, new Map([['a', true]]))).not.toThrow();
    expect(readRecord(file)).toEqual(new Map());
    expect(readdirSync(work)).toEqual([]);
  });
});

describe('the suites that run in this order', () => {
  type Test = { include: string[]; exclude?: string[]; environment: string; testTimeout: number; hookTimeout: number; sequence?: unknown; reporters?: unknown; globalSetup?: unknown; coverage?: unknown };
  const strykerConfig = () => load<{ vitest: unknown; timeoutMS: number }>('stryker.config.mjs');

  it('are the mutation suite: every test `npm test` runs, less the files that read the disk as the sandbox does not and those no mutant is under', async () => {
    // `related: false`: Stryker hands vitest every file whichever ranges a
    // run holds, and with perTest coverage a static mutant runs them all.
    expect((await strykerConfig()).vitest).toEqual({ configFile: 'vitest.mutation.config.ts', related: false });
    const unit = (await load<{ test: Test }>('vitest.config.ts')).test;
    const suite = await mutationSuite();
    const { exclude, sequence, reporters, testTimeout, hookTimeout, ...mutation } = (suite.default as { test: Test }).test;
    expect(mutation).toEqual({ include: unit.include, environment: unit.environment });
    expect(exclude).toEqual(['tests/source.test.ts', 'tests/mutation-order.test.ts', 'tests/mutation-gate.test.ts', 'tests/mutation-unmeasured.test.ts', '**/node_modules/**']);
    expect(sequence).toEqual({ sequencer: suite.QuickestFirst });
    expect(reporters).toEqual(['default', suite.lastRun]);
    expect([testTimeout, hookTimeout]).toEqual([15_000, 15_000]);
  });

  it('and not the suite `npm test` runs, which reports every failure and runs its files side by side', async () => {
    const unit = (await load<{ test: Test }>('vitest.config.ts')).test;
    expect(unit.sequence).toBeUndefined();
    expect(unit.reporters).toBeUndefined();
  });

  it("stop a test that waits on what never comes before Stryker's clock ends the mutant, so that it is a kill and not a Timeout the gate fails", async () => {
    // A Timeout of the clock is never caught (spec-core's ADR-0010), and the
    // clock is `timeoutMS` over the covering tests' own time. A test's bound
    // under it fails the test first. `npm test` keeps its own five minutes,
    // for a Windows workstation's git; the mutation runs on Linux.
    const { timeoutMS } = await strykerConfig();
    expect(timeoutMS).toBeGreaterThanOrEqual(20_000);
    const { test } = (await mutationSuite()).default as { test: Test };
    for (const bound of [test.testTimeout, test.hookTimeout]) {
      expect(bound).toBeGreaterThan(0);
      expect(bound).toBeLessThan(timeoutMS);
    }
  });
});

describe('what a mutation run reports', () => {
  it("is vitest's default reporter and the order's record alone on a runner, so that no mutant's run adds a summary to the step's", () => {
    // Where a suite names none, vitest adds its github-actions reporter on a
    // runner, and it appends a summary of every run to the step's own: the
    // old core sweep's came to 1,093k on main's push of bd6a87c, where GitHub
    // uploads 1MiB a step, and its job ended on an error annotation that said
    // so (vitest.mutation.config.ts). The record is the reporter given
    // inline, as the tests above have it.
    expect(onARunner('vitest.mutation.config.ts')).toEqual(['default', 'inline']);
  });

  it('and not the suite `npm test` runs, whose run on a runner keeps the annotations and the summary vitest gives it', () => {
    expect(onARunner('vitest.config.ts')).toContain('github-actions');
  });
});

describe("the mutation suite's bounds in the gate's confirm pass", () => {
  it("are four times as wide under MUTATION_LIMIT_FACTOR 4, as Stryker's clock is, so a mutant stopped on time alone is rerun with every limit wider (spec-core's ADR-0010, 2026-12-12)", () => {
    // Node reads the configuration as vitest would, its types stripped, in a process of its own.
    const config = new URL('../vitest.mutation.config.ts', import.meta.url).href;
    const bounds = (factor: string): number[] =>
      JSON.parse(
        execFileSync(process.execPath, ['--input-type=module', '-e', `const c = (await import(${JSON.stringify(config)})).default; console.log(JSON.stringify([c.test.testTimeout, c.test.hookTimeout]));`], {
          encoding: 'utf8',
          env: { ...process.env, MUTATION_LIMIT_FACTOR: factor },
        }),
      ) as number[];
    expect(bounds('')).toEqual([15_000, 15_000]);
    expect(bounds('4')).toEqual([60_000, 60_000]);
  });
});
