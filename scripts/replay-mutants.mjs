/**
 * Replays named mutants of a spec-family repository one at a time, and says
 * where each one's time went: every test file that reaches the mutated
 * module is run alone under the mutant, with each test's state and time,
 * and a file still running at the cap is stopped with its whole process
 * group and named with the test it was held in.
 *
 * A full mutation run says that a mutant was a Timeout of Stryker's clock,
 * not which test waited or on what. This is the measurement that answers
 * that, in Actions (`.github/workflows/replay-mutants.yml`), never on a
 * laptop: a mutant that leaves a test waiting can hold a process for minutes
 * (the workspace's CI-first rule, 2026-11-11).
 *
 * A mutant is named `<file>:<line>[:<column>]:<Mutator>[:<replacement>]`,
 * the file under `src/`, the line and the column counted from 1, as a
 * mutation report gives them. Stryker's own instrumenter, the one the repository installs, makes
 * the file's mutants, and every one on that line by that mutator is
 * replayed; a column given keeps the one that starts there, and a
 * replacement given those whose replacement holds it.
 * The test files are those whose imports reach the file, read from their
 * source: a superset of the ones Stryker's coverage would pick, since a
 * test that imports a module need not run the mutated line. They run in
 * the repository's mutation suite (`vitest.mutation.config.ts`), with its
 * bound on a test; a file that suite leaves out runs nothing and is said
 * as such.
 *
 *   node scripts/replay-mutants.mjs --plan                  $MUTANTS checked, as a JSON list for a matrix
 *   node scripts/replay-mutants.mjs --root <checkout>       $MUTANTS replayed in the checkout
 *
 * $MUTANTS holds the names one a line, or split by `;`. It exits 1 on a name
 * it cannot read and on one that names no mutant, and 0 otherwise: a
 * mutant that survives is a finding here, not a failure.
 */

import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** A file is held this long at most, then stopped; one that needs longer shows as held. */
export const CAP_MS = 60_000;

/** A test this slow or slower is listed with its time. */
const SLOW_MS = 1_000;

const NAME = /^(src\/(?:[\w-]+\/)*[\w.-]+\.ts):([1-9]\d*)(?::([1-9]\d*))?:([A-Z][A-Za-z]*)(?::(.+))?$/;

/** The names in `text`, each read; a name that is not one is thrown on. */
export function readNames(text) {
  const names = text
    .split(/[;\n]/)
    .map((name) => name.trim())
    .filter((name) => name !== '');
  if (names.length === 0) throw new Error('No mutant is named: give $MUTANTS as <file>:<line>[:<column>]:<Mutator>[:<replacement>].');
  return names.map((name) => {
    const match = NAME.exec(name);
    if (match === null || match[1].split('/').includes('..')) throw new Error(`"${name}" names no mutant: write <file under src/>:<line>[:<column>]:<Mutator>[:<replacement>].`);
    return { name, file: match[1], line: Number(match[2]), column: match[3] === undefined ? undefined : Number(match[3]), mutator: match[4], replacement: match[5] };
  });
}

/** `source` with the mutant's replacement in place of what it covers; lines and columns count from 0. */
export function applied(source, mutant) {
  const starts = [0];
  for (let index = source.indexOf('\n'); index !== -1; index = source.indexOf('\n', index + 1)) starts.push(index + 1);
  const at = ({ line, column }) => starts[line] + column;
  return source.slice(0, at(mutant.location.start)) + mutant.replacement + source.slice(at(mutant.location.end));
}

const IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"](\.{1,2}\/[^'"]+)['"]/g;

/** The repository's files a module imports, by relative path, a `.js` read as the `.ts` beside it. */
function importsOf(root, file) {
  const found = [];
  for (const match of readFileSync(path.join(root, file), 'utf8').matchAll(IMPORT)) {
    let target = path.posix.normalize(path.posix.join(path.posix.dirname(file), match[1]));
    if (target.endsWith('.js') && existsSync(path.join(root, `${target.slice(0, -3)}.ts`))) target = `${target.slice(0, -3)}.ts`;
    if (!target.startsWith('..') && existsSync(path.join(root, target))) found.push(target);
  }
  return found;
}

function* testFiles(root, directory) {
  for (const entry of readdirSync(path.join(root, directory), { withFileTypes: true })) {
    const relative = path.posix.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules' && entry.name !== 'fixtures') yield* testFiles(root, relative);
    } else if (entry.name.endsWith('.test.ts')) yield relative;
  }
}

/** The test files under `tests/` whose imports reach `file`, each import followed through the repository. */
export function reaching(root, file) {
  const imports = new Map();
  const of = (module) => {
    if (!imports.has(module)) imports.set(module, importsOf(root, module));
    return imports.get(module);
  };
  const reaches = (test) => {
    const queue = [test];
    const seen = new Set(queue);
    // Each module is queued once, so the walk ends with the modules the test reaches.
    for (const module of queue) {
      if (module === file) return true;
      for (const next of of(module)) {
        if (seen.has(next)) continue;
        seen.add(next);
        queue.push(next);
      }
    }
    return false;
  };
  return [...testFiles(root, 'tests')].filter(reaches).sort();
}

/** Stryker's instrumenter, found as Stryker finds it in `root`'s tree, and the mutants it makes of one file. */
export async function instrumenter(root) {
  const core = createRequire(createRequire(path.join(root, 'package.json')).resolve('@stryker-mutator/core/package.json'));
  const { Instrumenter } = await import(pathToFileURL(core.resolve('@stryker-mutator/instrumenter')).href);
  const quiet = () => undefined;
  const logger = { debug: quiet, info: quiet, warn: quiet, error: quiet, isDebugEnabled: () => false };
  const options = { plugins: null, excludedMutations: [], mutationRange: [], ignorers: [], noHeader: true };
  return async (file, content) => (await new Instrumenter(logger).instrument([{ name: file, mutate: true, content }], options)).mutants;
}

/** One test file run alone, its process group stopped at the cap; what each test did, from the reporter's lines. */
function runFile(root, file) {
  const vitest = path.join(root, 'node_modules', 'vitest', 'vitest.mjs');
  const config = existsSync(path.join(root, 'vitest.mutation.config.ts')) ? ['--config', 'vitest.mutation.config.ts'] : [];
  const reporter = fileURLToPath(new URL('./replay-reporter.mjs', import.meta.url));
  return new Promise((resolve) => {
    const started = performance.now();
    // No shell, and a group of its own, so that the cap stops vitest's
    // workers and whatever a test started with them.
    const child = spawn(process.execPath, [vitest, 'run', ...config, '--maxWorkers=1', '--reporter', reporter, file], {
      cwd: root,
      detached: true,
      env: { ...process.env, NODE_OPTIONS: '--max-old-space-size=4096' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk) => (out += chunk));
    child.stderr.on('data', (chunk) => (err += chunk));
    let held = false;
    const cap = setTimeout(() => {
      held = true;
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        // Already gone.
      }
    }, CAP_MS);
    child.on('close', (code) => {
      clearTimeout(cap);
      resolve({ file, held, code, ms: Math.round(performance.now() - started), ...readLines(out), err });
    });
  });
}

/** The reporter's lines: each test that ended, the one started and not ended, and the file's own state. */
export function readLines(out) {
  const ended = [];
  const open = new Set();
  let module;
  for (const line of out.split('\n')) {
    if (line.startsWith('@@start ')) open.add(line.slice(8));
    const end = /^@@end (\S+) (\d+) (.*)$/.exec(line);
    if (end !== null) {
      open.delete(end[3]);
      ended.push({ state: end[1], ms: Number(end[2]), name: end[3] });
    }
    if (line.startsWith('@@module ')) module = line.slice(9);
  }
  return { ended, running: [...open], module };
}

/** A file's run in one line, and its slow and failed tests below it. */
export function said(run) {
  const failed = run.ended.filter((test) => test.state === 'failed');
  const verdict = run.held
    ? `held at the ${CAP_MS / 1000} s cap`
    : run.module === undefined
      ? 'ran nothing: the mutation suite leaves the file out, or vitest stopped before it'
      : run.module.startsWith('failed') && run.ended.length === 0
        ? `did not load: ${run.module.slice(7)}`
        : failed.length > 0
          ? `killed by ${failed.length} of ${run.ended.length} tests`
          : `survived ${run.ended.length} tests`;
  const lines = [`  ${run.file}  ${(run.ms / 1000).toFixed(1)} s  ${verdict}`];
  for (const test of run.ended) if (test.state === 'failed' || test.ms >= SLOW_MS) lines.push(`      ${test.state.padEnd(7)} ${(test.ms / 1000).toFixed(1).padStart(6)} s  ${test.name}`);
  if (run.held) {
    for (const name of run.running) lines.push(`      waiting          ${name}`);
    if (run.running.length === 0) lines.push(`      waiting in the test after: ${run.ended.at(-1)?.name ?? 'none ended'}`);
  }
  return lines;
}

/** Whether `mutant`, one of the file's by the named mutator, is the one named: Stryker counts lines and columns from 0. */
export function picks(named, mutant) {
  const { line, column } = mutant.location.start;
  return line + 1 === named.line && (named.column === undefined || column + 1 === named.column) && (named.replacement === undefined || mutant.replacement.includes(named.replacement));
}

async function replay(root, names) {
  const make = await instrumenter(root);
  const lines = [];
  let unread = 0;
  for (const named of names) {
    const original = readFileSync(path.join(root, named.file), 'utf8');
    const mutants = (await make(named.file, original)).filter(
      (mutant) => named.mutator === mutant.mutatorName && picks(named, mutant),
    );
    if (mutants.length === 0) {
      lines.push(`== ${named.name}: no such mutant in this checkout`);
      unread += 1;
      continue;
    }
    const tests = reaching(root, named.file);
    for (const mutant of mutants) {
      const { start, end } = mutant.location;
      lines.push(`== ${named.name}  ${start.line + 1}:${start.column + 1}-${end.line + 1}:${end.column + 1} -> ${JSON.stringify(mutant.replacement)}  (${tests.length} test files)`);
      writeFileSync(path.join(root, named.file), applied(original, mutant));
      try {
        for (const test of tests) {
          const run = await runFile(root, test);
          const shown = said(run);
          lines.push(...shown);
          process.stdout.write(`${shown.join('\n')}\n`);
        }
      } finally {
        writeFileSync(path.join(root, named.file), original);
      }
    }
  }
  return { lines, unread };
}

async function main(argv) {
  const names = readNames(process.env.MUTANTS ?? '');
  if (argv[0] === '--plan') {
    process.stdout.write(`${JSON.stringify(names.map((named) => named.name))}\n`);
    return 0;
  }
  if (argv[0] !== '--root' || argv[1] === undefined) throw new Error('Usage: replay-mutants.mjs --plan | --root <checkout>');
  const { lines, unread } = await replay(path.resolve(argv[1]), names);
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary !== undefined && summary !== '') appendFileSync(summary, `\`\`\`text\n${lines.join('\n')}\n\`\`\`\n`);
  process.stdout.write(`${lines.join('\n')}\n`);
  return unread === 0 ? 0 : 1;
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      process.stderr.write(`${error.message}\n`);
      process.exit(1);
    },
  );
}
