/**
 * The limit on a run of an agent's hook, which nothing the hook reads can
 * move (ADR-0002).
 *
 * An agent cancels a hook at its entry's timeout, and the write goes ahead.
 * The processes the hook starts share a budget under that timeout, but the
 * hook reads what they print itself, and a text can take it longer to read
 * than any budget: while it reads, no clock of its own process runs. So the
 * run is two processes. This one holds the clock and does nothing else. The
 * other, the decider, is the command line as it always was: it reads the
 * question, decides and prints. What it printed is handed on byte for byte
 * once it ended and said that it had answered, and at the limit, or where it
 * ended any other way, this one answers in its place, as a hook that cannot
 * check does.
 *
 * A thread would have been cheaper to start and does not hold. The process
 * ends no sooner than a read of the thread's that never returns, and memory
 * the engine cannot find inside one of its own calls ends the process with
 * the thread, and no answer.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { constants } from 'node:os';
import { stripVTControlCharacters } from 'node:util';

import { heldResponse, HOOK_LIMIT_MS, isAgent, SESSION_START, sessionResponse, TURN_END, turnResponse, type Agent } from './hooks.js';
import type { CliIO, UnreadableLine } from './workspace.js';

/** Whose hook a line is: Claude Code's, or another agent's. git's has no limit: no agent cancels it. */
export type HookOwner = 'claude' | Agent;

const isOwner = (word: string | undefined): word is HookOwner => word === 'claude' || isAgent(word);

/** What a run of the command line prints and ends with. */
interface Answer {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}

/** The words of a line that are no option, read as the command line reads them. */
async function wordsOf(argv: readonly string[]): Promise<readonly (string | undefined)[]> {
  const { parseOptions } = await import('./workspace.js');
  try {
    const options = parseOptions(argv);
    return [options.command, ...options.positionals];
  } catch (error) {
    // The parser throws nothing but its refusal of the line, which holds its
    // words (cli.ts).
    return (error as UnreadableLine).words;
  }
}

/**
 * The agent whose hook the line is, or `null` for every other line.
 *
 * The line `init` writes begins with its two words, which no option stands
 * before, so they are what they look like and nothing is loaded to read
 * them: the hook runs before and after every write. Any other line is read
 * whole, since an option before the two can take a value.
 *
 * What reads a line whole may also fail to load, as in a broken install,
 * and nothing answers in the agent's own form before its name is known. A
 * hook that ends with an error of its own holds no write of an agent that
 * reads the refusal alone, so the line `init` writes needs nothing loaded
 * to be known as that agent's.
 */
export async function hookOwner(argv: readonly string[]): Promise<HookOwner | null> {
  if (argv[0] === 'hook' && isOwner(argv[1])) return argv[1];
  const [command, owner] = await wordsOf(argv);
  return command === 'hook' && isOwner(owner) ? owner : null;
}

/**
 * The answer to a question the decider gave none to. A write that waits is
 * held, in the form its agent reads, and so is a question the decider never
 * told the event of, which may be one. Claude Code's hook is asked of other
 * events too, and each ends as an error ends it there (cli.ts).
 */
export function unanswered(owner: HookOwner, event: string | null, why: string): Answer {
  if (owner !== 'claude') return { stderr: '', ...heldResponse(owner, `cannot check this write: ${why}`) };
  if (event === null || event === 'PreToolUse') return { stdout: '', stderr: `spec-harness: cannot check this write: ${why}\n`, exitCode: 2 };
  if (event === SESSION_START) return { stderr: '', ...sessionResponse(`${why}, so every write of this session is held until it is mended; spec-harness doctor says more`) };
  if (event === TURN_END) return { stderr: '', ...turnResponse(`spec-harness: ${why}, so what the work tree holds is not reported`) };
  return { stdout: '', stderr: `spec-harness: ${why}\n`, exitCode: 2 };
}

/**
 * What the decider tells beside its output, on a pipe of its own: a line of
 * the event it was asked about, once it has read the question, a line that it
 * answered, with its exit code, and last what ended it otherwise, if anything
 * did. The event is one of the few the answer above depends on, and `other` for
 * the rest, so that no text of the question's is read as a line of these.
 */
const EVENTS: readonly string[] = ['PreToolUse', SESSION_START, TURN_END];
const TOLD = /^(?:event (\w+)\n)?(?:answered (\d+)\n)?(?:failed (.*))?$/s;

/**
 * The decider's part: the command line, run as it is without a limit, and
 * told of as it goes.
 */
export async function decide(argv: readonly string[], io: CliIO, tell: (line: string) => void): Promise<number> {
  const { run } = await import('./cli.js');
  const code = await run(argv, { ...io, asked: (event) => tell(`event ${EVENTS.includes(event) ? event : 'other'}\n`) });
  tell(`answered ${code}\n`);
  return code;
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** What the decider tells of an error nothing in it awaited, which ends it. */
export function failure(error: unknown): string {
  return `failed ${messageOf(error)}`;
}

/** How a run of the decider came to its end: by itself, with its output whole, or by what kept this process from its answer. */
type End = { readonly code: number | null; readonly signal: NodeJS.Signals | null } | { readonly why: string };

/**
 * Everything a stream of the decider's gives, as text, once it is asked for.
 * An error of the stream, or a stream that is not there, is told to
 * `failing`: a tick later for the second, after the error of a start that
 * made none.
 */
function gathered(stream: NodeJS.ReadableStream | null | undefined, failing: (error: Error) => void): () => string {
  const chunks: Buffer[] = [];
  if (stream) stream.on('error', failing).on('data', (chunk: Buffer) => chunks.push(chunk));
  else process.nextTick(failing, new Error('it has no pipe to answer on'));
  return () => Buffer.concat(chunks).toString('utf8');
}

/** How much of a line of the decider's a reason holds. */
const LONGEST_LINE = 300;

/** How much of the end of what the decider wrote that line is looked for in: nothing bounds the time this process takes to read it. */
const LOOKED_AT = 16_384;

/**
 * The last line the decider wrote on stderr, after a colon, or nothing where
 * it wrote none: what says why it ended where it could not say so itself, as
 * where it ends while it loads. Node writes the error between the place it
 * was thrown at and the stack, the error's fields and its own version, and
 * those are passed over. A cut can fall inside a character, and what is left
 * of that one is written as U+FFFD.
 */
function lastLine(stderr: string): string {
  // mutation-equivalent next-line Regex `/[\r\n]+/` -> `/[\r\n]/`: it leaves empty lines besides, and an empty line is passed over
  const said = stripVTControlCharacters(stderr.slice(-LOOKED_AT)).toWellFormed().split(/[\r\n]+/).findLast((line) => !/^(?:\s|\}|\d+: |-----|Node\.js v|$)/.test(line));
  if (said === undefined) return '';
  return `: ${said.length > LONGEST_LINE ? `${said.slice(0, LONGEST_LINE).toWellFormed()}...` : said}`;
}

/** The signals that end a process its caller gives up on, SIGBREAK Windows' own (sandbox.ts). */
const ENDING = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'] satisfies NodeJS.Signals[];

/**
 * Has the decider decide, and resolves to its answer, or to the one in its
 * place. It never rejects: a hook that ends with an error of its own holds
 * no write of an agent that reads the refusal alone. So all of it is in one
 * `try`, and a listener decides nothing, but settles the one promise that is
 * awaited there: what it was told is read after that, where a throw is
 * answered for too. Whichever way it goes, the decider is ended first.
 */
async function decided(owner: HookOwner, argv: readonly string[], decider: string, limitMs: number, spentMs: number): Promise<Answer> {
  let child: ChildProcess | undefined;
  let timer: NodeJS.Timeout | undefined;
  let event: string | null = null;
  const failed = (error: unknown): string => `the check could not be ${child?.pid === undefined ? 'started' : 'read'}: ${messageOf(error)}`;
  // A caller that gives the hook up ends this process alone on Linux and
  // macOS, and what it started would read on.
  const interrupted = (signal: NodeJS.Signals): void => {
    end(child);
    process.exit(128 + constants.signals[signal]);
  };
  try {
    // The question is the decider's to read: this process never touches its
    // own stdin, which is handed on.
    // mutation-equivalent next-line BooleanLiteral `true` -> `false`: windowsHide only keeps a console window from flashing up on Windows, and the sweep runs on Linux
    const started = (child = spawn(process.execPath, [...process.execArgv, decider, ...argv], { stdio: ['inherit', 'pipe', 'pipe', 'pipe'], windowsHide: true }));
    let settle!: (ending: End) => void;
    const ending = new Promise<End>((resolve) => (settle = resolve));
    const failing = (error: Error): void => settle({ why: failed(error) });
    started.on('error', failing);
    // Its output is whole once its streams closed.
    started.on('close', (code, signal) => settle({ code, signal }));
    // A start that ran out of descriptors leaves no list of them.
    const fourth = started.stdio?.[3];
    const [stdout, stderr, channel] = [gathered(started.stdout, failing), gathered(started.stderr, failing), gathered(fourth as NodeJS.ReadableStream | null | undefined, failing)];
    for (const signal of ENDING) process.on(signal, interrupted);
    timer = setTimeout(() => settle({ why: `the check ran out of time: it did not answer within ${limitMs / 1000} seconds, and was stopped` }), limitMs - spentMs);

    const ended = await ending;
    const told = TOLD.exec(channel());
    event = told?.[1] ?? null;
    if ('why' in ended) return unanswered(owner, event, ended.why);
    const { code, signal } = ended;
    // What it printed is its answer where it said so and ended as it said it
    // would.
    // mutation-equivalent next-line ConditionalExpression `code !== null` -> `true`: what was told is digits alone, which `null` written out is not
    if (code !== null && told?.[2] === String(code)) return { stdout: stdout(), stderr: stderr(), exitCode: code };
    return unanswered(owner, event, told?.[3] ?? `the check ended without an answer, by ${code === null ? signal : `exit code ${code}`}${lastLine(stderr())}`);
  } catch (error) {
    return unanswered(owner, event, failed(error));
  } finally {
    clearTimeout(timer);
    for (const signal of ENDING) process.off(signal, interrupted);
    end(child);
  }
}

/**
 * Ends the decider, if it was started and runs yet. Its end is not waited
 * for, which a read its system is still in can put off: nothing of it keeps
 * this process. Nor does a step that fails keep the next one, or the answer.
 *
 * One that was not started is sent nothing. Node drops what it holds of it
 * before it says so. Until then a signal goes to an id that was never set in
 * Node 22, 24 before 24.22 and 26 before 26.10, and where that reads as 0, as
 * on macOS, it reaches every process of the group this one is in.
 */
function end(child: ChildProcess | undefined): void {
  // mutation-equivalent next-line OptionalChaining `child?.pid` -> `child.pid`: a step that throws is passed over, and with no child it had nothing to do
  // mutation-equivalent next-line OptionalChaining `child?.unref` -> `child.unref`: a step that throws is passed over, and with no child it had nothing to do
  // mutation-equivalent next-line ArrayDeclaration `[]` -> `["Stryker was here"]`: a step that throws is passed over, as the one of a text does
  // mutation-equivalent next-line OptionalChaining `stream?.destroy` -> `stream.destroy`: a step that throws is passed over, and with no stream it had nothing to do
  const steps = [() => child?.pid !== undefined && child.kill('SIGKILL'), () => child?.unref(), ...(child?.stdio ?? []).map((stream) => () => stream?.destroy())];
  for (const step of steps) {
    try {
      step();
    } catch {
      // It is answered for all the same.
    }
  }
}

/**
 * Runs the hook's line under its limit and resolves to the exit code.
 * `decider` is the script that calls {@link decide} (bin/decide.js).
 * `spentMs` is how much of the limit has passed, which this process's clock
 * counts from its start. The limit is an argument for the tests' sake, and
 * no variable, option or configuration file sets it: whoever could would
 * turn the guard off by it.
 */
export async function underLimit(owner: HookOwner, argv: readonly string[], decider: string, io: Pick<CliIO, 'stdout' | 'stderr'>, limitMs: number = HOOK_LIMIT_MS, spentMs: number = performance.now()): Promise<number> {
  const answer = await decided(owner, argv, decider, limitMs, spentMs);
  if (answer.stdout !== '') io.stdout.write(answer.stdout);
  if (answer.stderr !== '') io.stderr.write(answer.stderr);
  return answer.exitCode;
}
