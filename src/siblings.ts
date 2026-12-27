/**
 * The edge where the harness meets spec-brief, spec-graph and spec-guard.
 *
 * Through their command lines and their versioned JSON, never by importing
 * their packages: each is released, pinned and dropped on its own, and none
 * becomes a dependency of this one (spec-core ADR-0005, ADR-0002 here).
 *
 * A sibling is found as the repository installed it -
 * `node_modules/@spec-family/<name>/bin/<name>.js`, run with this Node - or
 * as `.spec-harness.json` names it. One that is not there is `absent`, and
 * what needed it says so; nothing it would have checked is reported clean.
 * One installed below this release's minimum is `outdated`, and is reported
 * the same way rather than run (versions.ts).
 */

import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { readForeign, SiblingOutputError, type Foreign, type ForeignAnswer, type ForeignKind } from './answers.js';
import { SPEC_BRIEF_CONFIGS, type HarnessConfig, type SiblingName } from './config.js';
import { hasher, isFile, keepAnswer, keptAnswer, readsAsListed, type Hash } from './fs.js';
import { ANSWER_MS, sandboxEnvironment, stoppedAtLimit, timeFor, WORK_MS } from './git.js';
import { upFrom } from './marks.js';
import type { BriefRow } from './types.js';
import { checkVersion } from './versions.js';

export interface SiblingRun {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

export type Sibling =
  /**
   * `version` is `null` for a command `.spec-harness.json` names, whose
   * version is not checked. `elsewhere` is the directory whose install it
   * is, where that is not the work tree's own.
   */
  | { readonly kind: 'found'; readonly command: readonly string[]; readonly version: string | null; readonly elsewhere?: string }
  | { readonly kind: 'absent'; readonly reason: string }
  /** Installed, at a version below the minimum or one that cannot be read, which is `null`. */
  | { readonly kind: 'outdated'; readonly reason: string; readonly version: string | null; readonly elsewhere?: string };

/**
 * Where a sibling is, or why it cannot be run. It is looked for in `root`'s
 * install, then in each of `installs` in turn, and the first that has it
 * decides, at this release's floor: a work tree with an install of its own
 * runs it, outdated or not, and one with none is checked with the
 * project's, as git's hook and Claude Code's are where a linked worktree has
 * none (ADR-0005).
 */
// A name a mutant puts on the default list is a directory relative to where
// the run is, which holds no install: equivalent, here and below.
export function locate(name: SiblingName, root: string, config: HarnessConfig, installs: readonly string[] = []): Sibling {
  // A command the configuration names is run as named: which package it runs,
  // and so which version, is the configuration's to say.
  const configured = config.tools[name];
  if (configured !== null) return { kind: 'found', command: configured, version: null };
  for (const place of [root, ...installs]) {
    const directory = join(place, 'node_modules', '@spec-family', name);
    const bin = join(directory, 'bin', `${name}.js`);
    if (!existsSync(bin)) continue;
    const check = checkVersion(name, declaredVersion(join(directory, 'package.json')));
    const where = place === root ? {} : { elsewhere: place };
    if (!check.ok) return { kind: 'outdated', reason: check.reason, version: check.version, ...where };
    return { kind: 'found', command: [process.execPath, bin], version: check.version, ...where };
  }
  return {
    kind: 'absent',
    reason: `${name} is not installed here: npm install --save-dev @spec-family/${name}, or name its command under "tools" in .spec-harness.json`,
  };
}

/** The `version` a package.json declares, or `undefined` when there is no such file or it is not JSON. */
export function declaredVersion(file: string): unknown {
  // Only a file is read: a named pipe under the name was read without end,
  // and before any sibling ran (ADR-0002).
  if (!isFile(file)) return undefined;
  // A manifest that holds null throws on the read, and any other value that
  // is not an object has no version, so the catch answers for both. Falling
  // out of it answers undefined as well, and a Buffer parses as its text:
  // the empty catch and the encoding are equivalent to their mutants.
  try {
    const manifest: { version?: unknown } = JSON.parse(readFileSync(file, 'utf8'));
    return manifest.version;
  } catch {
    return undefined;
  }
}

/**
 * Runs a sibling with arguments, in the repository root.
 *
 * Never through a shell: an argument is a path or a brief id, and a shell
 * would read it as syntax. `node` as a command's first word is this Node, so
 * `["node", "path/to/bin.js"]` works on every host. A program that cannot be
 * started is answered on every host in one way, code -1 and a line that says
 * to name the tool's script: one not found, a script named without `node`,
 * a Windows `.cmd` shim such as `npx`, which cannot be started without a
 * shell, a directory or a file the account may not run.
 *
 * A sibling that does not answer within `limit` is stopped, and rejected as
 * a `SiblingError` that names it: what it was asked waits on it, the hook
 * before a write among them, which then holds the write (ADR-0002).
 */
export function runSibling(name: string, command: readonly string[], args: readonly string[], root: string, limit = WORK_MS, own = process.env): Promise<SiblingRun> {
  const [first, ...rest] = command;
  const program = first === 'node' ? process.execPath : (first as string);
  const { ms, said } = timeFor(limit);
  if (ms === 0) return Promise.reject(new SiblingError(`${name} was not started: ${said} had passed`));
  const unstarted: SiblingRun = {
    code: -1,
    stdout: '',
    stderr: `cannot start "${first}": name the tool's script, such as ["node", "node_modules/@spec-family/<tool>/bin/<tool>.js"]`,
  };
  return new Promise((resolve, reject) => {
    try {
      execFile(
        program,
        [...rest, ...args],
        {
          cwd: root,
          maxBuffer: 256 * 1024 * 1024,
          encoding: 'utf8',
          // Keeps a console window from opening on Windows; the sweep runs on
          // Linux, where the mutant is equivalent.
          windowsHide: true,
          timeout: ms,
          shell: false,
          env: { ...own, NO_COLOR: '1', FORCE_COLOR: '0' },
        },
        (error, stdout, stderr) => {
          if (stoppedAtLimit(error)) {
            reject(new SiblingError(`${name} did not answer within ${said}, and was stopped`));
            return;
          }
          const failure = error as (Error & { code?: unknown; syscall?: unknown }) | null;
          // Of what reaches here, only the error of a process that was never
          // made names the system call that failed, `spawn` and the program:
          // ENOENT, and on Linux and macOS EACCES for a directory or a file
          // that may not be run. One that ran has its exit code, and one
          // stopped at its limit was answered above.
          if (failure !== null && typeof failure.syscall === 'string') {
            resolve(unstarted);
            return;
          }
          const code = failure === null ? 0 : typeof failure.code === 'number' ? failure.code : -1;
          resolve({ code, stdout, stderr });
        },
      );
    } catch {
      // Some programs are refused before a process is made, and Node throws
      // that rather than pass it to the callback: on Windows a script, as
      // EFTYPE, and a `.cmd` or `.bat`, as EINVAL; on every host a NUL in a
      // word of the command. The options are this function's own, so what
      // execFile throws is a command it could not start.
      resolve(unstarted);
    }
  });
}

/**
 * Where and under what a session's answer of spec-brief's is kept, or
 * `null` where none is. A command `tools` names is started every time:
 * which version it runs cannot be told without starting it.
 */
async function keeperOf(kept: Kept, root: string, sibling: Extract<Sibling, { kind: 'found' }>, args: readonly string[]): Promise<{ readonly commonDir: string; readonly key: string; readonly name: string; readonly version: string; readonly hash: Hash } | null> {
  // A command with no version is kept nothing by the test of the version an
  // answer names, too: the mutant without this one reads, for every write, a
  // kept answer there is none of, and is equivalent.
  if (sibling.version === null) return null;
  const hash = await hasher();
  const key = answerKey(root, kept.session, sibling.command, sibling.version, args);
  return { commonDir: kept.commonDir, key, name: `${hash(key)}.json`, version: sibling.version, hash };
}

/**
 * The briefs a kept answer gives, or `null` where it is not to be given:
 * nothing kept, or what was kept is not a list the gate reads that names
 * what it was read from in the version installed, or anything it names
 * reads otherwise. The gate reads it whole before a file is hashed, so a
 * kept list of a version not read hashes nothing.
 */
async function givenAgain(stdout: string | null, version: string, root: string, hash: Hash): Promise<readonly BriefRow[] | null> {
  // The gate parses null as null and refuses it as no list, and a null read
  // past the test of no inputs below throws: either answers null, so the two
  // tests are the compiler's.
  if (stdout === null) return null;
  try {
    // mutation-equivalent next-line StringLiteral `''` -> `"Stryker was here!"`: what spec-brief said on stderr is not kept, and a refusal's words are dropped below
    const { rows, inputs } = readForeign('brief list', { code: 0, stdout, stderr: '' }).read();
    if (inputs === null || inputs.tool !== version || !(await readsAsListed(root, inputs, hash))) return null;
    return rows;
  } catch {
    // What another program wrote there is no answer of spec-brief's.
    return null;
  }
}

export class SiblingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SiblingError';
  }
}

export interface Siblings {
  readonly root: string;
  locate(name: SiblingName): Sibling;
  /**
   * Every brief, live and archived. Exit 2 from spec-brief is an error here
   * too, and so is a spec-brief that does not answer within `limit`, the
   * time a question is given unless a caller gives another.
   */
  briefs(limit?: number): Promise<readonly BriefRow[]>;
  /**
   * Every brief of the temporary worktree at `directory`, asked of this work
   * tree's spec-brief, started where it is started for its own briefs: a
   * command `tools` names may be a path from there.
   */
  briefsIn(directory: string): Promise<readonly BriefRow[]>;
  /**
   * The same siblings, with spec-brief's list of the briefs kept for a
   * session under the common directory and given again to that session's
   * runs where every input it lists reads as listed (ADR-0002).
   */
  keeping(commonDir: string, session: string): Siblings;
  /** The same work tree's siblings, by the commands another configuration names. */
  configured(config: HarnessConfig): Siblings;
  /**
   * What the sibling that prints a kind of document printed for a command
   * line, through the gate (answers.ts): its exit code, what it said on
   * stderr, and its document, read by `read()`. `absent` says why it cannot
   * be run, missing or outdated.
   */
  ask<K extends ForeignKind>(kind: K, args: readonly string[]): Promise<ForeignAnswer<K> | { readonly absent: string }>;
}

/**
 * The sibling that prints each kind of document. Exported for the test that
 * holds it to the one the gate names in its refusals (answers.ts, KINDS).
 */
export const SIBLING_OF = {
  'guard run': 'spec-guard',
  'guard query': 'spec-guard',
  'brief archive': 'spec-brief',
  'brief list': 'spec-brief',
} satisfies { readonly [K in ForeignKind]: SiblingName };

/** The command line spec-brief is asked for the briefs with, before what {@link ownConfiguration} adds. */
const LIST: readonly string[] = ['list', '--archived', '--format', 'json', '--no-color'];

/** The file of spec-brief's configuration that a directory holds, as spec-brief looks for it. */
const configurationIn = (directory: string): string | undefined => SPEC_BRIEF_CONFIGS.map((name) => join(directory, name)).find((file) => existsSync(file));

/**
 * What keeps spec-brief to the configuration at the top of the work tree.
 * With none there, it reads the nearest one above, which no commit of the
 * repository holds: a checkout elsewhere, as CI's is, finds other briefs, and
 * no comparison with the base sees why (ADR-0006, amended 2026-12-24).
 */
const ownConfiguration = (root: string): readonly string[] => (configurationIn(root) === undefined ? ['--no-config'] : []);

/** The configuration above a work tree that has none, which releases up to 0.30.0 had spec-brief read, said where the briefs cannot be listed without it. */
function configurationAbove(root: string): string {
  if (configurationIn(root) !== undefined) return '';
  for (const directory of upFrom(dirname(root))) {
    const file = configurationIn(directory);
    if (file !== undefined) return `; ${file} is above the work tree and is not read: move it to the top of the work tree`;
  }
  return '';
}

/**
 * The variables beyond git's own that an answer of spec-brief's can turn on
 * and its list does not name: which git and which Node run, where git finds
 * the person's configuration and ignore files, and how Node runs a script.
 * Every variable whose name begins `GIT_` is read with them.
 */
const ANSWER_VARIABLES: readonly string[] = ['PATH', 'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'XDG_CONFIG_HOME', 'NODE_OPTIONS', 'NODE_PATH'];

/**
 * What a kept answer is the answer to: the work tree, the session, the
 * spec-brief that answered, by its command, its version and the Node it ran
 * on, the command line, and the variables above, as spec-brief is started
 * with them (runSibling). An answer is given again only for the same.
 */
export function answerKey(root: string, session: string, command: readonly string[], version: string, args: readonly string[], env: Readonly<Record<string, string | undefined>> = process.env): string {
  const variables = Object.keys(env)
    .filter((name) => /^GIT_/i.test(name) || ANSWER_VARIABLES.includes(name.toUpperCase()))
    // One case for each name, whichever: the mutant that folds to the other is equivalent.
    .map((name) => [name.toUpperCase(), env[name]])
    .sort();
  return JSON.stringify({ root, session, command, version, node: process.version, args, variables });
}

/** The siblings of the work tree at `root`, looked for in its install and then in each of `installs` (locate). */
export function createSiblings(root: string, config: HarnessConfig, installs: readonly string[] = []): Siblings {
  return siblingsOf(root, config, installs, null);
}

/** Where a session's answers are kept, and which session's they are. */
interface Kept {
  readonly commonDir: string;
  readonly session: string;
}

/** What a run of spec-brief's list printed; `besides` goes after its reason where it could not list them. */
function listed(run: SiblingRun, besides: string): Foreign['brief list'] {
  if (run.code === 2) throw new SiblingError(`spec-brief could not list the briefs: ${run.stderr.trim().split('\n')[0] || 'exit 2'}${besides}`);
  try {
    return readForeign('brief list', run).read();
  } catch (error) {
    // mutation-equivalent next-line ConditionalExpression `error instanceof SiblingOutputError` -> `true`: the gate throws nothing but its own, and the check keeps any other error the stack trace it needs
    if (error instanceof SiblingOutputError) throw new SiblingError(error.message);
    throw error;
  }
}

function siblingsOf(root: string, config: HarnessConfig, installs: readonly string[], kept: Kept | null): Siblings {
  const specBrief = (): Extract<Sibling, { readonly kind: 'found' }> => {
    const sibling = locate('spec-brief', root, config, installs);
    if (sibling.kind !== 'found') throw new SiblingError(sibling.reason);
    return sibling;
  };
  return {
    root,
    locate: (name) => locate(name, root, config, installs),
    async briefs(limit = ANSWER_MS) {
      const sibling = specBrief();
      const args = [...LIST, ...ownConfiguration(root)];
      const keeper = kept === null ? null : await keeperOf(kept, root, sibling, args);
      if (keeper !== null) {
        const again = await givenAgain(await keptAnswer(keeper.commonDir, keeper.name, keeper.key), keeper.version, root, keeper.hash);
        if (again !== null) return again;
      }
      const run = await runSibling('spec-brief', sibling.command, args, root, limit);
      const reading = listed(run, configurationAbove(root));
      // Kept only where spec-brief said all was well and named what it read,
      // in the version that answered: any other answer is read once.
      if (keeper !== null && run.code === 0 && reading.inputs?.tool === keeper.version) {
        await keepAnswer(keeper.commonDir, keeper.name, keeper.key, run.stdout);
      }
      return reading.rows;
    },
    async briefsIn(directory) {
      const args = [...LIST, '--root', directory, ...ownConfiguration(directory)];
      return listed(await runSibling('spec-brief', specBrief().command, args, root, WORK_MS, sandboxEnvironment(process.env)), '').rows;
    },
    keeping: (commonDir, session) => siblingsOf(root, config, installs, { commonDir, session }),
    configured: (other) => siblingsOf(root, other, installs, kept),
    async ask(kind, args) {
      const name = SIBLING_OF[kind];
      const sibling = locate(name, root, config, installs);
      if (sibling.kind !== 'found') return { absent: sibling.reason };
      const own = name === 'spec-brief' ? ownConfiguration(root) : [];
      return readForeign(kind, await runSibling(name, sibling.command, [...args, ...own], root));
    },
  };
}
