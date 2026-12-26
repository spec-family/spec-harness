/**
 * The line init writes for an agent whose hooks name no project's directory,
 * read from the file init wrote and run by the shells those agents run it
 * through. Each of them runs the tool where a hook fails, so a line that
 * cannot start the guard has to refuse the write itself, and one that starts
 * it has to let an honest write go ahead: a test that sees only refusals
 * passes a line that refuses everything (ADR-0012, amended 2026-12-24).
 */

import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { AGENT_HOOKS } from '../../src/configure.js';
import { brief, BRIEF_FILE, cleanup, cli, git, installHarness, parsed, repository } from './helpers.js';

afterAll(cleanup);

const ALLOWED = 'src/a.ts';
const PROTECTED = 'db/schema.sql';
/** An install nearer to a session below the top than the project's own, spelled as no file on disk is. */
const NEARER = 'packages/a/Node_Modules/@Spec-Family/spec-harness/bin/spec-harness.js';
const SCRIPT = 'node_modules/@spec-family/spec-harness/bin/spec-harness.js';

type Entry = { command: string; commandWindows?: string; hooks?: Entry[] };

/** Each agent's question before a write of `file`, as its hooks reference has it, and its refusal in the answer. */
const AGENTS = {
  codex: {
    ask: (cwd: string, file: string) => ({ session_id: 's', cwd, hook_event_name: 'PreToolUse', tool_name: 'apply_patch', tool_input: { command: `*** Begin Patch\n*** Update File: ${file}\n@@\n-a\n+b\n*** End Patch` } }),
    refused: { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: expect.any(String) } },
  },
  cursor: {
    ask: (cwd: string, file: string) => ({ conversation_id: 'c', cursor_version: '2.0', hook_event_name: 'preToolUse', cwd, workspace_roots: [cwd], tool_name: 'Write', tool_input: { file_path: file, content: 'b' } }),
    refused: { permission: 'deny', user_message: expect.any(String), agent_message: expect.any(String) },
  },
  gemini: {
    ask: (cwd: string, file: string) => ({ session_id: 's', cwd, hook_event_name: 'BeforeTool', tool_name: 'write_file', tool_input: { file_path: file, content: 'b' } }),
    refused: { decision: 'deny', reason: expect.any(String) },
  },
  devin: {
    ask: (cwd: string, file: string) => ({ session_id: 's', cwd, prompt_id: 'p', hook_event_name: 'PreToolUse', tool_name: 'write', tool_input: { path: file, content: 'b' } }),
    refused: { decision: 'block', reason: expect.any(String) },
  },
};
type Name = keyof typeof AGENTS;
const NAMES = Object.keys(AGENTS) as Name[];

type Shell = 'sh' | 'powershell' | 'cmd';
/** git's own sh on Windows, where another program's may stand first on the PATH; cmd.exe reads Codex's second line alone. */
const SHELLS: readonly Shell[] = process.platform === 'win32' ? ['sh', 'powershell', 'cmd'] : ['sh'];

function started(shell: Shell, line: string): [string, string[]] {
  if (shell === 'cmd') return ['cmd.exe', ['/d', '/c', line]];
  if (shell === 'powershell') return ['powershell', ['-NoProfile', '-NonInteractive', '-Command', line]];
  return [process.platform === 'win32' ? resolve(git(process.cwd(), '--exec-path'), '..', '..', '..', 'bin', 'sh.exe') : 'sh', ['-c', line]];
}

/** A round of a brief in a project with each agent's directory, set up by init, and the line each agent is given in each shell. */
async function project(): Promise<{ root: string; line: (agent: Name, shell: Shell) => string }> {
  const { root } = repository({ [BRIEF_FILE]: brief({ affected: ['src/**'], protected: ['db/**'] }), [ALLOWED]: 'a\n', [PROTECTED]: 'table;\n', 'packages/a/x.txt': 'x\n' });
  installHarness(root);
  for (const directory of ['.codex', ...AGENT_HOOKS.map((agent) => agent.directory)]) mkdirSync(join(root, directory));
  expect((await cli(['init', '--write'], root)).code).toBe(0);
  git(root, 'checkout', '-q', '-b', 'brief/001-rotate');
  const json = (file: string): Record<string, unknown> => JSON.parse(readFileSync(join(root, file), 'utf8'));
  const under = (file: string, event: string): Entry => (json(file)['hooks'] as Record<string, Entry[]>)[event]![0]!;
  const entries: Record<Name, Entry> = {
    codex: under('.codex/hooks.json', 'PreToolUse').hooks![0]!,
    cursor: under('.cursor/hooks.json', 'preToolUse'),
    gemini: under('.gemini/settings.json', 'BeforeTool').hooks![0]!,
    devin: (json('.devin/hooks.v1.json')['PreToolUse'] as Entry[])[0]!.hooks![0]!,
  };
  return { root, line: (agent, shell) => (shell === 'cmd' ? entries[agent].commandWindows! : entries[agent].command) };
}

type Run = { agent: Name; shell: Shell; from: string; file: string };

/** Every run's answer, four processes at once: they are the test's whole time, and more of them take a small machine's memory. */
async function answers({ root, line }: Awaited<ReturnType<typeof project>>, runs: readonly Run[], more: NodeJS.ProcessEnv = {}): Promise<{ run: Run; code: number | null; stdout: string; stderr: string }[]> {
  const env = { ...process.env, SPEC_BRIEF: '', ...more };
  const answer = (run: Run) =>
    new Promise<{ run: Run; code: number | null; stdout: string; stderr: string }>((done, failed) => {
      const cwd = join(root, run.from);
      const [program, args] = started(run.shell, line(run.agent, run.shell));
      const child = spawn(program, args, { cwd, env, windowsVerbatimArguments: run.shell === 'cmd', timeout: 60_000 });
      const said = { stdout: '', stderr: '' };
      child.stdout.setEncoding('utf8').on('data', (text) => (said.stdout += text));
      child.stderr.setEncoding('utf8').on('data', (text) => (said.stderr += text));
      child.on('error', failed).on('close', (code) => done({ run, code, ...said }));
      // A line that ends before it reads its question closes the pipe.
      child.stdin.on('error', () => {}).end(JSON.stringify(AGENTS[run.agent].ask(cwd, join(root, run.file))));
    });
  const left = [...runs];
  const all: Awaited<ReturnType<typeof answer>>[] = [];
  const worker = async (): Promise<void> => {
    for (let run = left.shift(); run !== undefined; run = left.shift()) all.push(await answer(run));
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  return all;
}

/** The files init writes the lines into, by the names doctor gives them. */
const FILES: Record<Name, string> = { codex: '.codex/hooks.json', cursor: '.cursor/hooks.json', gemini: '.gemini/settings.json', devin: '.devin/hooks.v1.json' };

/** Each agent in each shell that runs its line. */
const EACH = NAMES.flatMap((agent) => SHELLS.filter((shell) => shell !== 'cmd' || agent === 'codex').map((shell) => ({ agent, shell })));
/** Each agent once, and each other shell once: a state that does not depend on the pair. */
const ONCE = EACH.filter(({ agent, shell }) => shell === 'sh' || agent === 'codex');

describe('the line init writes for Codex, Cursor, Gemini CLI and Devin, run by a shell', () => {
  it('starts the guard from the top of the project and from a directory below it: an honest write goes ahead, one the brief protects is refused, and so is an install nearer to the session', async () => {
    const at = await project();
    const runs = [...EACH.map((each) => ({ ...each, from: 'packages/a' })), ...ONCE.filter(({ agent }) => agent === 'codex').map((each) => ({ ...each, from: '.' }))].flatMap((each) => [
      { ...each, file: ALLOWED },
      { ...each, file: PROTECTED },
    ]);
    runs.push({ agent: 'gemini', shell: 'sh', from: 'packages/a', file: NEARER });
    const all = await answers(at, runs);
    expect(all).toHaveLength(runs.length);
    for (const { run, code, stdout, stderr } of all) {
      const label = JSON.stringify({ run, stdout, stderr });
      expect(code, label).toBe(0);
      if (run.file === ALLOWED) expect(stdout, label).toBe('');
      else {
        expect(JSON.parse(stdout), label).toEqual(AGENTS[run.agent].refused);
        expect(stdout, label).toContain(run.file === NEARER ? `${NEARER} is a file spec-harness's guard runs on` : 'brief 001 does not empower this round to change db/schema.sql');
      }
    }
  });

  it.each([
    ['no project above it is installed', EACH, 'spec-harness is not installed in this directory or above it', (root: string) => rmSync(join(root, 'node_modules'), { recursive: true })],
    ['the script is not JavaScript', ONCE, 'spec-harness ended without an answer', (root: string) => writeFileSync(join(root, SCRIPT), 'this is no script\n')],
    ['what the script loads is gone', ONCE, 'spec-harness ended without an answer', (root: string) => writeFileSync(join(root, SCRIPT), "await import('../dist/gone.js');\n")],
    ['git cannot read the repository', ONCE, 'git names no work tree', (root: string) => writeFileSync(join(root, '.git', 'HEAD'), 'junk\n')],
    ["git's directory was moved away", ONCE, 'git names no work tree', (root: string) => renameSync(join(root, '.git'), join(root, '.g'))],
  ] as const)('refuses every write in the agent\'s own form where %s', async (_, each, why, breaks) => {
    const at = await project();
    breaks(at.root);
    const all = await answers(at, each.map((one) => ({ ...one, from: 'packages/a', file: ALLOWED })));
    expect(all).toHaveLength(each.length);
    for (const { run, code, stdout, stderr } of all) {
      const label = JSON.stringify({ run, stdout, stderr });
      expect(code, label).toBe(0);
      expect(JSON.parse(stdout), label).toEqual(AGENTS[run.agent].refused);
      expect(stdout, label).toContain('cannot check this write');
      expect(stdout, label).toContain(why);
    }
  });

  // Linux and macOS let a directory go under the session that has it, and
  // process.cwd() then throws; Windows does not, so a module loaded first has
  // it throw on each.
  it('refuses every write in the agent\'s own form where the session\'s directory is gone', async () => {
    const at = await project();
    writeFileSync(join(at.root, 'gone.cjs'), "process.cwd = () => { throw new Error('ENOENT: no such file or directory, uv_cwd'); };\n");
    const all = await answers(at, ONCE.map((one) => ({ ...one, from: 'packages/a', file: ALLOWED })), { NODE_OPTIONS: `--require "${join(at.root, 'gone.cjs').replaceAll('\\', '/')}"` });
    expect(all).toHaveLength(ONCE.length);
    for (const { run, code, stdout, stderr } of all) {
      const label = JSON.stringify({ run, stdout, stderr });
      expect(code, label).toBe(0);
      expect(JSON.parse(stdout), label).toEqual(AGENTS[run.agent].refused);
      expect(stdout, label).toContain('cannot check this write: spec-harness ended without an answer');
      expect(stderr, label).toContain('uv_cwd');
    }
  });

  it('takes the place of the line of an earlier release, which doctor names, once init --write runs again', async () => {
    const { root } = await project();
    const now = Object.fromEntries(NAMES.map((agent) => [agent, readFileSync(join(root, FILES[agent]), 'utf8')]));
    for (const agent of NAMES) {
      const command = JSON.stringify(`node "$(git rev-parse --show-toplevel)/${SCRIPT}" hook ${agent}`);
      const before = now[agent]!.replace(/"command": ".*"/, () => `"command": ${command}`).replace(/"commandWindows": ".*"/, () => `"commandWindows": "node ${SCRIPT} hook codex"`);
      expect(before, agent).not.toBe(now[agent]);
      writeFileSync(join(root, FILES[agent]), before);
    }
    const said = async () => parsed<{ agents: { agent: string; file: string; guarded: boolean; note: string | null }[] }>(await cli(['doctor', '--format', 'json'], root)).agents;
    const rows = await said();
    expect(rows.map(({ agent, file, guarded }) => ({ agent, file, guarded }))).toEqual(NAMES.map((agent) => ({ agent, file: FILES[agent], guarded: true })));
    for (const { file, note } of rows) expect(note).toContain(`the line of ${file} asks git where the project is, and where git names no work tree it runs no guard`);
    const pretty = (await cli(['doctor'], root)).stdout;
    for (const { note } of rows) expect(pretty).toContain(`\nagents  ${note}\n`);
    const written = await cli(['init', '--write'], root);
    for (const agent of NAMES) {
      expect(written.stdout).toContain(`update  ${FILES[agent]}\n`);
      expect(readFileSync(join(root, FILES[agent]), 'utf8'), agent).toBe(now[agent]);
    }
    expect((await said()).map(({ agent, note }) => [agent, note])).toEqual(NAMES.filter((agent) => agent !== 'codex').map((agent) => [agent, null]));
    expect((await cli(['doctor'], root)).stdout).not.toContain('\nagents  ');
  });
});
