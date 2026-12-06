// @ts-check
/**
 * Mutation testing: every module, the edges included, against the whole
 * suite. spec-core's workflow runs it, with the scripts vendored under
 * scripts/vendor/spec-core, which put the family's plugins and each run's
 * `mutate` on top of this file: on a pull request the mutants of the lines it
 * changes, and every mutant weekly and before each release
 * (.github/workflows/mutation.yml; spec-core's ADR-0010; ADR-0010, amended
 * 2026-12-06). The plan lists a pull request's mutants with this file as its
 * merge base has it, so it imports nothing beside it.
 *
 * @type {import('@stryker-mutator/api/core').PartialStrykerOptions}
 */
export default {
  packageManager: 'npm',
  testRunner: 'vitest',
  // The whole suite but the files vitest.mutation.config.ts leaves out, which
  // read the repository as it is on disk, and the sandbox is not; that file
  // says why, and why a mutant's quickest test files run first. With
  // `related` off every run starts from every test, whichever files its
  // ranges hold.
  vitest: { configFile: 'vitest.mutation.config.ts', related: false },
  // Only the tests that reached a mutated line run for it, and the plan
  // estimates each mutant by them.
  coverageAnalysis: 'perTest',
  // The vendored spec-core copies are measured in spec-core (its ADR-0001).
  // index.ts and types.ts make no mutant, and tests/mutation-gate.test.ts
  // holds that of every file left out here.
  mutate: ['src/**/*.ts', '!src/vendor/**', '!src/index.ts', '!src/types.ts'],
  // A file that does not exist turns off Stryker's tsconfig rewrite, which
  // calls an API the native TypeScript 7 compiler does not have.
  tsconfigFile: 'tsconfig.stryker-noop.json',
  // Stryker writes "// @ts-nocheck" atop every file this matches, since a
  // mutant can be a type error. The harness's own modules need it. A vendored
  // file must not get it: it would lose the hash tests/vendor.test.ts holds it
  // to, and every run's dry run would fail, as spec-brief's first hosted one
  // did. The glob is spec-graph's.
  disableTypeChecks: 'src/{*.ts,!(vendor)/**/*.ts}',
  reporters: ['html', 'json', 'clear-text', 'progress'],
  htmlReporter: { fileName: 'reports/mutation/index.html' },
  jsonReporter: { fileName: 'reports/mutation/mutation.json' },
  clearTextReporter: { allowColor: false, maxTestsToLog: 0, reportScoreTable: true },
  // A hung mutant is a real detection when Stryker's hit counter ends it, and
  // not when this clock does (spec-core's ADR-0010): a loop that no longer
  // ends runs until the hit limit ends the run, a count that is the same on
  // any runner. This is what a mutant is allowed over its tests' own time
  // before the clock calls it hung, and the gate fails such a Timeout. The
  // mutation suite's own bound on a test sits under it
  // (vitest.mutation.config.ts), so a test left waiting on what never comes
  // fails first, a kill. The full sweep had the same twenty seconds.
  timeoutMS: 20000,
  // No concurrency here: the family's workflow runs four mutants at once, one
  // to each of the hosted runner's four cores (`--concurrency 4`). The dry
  // run is the whole suite in one process, whose integration tests spawn git
  // and the siblings.
  dryRunTimeoutMinutes: 30,
  // The score is reported and never a gate: a pull request fails on a mutant
  // of a line it changed that is undetected and unexplained, and the weekly
  // run on one new against mutation-baseline.json (spec-core's ADR-0010;
  // ADR-0010, amended 2026-12-06). The family's plan refuses a `break`. The
  // full sweep's was 95 and the core sweep's 97, each under the last
  // measurement and moved only up.
  thresholds: { high: 95, low: 90, break: null },
};
