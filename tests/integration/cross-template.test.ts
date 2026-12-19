/**
 * A branch two templates read as two briefs, through each command that asks
 * which brief a round works on: `brief-1_y/brief-5` is read as brief 1 by
 * `brief-{id}` and as brief 5 by `*\/brief-{id}`, and 0.29.0 took whichever
 * came first (ADR-0004, amended in 0.30.0).
 */

import { rmSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { tools } from '../../src/server.js';
import { openWorkspace, parseOptions } from '../../src/workspace.js';
import { brief, BRIEF_FILE, cleanup, cli, parsed, repository, type Repository } from './helpers.js';

afterAll(cleanup);

const BRANCH = 'brief-1_y/brief-5';
const PROBLEM = 'the branch names more than one brief spec-brief knows, 1 and 5, and a round works on one';
const MEND = 'Fix the brief or the branch before writing.';
const PREMISE = ['## The Defect, Measured', '', '<!-- @assert-count target="src" symbol="legacyCall" min="1" -->', ''].join('\n');

/** Briefs 001 and, where `five`, 005, with brief 001's premise broken, on `branch`. */
function onBranch(five: boolean, branch = BRANCH, config: Record<string, unknown> = {}): Repository {
  const repo = repository(
    {
      [BRIEF_FILE]: brief({ affected: ['src/**'], body: PREMISE }),
      ...(five ? { 'briefs/005_next.md': brief({ title: '005 - Next' }) } : {}),
      'src/a.ts': 'modernCall();\n',
    },
    config,
  );
  repo.git('checkout', '-q', '-b', branch);
  return repo;
}

async function hook(repo: Repository): Promise<{ code: number; stdout: string; stderr: string }> {
  const write = JSON.stringify({ cwd: repo.root, hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: join(repo.root, 'src', 'a.ts') } });
  return cli(['hook', 'claude'], repo.root, { stdin: write, env: { CLAUDE_PROJECT_DIR: repo.root } });
}

describe('a branch two templates read as two briefs', () => {
  const both = onBranch(true);

  it('holds every write in the hook, naming both', async () => {
    expect(await hook(both)).toEqual({ code: 2, stdout: '', stderr: `spec-harness: ${PROBLEM}. ${MEND}\n` });
  });

  it('fails doctor, which says the first id beside the problem', async () => {
    const result = await cli(['doctor', '--format', 'json'], both.root);
    expect(result.code).toBe(1);
    expect(parsed(result)).toMatchObject({ brief: '1', briefProblem: PROBLEM });
  });

  it('refuses context and audit, exit 2', async () => {
    for (const command of ['context', 'audit']) {
      expect(await cli([command], both.root), command).toEqual({ code: 2, stdout: '', stderr: `spec-harness: ${PROBLEM}\n` });
    }
  });

  it('reads no round in premises, so the premise of brief 1 is not retired', async () => {
    const result = await cli(['premises', '--format', 'json'], both.root);
    expect(result).toMatchObject({ code: 1, stderr: '' });
    expect(parsed<{ findings: { rule: string }[] }>(result).findings.map((f) => f.rule)).toEqual(['stale-premise']);
    // With brief 5 not listed, the branch is brief 1's round, and retires it.
    const one = await cli(['premises', '--format', 'json'], onBranch(false).root);
    expect(one).toMatchObject({ code: 0, stderr: '' });
    expect(parsed<{ findings: { rule: string }[] }>(one).findings.map((f) => f.rule)).toEqual(['premise-retired']);
  });

  it("refuses the MCP server's round and holds a path in check_path", async () => {
    const workspace = await openWorkspace(parseOptions(['mcp']), { stdout: { write: () => true }, stderr: { write: () => true }, cwd: both.root, env: {} });
    const call = (name: string, args: Record<string, unknown>) => tools(workspace, {}).find((t) => t.descriptor.name === name)!.call(args as never);
    expect(await call('start_round', {})).toEqual({ text: PROBLEM, isError: true });
    expect((await call('check_path', { paths: ['src/a.ts'] })).text).toBe(`deny: ${PROBLEM}. Next: fix the brief or the branch before writing`);
  });

  it('is refused under the templates a repository configures as under the defaults', async () => {
    const configured = onBranch(true, 'fix-1_y/brief-5', { branches: ['fix-{id}', '*/brief-{id}'] });
    expect(await hook(configured)).toEqual({ code: 2, stdout: '', stderr: `spec-harness: ${PROBLEM}. ${MEND}\n` });
    expect((await cli(['doctor'], configured.root)).code).toBe(1);
  });
});

describe('a branch whose first template reads an archived brief and a later one a live brief', () => {
  it('is no closed round: audit --if-round and doctor fail, where 0.29.0 passed both', async () => {
    // Brief 1 is live where the branch starts and archived on it, as a round
    // closes: 0.29.0 read the branch as brief 1's closed round, and both
    // exited 0.
    const repo = repository({ 'briefs/001_old.md': brief({ title: '001 - Old' }), 'briefs/002_next.md': brief({ title: '002 - Next' }) });
    repo.git('checkout', '-q', '-b', 'brief-1/brief-2');
    rmSync(join(repo.root, 'briefs/001_old.md'));
    repo.write('briefs/archive/001_old.md', brief({ title: '001 - Old', status: 'archived' }));
    repo.commit('archive brief 1');
    const problem = 'the branch names more than one brief spec-brief knows, 1 and 2, and a round works on one';
    expect(await cli(['audit', '--if-round'], repo.root)).toEqual({ code: 2, stdout: '', stderr: `spec-harness: ${problem}\n` });
    const doctor = await cli(['doctor', '--format', 'json'], repo.root);
    expect(doctor.code).toBe(1);
    expect(parsed(doctor)).toMatchObject({ brief: '1', briefProblem: problem });
  });
});
