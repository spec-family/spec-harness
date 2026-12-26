/**
 * The limit on a run of an agent's hook (src/limit.ts, ADR-0002): what
 * decides runs in a process of its own, and the one that started it answers
 * where it gives no answer. A script stands in for the decider in most of
 * these, which ends or hangs as the test needs it to; the last tests run the
 * built one, as bin/spec-harness.js does. Each limit is given as an argument,
 * the only way there is to give one.
 */

import { ChildProcess, spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import { heldResponse, HOOK_ANSWERED_MS, HOOK_BUDGET_MS, HOOK_LIMIT_MS, sessionResponse, turnResponse, type Agent } from '../../src/hooks.js';
import { decide, failure, hookOwner, unanswered, underLimit, type HookOwner } from '../../src/limit.js';
import { parseOptions } from '../../src/workspace.js';
import { BIN, brief, BRIEF_FILE, cleanup, repository, ROOT, temp, type Captured, type Repository } from './helpers.js';

afterEach(() => vi.restoreAllMocks());
afterAll(cleanup);

const AGENTS: readonly Agent[] = ['codex', 'copilot', 'cursor', 'gemini', 'devin'];

/** A script that stands in for the decider: `tell` is its fourth descriptor, and `hang` waits for ever at no cost. */
function decider(...lines: readonly string[]): string {
  const file = join(temp(), 'decider.mjs');
  const known = ["import { writeSync } from 'node:fs';", 'const tell = (line) => writeSync(3, line);', 'const hang = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);'];
  writeFileSync(file, `${[...known, ...lines].join('\n')}\n`);
  return file;
}

interface Ended extends Captured {
  readonly ms: number;
}

/** A line run under a limit that a script which answers at once has more than enough of. */
async function limited(script: string, { owner = 'claude', argv = ['hook', owner], limitMs = 60_000 }: { readonly owner?: HookOwner; readonly argv?: readonly string[]; readonly limitMs?: number } = {}): Promise<Ended> {
  let stdout = '';
  let stderr = '';
  const began = performance.now();
  const code = await underLimit(owner, argv, script, { stdout: { write: (text) => (stdout += text) }, stderr: { write: (text) => (stderr += text) } }, limitMs, 0);
  return { code, stdout, stderr, ms: performance.now() - began };
}

/** What each ends with in the words the hook has for a write it cannot check. */
const held = (why: string) => ({ code: 2, stdout: '', stderr: `spec-harness: cannot check this write: ${why}\n` });
const OUT_OF_TIME = 'the check ran out of time: it did not answer within 1.5 seconds, and was stopped';
const LIMIT = 1_500;

describe('the line an agent runs the hook by', () => {
  it.each<[readonly string[], HookOwner | null]>([
    [['hook', 'claude'], 'claude'],
    ...AGENTS.map((agent): [readonly string[], HookOwner] => [['hook', agent, '--brief', '001'], agent]),
    // An option can stand before either word, and take the next one for its value.
    [['--root', '.', 'hook', 'claude'], 'claude'],
    [['hook', '--brief', '001', 'codex'], 'codex'],
    [['--brief', 'hook', 'guard', 'claude'], null],
    [['hook', '--brief', 'claude'], null],
    // A line the command line refuses is an agent's all the same, and the
    // hook answers it.
    [['--bogus', 'hook', 'claude'], 'claude'],
    [['hook', 'gemini', '--bogus'], 'gemini'],
    // git's hook has no limit, and no other command has.
    [['hook', 'git'], null],
    [['hook'], null],
    [['hook', 'constructor'], null],
    [['guard', 'claude'], null],
    [['rule', 'hook', 'claude'], null],
    [['claude'], null],
    [['--help'], null],
    [[], null],
  ])('%j is of %s', async (argv, owner) => {
    expect(await hookOwner(argv)).toBe(owner);
  });

  it('is read without its options where it begins with its two words, which stand for themselves', () => {
    // As init writes it: the parser reads the same of it.
    expect(parseOptions(['hook', 'claude', '--root', 'x'])).toMatchObject({ command: 'hook', positionals: ['claude'] });
  });
});

describe('the answer in place of the decider', () => {
  it('holds a write, and a question whose event is not known, as Claude Code reads it', () => {
    const answer = { stdout: '', stderr: 'spec-harness: cannot check this write: why\n', exitCode: 2 };
    expect(unanswered('claude', 'PreToolUse', 'why')).toEqual(answer);
    expect(unanswered('claude', null, 'why')).toEqual(answer);
  });

  it('ends every other event of Claude Code as an error ends it', () => {
    const start = 'why, so every write of this session is held until it is mended; spec-harness doctor says more';
    expect(unanswered('claude', 'SessionStart', 'why')).toEqual({ ...sessionResponse(start), stderr: '' });
    expect(unanswered('claude', 'Stop', 'why')).toEqual({ ...turnResponse('spec-harness: why, so what the work tree holds is not reported'), stderr: '' });
    expect(unanswered('claude', 'other', 'why')).toEqual({ stdout: '', stderr: 'spec-harness: why\n', exitCode: 2 });
  });

  it.each(AGENTS)('is a refusal %s reads, whichever event it was', (agent) => {
    const refusal = { ...heldResponse(agent, 'cannot check this write: why'), stderr: '' };
    expect(refusal.stdout).toContain('cannot check this write: why');
    expect(unanswered(agent, null, 'why')).toEqual(refusal);
    expect(unanswered(agent, 'other', 'why')).toEqual(refusal);
  });
});

describe('a decider that answers', () => {
  it('has its answer handed on whole, with its exit code, and is given the line and the question as they came', async () => {
    // Longer than a pipe holds, in characters of more than one byte.
    const text = `${'\u{1F512}é'.repeat(60_000)}\n`;
    const script = decider(`process.stdout.write(${JSON.stringify(text)});`, "process.stderr.write(process.argv.slice(2).join(' '));", "tell('event PreToolUse\\n');", "tell('answered 12\\n');", 'process.exitCode = 12;');
    const { code, stdout, stderr } = await limited(script, { argv: ['hook', 'claude', '--brief', '001 a'] });
    expect({ code, stderr, whole: stdout === text }).toEqual({ code: 12, stderr: 'hook claude --brief 001 a', whole: true });
  });

  it('has all of its output handed on, with what comes after it ended', async () => {
    // What it started has its stdout, and prints once it is gone.
    const late = "setTimeout(() => process.stdout.write(' late'), 1_000)";
    const script = decider("import { spawn } from 'node:child_process';", "process.stdout.write('early');", `spawn(process.execPath, ['-e', ${JSON.stringify(late)}], { stdio: ['ignore', 'inherit', 'ignore'], detached: true, windowsHide: true }).unref();`, "tell('answered 0\\n');");
    expect(await limited(script)).toMatchObject({ code: 0, stdout: 'early late', stderr: '' });
  });

  it('may tell no event, as where the question could not be read, and may print nothing', async () => {
    const written: string[] = [];
    const write = (text: string): number => written.push(text);
    expect(await underLimit('claude', ['hook', 'claude'], decider("tell('answered 0\\n');"), { stdout: { write }, stderr: { write } }, 60_000, 0)).toBe(0);
    expect(written).toEqual([]);
  });

  it('is ended with this process by each signal that ends it, and leaves nothing that listens, and no clock that keeps this process', async () => {
    const listening = () => ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'].map((signal) => process.listenerCount(signal));
    const before = listening();
    const [set, cleared] = [vi.spyOn(globalThis, 'setTimeout'), vi.spyOn(globalThis, 'clearTimeout')];
    const run = limited(decider("tell('answered 0\\n');"), { limitMs: 61_234 });
    expect(listening()).toEqual(before.map((count) => count + 1));
    await run;
    expect(listening()).toEqual(before);
    const clock = set.mock.results[set.mock.calls.findIndex(([, ms]) => ms === 61_234)];
    expect(cleared.mock.calls.map(([timer]) => timer)).toContain(clock!.value);
  });
});

describe('a decider that does not answer in time', () => {
  it.each<[string, string, ReturnType<typeof held>]>([
    ['before it read the question', '', held(OUT_OF_TIME)],
    ['on a write', "tell('event PreToolUse\\n');", held(OUT_OF_TIME)],
    ['on a write, with part of an answer printed', "tell('event PreToolUse\\n'); process.stdout.write('{}');", held(OUT_OF_TIME)],
    // It ended nothing by saying so: what it prints is whole once it ended.
    ['after it said that it answered', "tell('event PreToolUse\\n'); tell('answered 0\\n');", held(OUT_OF_TIME)],
    ['on what was written', "tell('event other\\n');", { code: 2, stdout: '', stderr: `spec-harness: ${OUT_OF_TIME}\n` }],
  ])('is stopped, and answered for: %s', async (_, told, answer) => {
    const { ms, ...said } = await limited(decider(told, 'hang();'), { limitMs: LIMIT });
    expect(said).toEqual(answer);
    expect(ms).toBeGreaterThan(LIMIT - 100);
    expect(ms).toBeLessThan(LIMIT + 5_000);
  });

  it('is stopped where it reads on, and lets no clock of its own run', async () => {
    const script = decider("tell('event PreToolUse\\n');", 'setTimeout(() => process.exit(0), 100);', 'for (;;);');
    expect(await limited(script, { limitMs: LIMIT })).toMatchObject(held(OUT_OF_TIME));
  });

  it('is refused in the form of another agent', async () => {
    const { stdout, stderr, code } = await limited(decider('hang();'), { owner: 'cursor', limitMs: LIMIT });
    expect({ stdout, stderr, exitCode: code }).toEqual({ ...heldResponse('cursor', `cannot check this write: ${OUT_OF_TIME}`), stderr: '' });
  });

  it('is gone as the answer is given', async () => {
    const pid = join(temp(), 'pid');
    await limited(decider("import { writeFileSync } from 'node:fs';", `writeFileSync(${JSON.stringify(pid)}, String(process.pid));`, 'hang();'), { limitMs: LIMIT });
    await vi.waitFor(() => expect(() => process.kill(Number(readFileSync(pid, 'utf8')), 0)).toThrow('ESRCH'), 10_000);
  });

  it('has had the time this process spent before it, which its clock counts from its start', async () => {
    const began = Date.now();
    const said: string[] = [];
    vi.spyOn(performance, 'now').mockReturnValue(HOOK_LIMIT_MS - LIMIT);
    await underLimit('claude', ['hook', 'claude'], decider('hang();'), { stdout: { write: () => 0 }, stderr: { write: (text) => said.push(text) } });
    expect(said).toEqual(['spec-harness: cannot check this write: the check ran out of time: it did not answer within 49 seconds, and was stopped\n']);
    expect(Date.now() - began).toBeLessThan(LIMIT + 5_000);
  });
});

describe('a decider that ends without an answer', () => {
  const ENDED = 'the check ended without an answer, by';

  it.each<[string, readonly string[], string]>([
    ['with nothing said, though its exit code says all is well', ['process.exitCode = 0;'], `${ENDED} exit code 0`],
    ['with part of an answer printed', ["tell('event PreToolUse\\n');", "process.stdout.write('{}');", 'process.exit(1);'], `${ENDED} exit code 1`],
    // As a process the engine ends does, whose memory ran out.
    ['by another exit code than it said', ["tell('event PreToolUse\\n');", "tell('answered 0\\n');", 'process.exit(134);'], `${ENDED} exit code 134`],
    ['with a line that is none of its own', ["tell('answered');", 'process.exitCode = 0;'], `${ENDED} exit code 0`],
    ['with something told before its lines', ["tell('x event PreToolUse\\nanswered 0\\n');", 'process.exitCode = 0;'], `${ENDED} exit code 0`],
    ['with something told after its lines', ["tell('event PreToolUse\\nanswered 0\\nx');", 'process.exitCode = 0;'], `${ENDED} exit code 0`],
    ['and says why', ["tell('event PreToolUse\\n');", "tell('failed the disk is full\\n(ENOSPC)');", 'process.exit(2);'], 'the disk is full\n(ENOSPC)'],
    ['and says why after it answered', ["tell('event PreToolUse\\n');", "tell('answered 0\\n');", "tell('failed late');", 'process.exit(2);'], 'late'],
  ])('is answered for: %s', async (_, lines, why) => {
    expect(await limited(decider(...lines))).toMatchObject(held(why));
  });

  it('is answered for by the event it told', async () => {
    const { stdout, code } = await limited(decider("tell('event SessionStart\\n');", "tell('failed why');", 'process.exit(2);'));
    expect({ stdout, exitCode: code, stderr: '' }).toEqual(unanswered('claude', 'SessionStart', 'why'));
  });

  it('is answered for where the engine ends it', async () => {
    const { code, stderr } = await limited(decider('process.abort();'));
    expect(code).toBe(2);
    // Its own trace is no part of the line.
    expect(stderr).toMatch(process.platform === 'win32' ? /^spec-harness: [^\n]*, by exit code 134\n$/ : /^spec-harness: [^\n]*, by SIGABRT\n$/);
  });

  it.each<[string, readonly string[], string]>([
    ['an error', ["throw new Error('no such luck');"], ': Error: no such luck'],
    ['a line of its own', ["process.stderr.write('first\\r\\n\\u001B[31mlast\\u001B[39m\\r\\n\\r\\n');", 'process.exit(1);'], ': last'],
    ['one above the lines of numbers node writes', ["process.stderr.write('last\\n 9: 0x1 a\\n10: 0x2 b\\n');", 'process.exit(1);'], ': last'],
    ['a long line', ["process.stderr.write('x'.repeat(301));", 'process.exit(1);'], `: ${'x'.repeat(300)}...`],
    ['a line as long as is said whole', ["process.stderr.write('x'.repeat(300));", 'process.exit(1);'], `: ${'x'.repeat(300)}`],
    ['a line whose cuts fall inside a character', ["process.stderr.write('x' + '\\u{1F642}'.repeat(8_192) + 'x');", 'process.exitCode = 1;'], `: \uFFFD${'\u{1F642}'.repeat(149)}\uFFFD...`],
    ['none, where the last one stands before the end that is looked at', ["process.stderr.write('last\\n' + ' x\\n'.repeat(5_462));", 'process.exitCode = 1;'], ''],
    ['the last one, where that end begins inside a character of it', ["process.stderr.write('\\u{1F642} last\\n' + ' x\\n'.repeat(5_459));", 'process.exitCode = 1;'], ': \uFFFD last'],
  ])('is answered for with the last line it wrote on stderr: %s', async (_, lines, said) => {
    expect(await limited(decider(...lines))).toMatchObject(held(`${ENDED} exit code 1${said}`));
  });

  it('is answered for where its script is not there, by the name of it', async () => {
    const script = join(temp(), 'gone.mjs');
    const { stderr } = await limited(script);
    expect(stderr).toMatch(/^spec-harness: [^\n]*, by exit code 1: Error: Cannot find module [^\n]*gone\.mjs'\n$/);
  });
});

describe('a decider that could not be started or read', () => {
  // A signal for a process with no id can reach every process of this one's
  // group, vitest among them (src/limit.ts).
  let kill: MockInstance<ChildProcess['kill']>;
  beforeEach(() => {
    kill = vi.spyOn(ChildProcess.prototype, 'kill');
  });

  /** Has what starts a process do something else, or something more. */
  const starting = (start: (this: ChildProcess, original: () => unknown) => unknown): void => {
    const prototype = ChildProcess.prototype as unknown as { spawn(...given: unknown[]): unknown };
    const { spawn: original } = prototype;
    vi.spyOn(prototype, 'spawn').mockImplementation(function (this: ChildProcess, ...given: unknown[]) {
      return start.call(this, () => original.apply(this, given));
    } as never);
  };
  const refused = (agent: Agent, why: string) => ({ ...heldResponse(agent, `cannot check this write: ${why}`), stderr: '' });
  const answered = async (owner: HookOwner, script = decider('hang();')) => {
    const { code, stdout, stderr } = await limited(script, { owner, limitMs: 20_000 });
    return { exitCode: code, stdout, stderr };
  };

  it.each<[string, () => string]>([
    ['is not there', () => join(temp(), 'no-node')],
    [
      'is no program',
      () => {
        const file = join(temp(), 'text.exe');
        writeFileSync(file, 'text');
        return file;
      },
    ],
    ['has a name that no program can have', () => 'no\0node'],
  ])('is refused in the form of the agent where node %s', async (_, program) => {
    const { execPath } = process;
    process.execPath = program();
    try {
      const { stdout, exitCode, stderr } = await answered('copilot');
      // The system's own words for it stand in the reason.
      const [start, rest] = heldResponse('copilot', 'cannot check this write: the check could not be started: |').stdout.split('|');
      expect(stdout.startsWith(start!) && stdout.endsWith(rest!)).toBe(true);
      expect({ exitCode, stderr }).toEqual({ exitCode: heldResponse('copilot', '').exitCode, stderr: '' });
      expect((await answered('claude')).stderr).toMatch(/^spec-harness: cannot check this write: the check could not be started: [^\n]+\n$/);
      expect(kill).not.toHaveBeenCalled();
    } finally {
      process.execPath = execPath;
    }
  });

  it.each(AGENTS)('is refused in the form of %s where starting it throws', async (agent) => {
    starting(() => {
      throw new Error('spawn node ENOMEM');
    });
    expect(await answered(agent)).toEqual(refused(agent, 'the check could not be started: spawn node ENOMEM'));
    expect(kill).not.toHaveBeenCalled();
  });

  it('is refused with the error of the start where that made no streams', async () => {
    starting(function () {
      process.nextTick(() => this.emit('error', new Error('spawn node EMFILE')));
    });
    expect(await answered('cursor')).toEqual(refused('cursor', 'the check could not be started: spawn node EMFILE'));
    expect(kill).not.toHaveBeenCalled();
  });

  it('is refused where it has no streams and no error says why', async () => {
    starting(() => 0);
    expect(await answered('gemini')).toEqual(refused('gemini', 'the check could not be started: it has no pipe to answer on'));
    expect(kill).not.toHaveBeenCalled();
  });

  it.each<[number, string, readonly string[]]>([
    [1, '', []],
    [2, '', []],
    [3, '', []],
    [1, ' after it answered', ["process.stdout.write('{}');", "tell('answered 0\\n');"]],
  ])('is refused, and ended, where descriptor %i of it cannot be read%s', async (fd, _, lines) => {
    const pid = join(temp(), 'pid');
    starting(function (original) {
      const code = original();
      void vi.waitFor(() => expect(existsSync(pid) && readFileSync(pid, 'utf8')).toBeTruthy(), 15_000).then(() => this.stdio[fd]!.destroy(new Error('read EIO')));
      return code;
    });
    const script = decider(...lines, "import { writeFileSync } from 'node:fs';", `writeFileSync(${JSON.stringify(pid)}, String(process.pid));`, 'hang();');
    let ended: readonly string[] = [];
    const said: string[] = [];
    const write = (text: string): void => {
      ended = kill.mock.calls.map(([signal]) => String(signal));
      said.push(text);
    };
    const exitCode = await underLimit('devin', ['hook', 'devin'], script, { stdout: { write }, stderr: { write } }, 20_000, 0);
    expect({ stdout: said.join(''), exitCode, stderr: '' }).toEqual(refused('devin', 'the check could not be read: read EIO'));
    expect(ended).toEqual(['SIGKILL']);
    await vi.waitFor(() => expect(() => process.kill(Number(readFileSync(pid, 'utf8')), 0)).toThrow('ESRCH'), 10_000);
  });

  it('is answered for by the event it told, where what it printed cannot be read', async () => {
    const script = decider("tell('event Stop\\n'); tell('answered 0\\n'); process.stdout.write('{}');");
    const { concat } = Buffer;
    vi.spyOn(Buffer, 'concat').mockImplementation((list, length) => {
      if (String(list[0]) === '{}') throw new Error('too long');
      return concat(list, length);
    });
    expect(await answered('codex', script)).toEqual(refused('codex', 'the check could not be read: too long'));
    expect(await answered('claude', script)).toEqual(unanswered('claude', 'Stop', 'the check could not be read: too long'));
  });

  it('is refused all the same where it cannot be ended', async () => {
    kill.mockImplementation(() => {
      throw new Error('kill EPERM');
    });
    const script = decider('setTimeout(() => {}, 4_000);');
    // What keeps this process running: a child it waits for and the pipes to one.
    const kept = (what: 'ProcessWrap' | 'PipeWrap') => process.getActiveResourcesInfo().filter((name) => name === what).length;
    await vi.waitFor(() => expect(kept('ProcessWrap'), 'the children of the tests before').toBe(0), 10_000);
    const before = kept('PipeWrap');
    const { ms, ...said } = await limited(script, { owner: 'cursor', limitMs: LIMIT });
    // Well before the child ends by itself.
    await vi.waitFor(() => {
      expect(kept('ProcessWrap')).toBe(0);
      expect(kept('PipeWrap')).toBeLessThanOrEqual(before);
    }, 1_000);
    expect({ stdout: said.stdout, exitCode: said.code, stderr: said.stderr }).toEqual(refused('cursor', OUT_OF_TIME));
    expect(ms).toBeLessThan(LIMIT + 2_000);
  });
});

describe('a run its caller gives up', () => {
  it.each<[NodeJS.Signals, number]>([
    ['SIGINT', 130],
    ['SIGTERM', 143],
  ])('takes what decides with it, on %s', async (signal, code) => {
    const pid = join(temp(), 'pid');
    const before = process.listeners(signal);
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const run = limited(decider("import { writeFileSync } from 'node:fs';", `writeFileSync(${JSON.stringify(pid)}, String(process.pid));`, 'hang();'));
    await vi.waitFor(() => expect(existsSync(pid) && readFileSync(pid, 'utf8')).toBeTruthy(), 20_000);
    const [listener] = process.listeners(signal).filter((one) => !before.includes(one));
    listener!(signal);
    expect(exit).toHaveBeenCalledWith(code);
    expect((await run).stderr).toBe('spec-harness: cannot check this write: the check ended without an answer, by SIGKILL\n');
    expect(() => process.kill(Number(readFileSync(pid, 'utf8')), 0)).toThrow('ESRCH');
  });
});

describe('the decider', () => {
  const question = (event: string) => JSON.stringify({ hook_event_name: event, tool_name: 'Read', tool_input: {}, cwd: temp() });
  async function told(argv: readonly string[], stdin: string): Promise<{ readonly code: number; readonly lines: readonly string[]; readonly printed: string }> {
    const lines: string[] = [];
    let printed = '';
    const out = { write: (text: string) => (printed += text) };
    const code = await decide(argv, { stdout: out, stderr: out, cwd: temp(), env: {}, stdin: async () => stdin }, (line) => lines.push(line));
    return { code, lines, printed };
  }

  it('is the command line, and tells the event of the question as it is read, and the answer as it is given', async () => {
    expect(await told(['hook', 'claude'], question('PreToolUse'))).toEqual({ code: 0, lines: ['event PreToolUse\n', 'answered 0\n'], printed: '' });
    expect(await told(['hook', 'claude'], question('Stop'))).toMatchObject({ lines: ['event Stop\n', 'answered 0\n'] });
    expect((await told(['hook', 'claude'], question('SessionStart'))).lines[0]).toBe('event SessionStart\n');
  });

  it('tells no other event by its name, which could hold a line', async () => {
    expect((await told(['hook', 'claude'], question('PostToolUse'))).lines[0]).toBe('event other\n');
    expect((await told(['hook', 'claude'], question('a\nanswered 0\n'))).lines).toEqual(['event other\n', 'answered 0\n']);
  });

  it('tells no event of a question it cannot read, which it answers', async () => {
    expect(await told(['hook', 'claude'], 'no question')).toMatchObject({ code: 0, lines: ['answered 0\n'] });
    expect(await told(['hook', 'nobody'], '')).toMatchObject({ code: 2, lines: ['answered 2\n'], printed: expect.stringContaining('hook takes') as string });
  });

  it('says what ended it in the words of the error, or of what was thrown', () => {
    expect(failure(new Error('no space'))).toBe('failed no space');
    expect(failure('text')).toBe('failed text');
  });
});

describe('the hook as an agent starts it', () => {
  let repo: Repository;
  /** The built hook with a limit of this many milliseconds, where bin/spec-harness.js gives none. */
  let start: (limitMs: number) => string;

  beforeAll(() => {
    if (!existsSync(join(ROOT, 'dist', 'limit.js'))) throw new Error('dist/limit.js is missing: run "npm run build" before the suite');
    // A row that allows the write, and a base that lists a signer, so that
    // the brief is read as HEAD has it.
    const rulings = '## Rulings\n\n| id | paths | decision | note |\n| --- | --- | --- | --- |\n| R-001-1 | `src/db/**` | allow | n |\n';
    repo = repository({
      [BRIEF_FILE]: brief({ affected: ['src/auth/**'], protected: ['src/db/**'], body: rulings }),
      'src/db/schema.ts': 'table;\n',
      '.github/allowed_signers': 'a@example.com namespaces="git" ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGtQUDZWhs8k/cvAw9yvIZ8xSV4FzrRbRUQ1o4rqxa1w\n',
    });
    repo.git('checkout', '-q', '-b', 'brief/001-rotate');
    const directory = temp();
    const url = JSON.stringify(pathToFileURL(join(ROOT, 'dist', 'limit.js')).href);
    start = (limitMs) => {
      const file = join(directory, `start-${limitMs}.mjs`);
      writeFileSync(file, `import { underLimit } from ${url};\nprocess.exitCode = await underLimit(process.argv[3], process.argv.slice(2), ${JSON.stringify(join(ROOT, 'bin', 'decide.js'))}, process, ${limitMs});\n`);
      return file;
    };
  });

  const question = (): string =>
    JSON.stringify({ session_id: 's', tool_use_id: 'toolu_1', cwd: repo.root, hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: join(repo.root, 'src/db/schema.ts'), old_string: 'a', new_string: 'b' } });
  const env = (): NodeJS.ProcessEnv => ({ ...process.env, CLAUDE_PROJECT_DIR: repo.root, SPEC_BRIEF: '' });

  it('answers a question as the command line does, byte for byte', async () => {
    const run = (script: string): Captured => {
      const { status, stdout, stderr } = spawnSync(process.execPath, [script, 'hook', 'claude'], { cwd: repo.root, env: env(), input: question(), encoding: 'utf8' });
      return { code: status ?? -1, stdout, stderr };
    };
    let stdout = '';
    const direct = await decide(['hook', 'claude'], { stdout: { write: (text) => (stdout += text) }, stderr: { write: () => 0 }, cwd: repo.root, env: env(), stdin: async () => question() }, () => {});
    expect(JSON.parse(stdout)).toMatchObject({ hookSpecificOutput: { permissionDecision: 'deny' } });
    expect(run(BIN)).toEqual({ code: direct, stdout, stderr: '' });
  });

  it('holds a write where reading the brief does not end, in time', () => {
    // Loaded before either script: in the decider alone, the reading of a
    // row does not end.
    const endless = "if (process.argv[1].endsWith('decide.js')) { const { split } = String.prototype; String.prototype.split = function (...by) { while (by[0] === '|'); return split.apply(this, by); }; }";
    const { status, stdout, stderr } = spawnSync(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(endless)}`, start(4_000), 'hook', 'claude'], { cwd: repo.root, env: env(), input: question(), encoding: 'utf8' });
    expect({ status, stdout, stderr }).toEqual({ status: 2, stdout: '', stderr: 'spec-harness: cannot check this write: the check ran out of time: it did not answer within 4 seconds, and was stopped\n' });
  });

  it.each<HookOwner>(['copilot', 'claude'])('has the shipped launcher hold it to the limit, for %s', (owner) => {
    // Loaded before either script: the clock of the launcher is 47 seconds
    // on, and the decider does not end.
    const later = "if (process.argv[1].endsWith('decide.js')) { while (true); } else { const now = performance.now.bind(performance); performance.now = () => now() + 47_000; }";
    const { status, stdout, stderr } = spawnSync(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(later)}`, BIN, 'hook', owner], { cwd: repo.root, env: env(), input: '{}', encoding: 'utf8', timeout: 25_000 });
    expect({ exitCode: status, stdout, stderr }).toEqual(unanswered(owner, null, 'the check ran out of time: it did not answer within 49 seconds, and was stopped'));
  });

  it('ends with exit 2 where the refusal finds stdout closed', async () => {
    const child = spawn(process.execPath, [BIN, 'hook', 'copilot'], { cwd: repo.root, env: env(), stdio: 'pipe' });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    child.stdout.destroy();
    child.stdin.end('no question');
    const code = await new Promise((resolve) => child.once('close', resolve));
    expect({ code, stderr }).toEqual({ code: 2, stderr: 'spec-harness: stdout was closed before all of the output was written\n' });
  });

  it('answers a question that never comes', async () => {
    const child = spawn(process.execPath, [start(2_000), 'hook', 'devin'], { cwd: repo.root, env: env(), stdio: ['pipe', 'pipe', 'inherit'] });
    let stdout = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
    const code = await new Promise((resolve) => child.once('close', resolve));
    child.stdin.destroy();
    expect({ stdout, exitCode: code }).toEqual(heldResponse('devin', 'cannot check this write: the check ran out of time: it did not answer within 2 seconds, and was stopped'));
  });

  it('answers with what ended the decider, where nothing awaited the error', () => {
    // Loaded before either script, and at work in the decider alone.
    const thrown = "if (process.argv[1].endsWith('decide.js')) setTimeout(() => { throw new Error('thrown by a timer'); }, 200);";
    const { status, stdout, stderr } = spawnSync(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(thrown)}`, BIN, 'hook', 'claude'], { cwd: repo.root, env: env(), stdio: ['pipe', 'pipe', 'pipe'], input: undefined, encoding: 'utf8', timeout: 15_000 });
    expect({ status, stdout, stderr }).toEqual({ status: 2, stdout: '', stderr: 'spec-harness: cannot check this write: thrown by a timer\n' });
  });

  it('has its limit over the budget of what it starts, and under the 50 seconds that the references give a run', () => {
    expect(HOOK_LIMIT_MS).toBeGreaterThan(HOOK_BUDGET_MS);
    expect(HOOK_LIMIT_MS).toBeLessThan(HOOK_ANSWERED_MS);
    expect(HOOK_ANSWERED_MS).toBe(50_000);
  });
});
