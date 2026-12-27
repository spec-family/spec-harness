import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { brief, BRIEF_FILE, cleanup, cli, parsed, repository, siblings, SPEC_BRIEF, temp, withEnvironment, write, type Repository } from './helpers.js';

afterAll(cleanup);

let repo: Repository;

beforeAll(() => {
  repo = repository({
    [BRIEF_FILE]: brief({ affected: ['src/auth/**'], protected: ['src/db/**'] }),
    'src/db/schema.ts': 'table;\n',
    'src/db/old.ts': 'old;\n',
    'src/auth/a.ts': 'a;\n',
    'README.md': '# x\n',
  });
  repo.git('checkout', '-q', '-b', 'brief/001-rotate');
});

function hookInput(event: string, tool: string, input: Record<string, unknown>, cwd: string = repo.root): string {
  return JSON.stringify({ session_id: 's', transcript_path: '/t', cwd, hook_event_name: event, tool_name: tool, tool_input: input });
}

async function claude(stdin: string, options: { cwd?: string; env?: Record<string, string>; root?: string } = {}) {
  return cli(['hook', 'claude', ...(options.root === undefined ? [] : ['--root', options.root])], options.cwd ?? repo.root, {
    stdin,
    env: options.env ?? {},
  });
}

describe('hook claude', () => {
  it('refuses a write to a protected file before it happens, with the next step', async () => {
    const result = await claude(hookInput('PreToolUse', 'Write', { file_path: join(repo.root, 'src', 'db', 'schema.ts'), content: 'x' }));
    expect(result.code).toBe(0);
    const answer = JSON.parse(result.stdout) as { hookSpecificOutput: { hookEventName: string; permissionDecision: string; permissionDecisionReason: string } };
    expect(answer.hookSpecificOutput.hookEventName).toBe('PreToolUse');
    expect(answer.hookSpecificOutput.permissionDecision).toBe('deny');
    expect(answer.hookSpecificOutput.permissionDecisionReason).toContain('brief 001 does not empower this round to change src/db/schema.ts');
    expect(answer.hookSpecificOutput.permissionDecisionReason).toContain('Next: if the round cannot be done without it');
  });

  it('reads the path an Edit, a MultiEdit or a NotebookEdit names, relative to the session', async () => {
    for (const [tool, input] of [
      ['Edit', { file_path: 'src/db/schema.ts', old_string: 'a', new_string: 'b' }],
      ['MultiEdit', { file_path: 'src/db/schema.ts', edits: [] }],
      ['NotebookEdit', { notebook_path: 'src/db/n.ipynb', new_source: 'x' }],
      ['Write', { path: 'src/db/new.ts', content: 'x' }],
    ] as const) {
      const result = await claude(hookInput('PreToolUse', tool, input));
      expect(JSON.parse(result.stdout).hookSpecificOutput.permissionDecision, tool).toBe('deny');
    }
    const fromSrc = await claude(hookInput('PreToolUse', 'Edit', { file_path: 'db/schema.ts' }, join(repo.root, 'src')));
    expect(JSON.parse(fromSrc.stdout).hookSpecificOutput.permissionDecision).toBe('deny');
  });

  it('says nothing before a write in scope, or outside it when only warning: never "allow"', async () => {
    for (const path of ['src/auth/a.ts', 'README.md', BRIEF_FILE]) {
      expect(await claude(hookInput('PreToolUse', 'Write', { file_path: path }))).toEqual({ code: 0, stdout: '', stderr: '' });
    }
  });

  it('warns the model after a write outside the scope, and says nothing after one inside it', async () => {
    const warned = await claude(hookInput('PostToolUse', 'Write', { file_path: 'README.md' }));
    expect(warned.code).toBe(0);
    expect(JSON.parse(warned.stdout)).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PostToolUse',
        additionalContext:
          "spec-harness: README.md is outside brief 001's scope, which covers src/auth/**. Next: if the round needs it, say so in briefs/001_rotate-tokens.md and add it to affectedFiles; the archive reports every file outside the scope that the round commits.",
      },
    });
    expect((await claude(hookInput('PostToolUse', 'Write', { file_path: 'src/auth/a.ts' }))).stdout).toBe('');
  });

  it('refuses a write to a file the guard runs on where protectHarness says deny or is not set, and warns of it where it is null', async () => {
    for (const config of [{ protectHarness: 'deny' }, {}]) {
      const guarded = repository({ [BRIEF_FILE]: brief({ affected: ['src/**'] }) }, config);
      guarded.git('checkout', '-q', '-b', 'brief/001-rotate');
      for (const path of [join(guarded.root, '.claude', 'settings.json'), join(guarded.root, '.git', 'hooks', 'pre-commit'), '.spec-harness.json']) {
        const result = await claude(hookInput('PreToolUse', 'Write', { file_path: path }, guarded.root), { cwd: guarded.root });
        const answer = JSON.parse(result.stdout) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } };
        expect(answer.hookSpecificOutput.permissionDecision, path).toBe('deny');
        expect(answer.hookSpecificOutput.permissionDecisionReason, path).toContain("is a file spec-harness's guard runs on or takes its trust from");
      }
    }
    const open = repository({ [BRIEF_FILE]: brief({ affected: ['src/**'] }) }, { protectHarness: null });
    open.git('checkout', '-q', '-b', 'brief/001-rotate');
    const warned = await claude(hookInput('PostToolUse', 'Write', { file_path: '.claude/settings.local.json' }, open.root), { cwd: open.root });
    expect(JSON.parse(warned.stdout).hookSpecificOutput.additionalContext).toContain('"protectHarness" is null in .spec-harness.json, which turns its protection off');
  });

  it("says to the person that another agent's write is not checked, and holds nothing for it (ADR-0012)", async () => {
    const said = (agent: string, hook: string) =>
      `${JSON.stringify({ systemMessage: `spec-harness: the hook input is not one hook claude checks: ${agent}; hook claude checks the writes of Claude Code's Edit, Write, MultiEdit and NotebookEdit alone, so this one is not checked: ${hook}, checks that agent's, and spec-harness init --write writes it where the directory is` })}\n`;
    const protectedFile = join(repo.root, 'src', 'db', 'schema.ts');
    expect(await claude(JSON.stringify({ cursor_version: '1.7.2', hook_event_name: 'preToolUse', tool_name: 'Write', tool_input: { file_path: protectedFile } }))).toEqual({ code: 0, stdout: said("it carries cursor_version, as Cursor's does", 'hook cursor, from .cursor/hooks.json'), stderr: '' });
    expect(await claude(JSON.stringify({ toolName: 'edit', toolArgs: JSON.stringify({ path: protectedFile }), cwd: repo.root }))).toEqual({ code: 0, stdout: said("it carries toolName, as GitHub Copilot's does", 'hook copilot, from .github/hooks/spec-harness.json'), stderr: '' });
    expect(await claude(hookInput('PreToolUse', 'apply_patch', { command: ['*** Begin Patch', '*** Update File: src/db/schema.ts', '*** End Patch', ''].join('\n') }))).toEqual({ code: 0, stdout: said("its tool apply_patch carries a patch, as Codex's apply_patch does", 'hook codex, from .codex/hooks.json'), stderr: '' });
  });

  it('holds every write but one to the brief, where spec-brief says it cannot read the brief whole, and says so as the session starts', async () => {
    // spec-brief as installed, but for its list, which says a field it could not read.
    const problems = [{ rule: 'field', field: 'protectedFiles', line: 6, message: '"protectedFiles" is an inline list with no closing ]' }];
    const fake = temp();
    write(
      fake,
      'spec-brief.mjs',
      [
        "import { spawnSync } from 'node:child_process';",
        'const args = process.argv.slice(2);',
        `const run = spawnSync(process.execPath, [${JSON.stringify(SPEC_BRIEF)}, ...args], { encoding: 'utf8' });`,
        "if (args[0] === 'list' && run.status === 0) {",
        '  const listed = JSON.parse(run.stdout);',
        `  for (const row of listed.briefs) row.problems = ${JSON.stringify(problems)};`,
        '  process.stdout.write(JSON.stringify(listed));',
        '} else process.stdout.write(run.stdout);',
        'process.stderr.write(run.stderr);',
        'process.exit(run.status ?? 1);',
        '',
      ].join('\n'),
    );
    const torn = repository({ [BRIEF_FILE]: brief({ affected: ['src/**'] }), 'src/a.ts': 'a;\n' }, { tools: { ...siblings(), 'spec-brief': ['node', join(fake, 'spec-brief.mjs')] } });
    torn.git('checkout', '-q', '-b', 'brief/001-rotate');
    const said = 'spec-brief cannot read brief 001 whole, so what it protects cannot be told: "protectedFiles" is an inline list with no closing ] (line 6)';
    const held = await claude(hookInput('PreToolUse', 'Write', { file_path: join(torn.root, 'src', 'a.ts') }, torn.root), { cwd: torn.root });
    expect(JSON.parse(held.stdout).hookSpecificOutput).toEqual({
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: `spec-harness: ${said}. Next: fix ${BRIEF_FILE}, which a write may still reach (spec-brief lint names the problem).`,
    });
    expect(await claude(hookInput('PreToolUse', 'Edit', { file_path: join(torn.root, BRIEF_FILE) }, torn.root), { cwd: torn.root })).toEqual({ code: 0, stdout: '', stderr: '' });
    const started = await claude(JSON.stringify({ session_id: 's', cwd: torn.root, hook_event_name: 'SessionStart', source: 'startup' }), { cwd: torn.root, env: { CLAUDE_PROJECT_DIR: torn.root } });
    expect(JSON.parse(started.stdout).systemMessage).toBe(
      `spec-harness: ${said}, so every write of this session is held until it is mended, but one to ${BRIEF_FILE} itself and one to a file outside every work tree of the repository: spec-brief lint names the problem`,
    );
  });

  it('answers Codex before apply_patch, and before a shell command that hands it a patch, by the same decision (ADR-0012)', async () => {
    const codex = (stdin: string, root = repo.root) => cli(['hook', 'codex'], root, { stdin, env: {} });
    const ask = (tool: string, command: string, cwd = repo.root): string => JSON.stringify({ session_id: 's', turn_id: 't', hook_event_name: 'PreToolUse', cwd, tool_name: tool, tool_use_id: 'c', tool_input: { command } });
    const patch = (path: string): string => ['*** Begin Patch', `*** Update File: ${path}`, '@@', '-a', '+b', '*** End Patch', ''].join('\n');
    const refused = await codex(ask('apply_patch', patch('src/db/schema.ts')));
    expect(refused.code).toBe(0);
    expect(JSON.parse(refused.stdout)).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason:
          'spec-harness: brief 001 does not empower this round to change src/db/schema.ts (protectedFiles: src/db/**). Next: if the round cannot be done without it, stop and ask for a ruling: spec-harness escalate --path <file> --reason <why>, or the request_escalation tool.',
      },
    });
    expect(JSON.parse((await codex(ask('Bash', `apply_patch <<'EOF'\n${patch('src/db/old.ts')}EOF\n`))).stdout).hookSpecificOutput.permissionDecision).toBe('deny');
    for (const question of [ask('apply_patch', patch('src/auth/a.ts')), ask('Bash', 'ls'), ask('apply_patch', patch('README.md'))]) {
      expect(await codex(question)).toEqual({ code: 0, stdout: '', stderr: '' });
    }
    const held = await codex('not json');
    expect(JSON.parse(held.stdout).hookSpecificOutput).toMatchObject({ permissionDecision: 'deny', permissionDecisionReason: expect.stringContaining('the hook input is not JSON, so this write is held') });
    const asking = repository({ [BRIEF_FILE]: brief({ affected: ['src/**'] }) }, { outOfScope: 'ask' });
    asking.git('checkout', '-q', '-b', 'brief/001-rotate');
    const asked = JSON.parse((await codex(ask('apply_patch', patch('README.md'), asking.root), asking.root)).stdout).hookSpecificOutput;
    expect(asked.permissionDecision).toBe('deny');
    expect(asked.permissionDecisionReason).toMatch(/^spec-harness: this write is the person's to decide, and Codex cannot ask them through a hook/);
  });

  it('answers Copilot before it creates or edits a file, by the same decision, with permissionDecision at the top (ADR-0012)', async () => {
    const copilot = (stdin: string, root = repo.root) => cli(['hook', 'copilot'], root, { stdin, env: {} });
    const ask = (tool: string, args: unknown, cwd = repo.root): string => JSON.stringify({ sessionId: 's', timestamp: 1, cwd, toolName: tool, toolArgs: args });
    const refused = await copilot(ask('edit', JSON.stringify({ path: join(repo.root, 'src', 'db', 'schema.ts'), old_str: 'a', new_str: 'b' })));
    expect(refused.code).toBe(0);
    expect(JSON.parse(refused.stdout)).toEqual({
      permissionDecision: 'deny',
      permissionDecisionReason:
        'spec-harness: brief 001 does not empower this round to change src/db/schema.ts (protectedFiles: src/db/**). Next: if the round cannot be done without it, stop and ask for a ruling: spec-harness escalate --path <file> --reason <why>, or the request_escalation tool.',
    });
    expect(await copilot(ask('create', { path: 'src/auth/b.ts', file_text: 'x' }))).toEqual({ code: 0, stdout: '', stderr: '' });
    expect(await copilot(ask('bash', '{"command":"ls"}'))).toEqual({ code: 0, stdout: '', stderr: '' });
    expect(JSON.parse((await copilot(ask('edit', { old_str: 'a' }))).stdout)).toMatchObject({ permissionDecision: 'deny', permissionDecisionReason: expect.stringContaining('the hook input names edit and no file it writes, so this write is held') });
    const asking = repository({ [BRIEF_FILE]: brief({ affected: ['src/**'] }) }, { outOfScope: 'ask' });
    asking.git('checkout', '-q', '-b', 'brief/001-rotate');
    expect(JSON.parse((await copilot(ask('create', { path: 'README.md' }, asking.root), asking.root)).stdout).permissionDecision).toBe('ask');
  });

  it('answers Cursor, Gemini CLI and Devin before a write, by the same decision, each in its own words, and refuses where the guard would ask (ADR-0012, amended 2026-12-05)', async () => {
    const schema = join(repo.root, 'src', 'db', 'schema.ts');
    const why =
      'spec-harness: brief 001 does not empower this round to change src/db/schema.ts (protectedFiles: src/db/**). Next: if the round cannot be done without it, stop and ask for a ruling: spec-harness escalate --path <file> --reason <why>, or the request_escalation tool.';
    const questions = {
      cursor: (path: string, cwd = repo.root) => JSON.stringify({ conversation_id: 'c', cursor_version: '1.7', hook_event_name: 'preToolUse', cwd, tool_name: 'Write', tool_input: { file_path: path } }),
      gemini: (path: string, cwd = repo.root) => JSON.stringify({ session_id: 's', hook_event_name: 'BeforeTool', cwd, tool_name: 'replace', tool_input: { file_path: path } }),
      devin: (path: string, cwd = repo.root) => JSON.stringify({ session_id: 's', prompt_id: 'p', hook_event_name: 'PreToolUse', cwd, tool_name: 'edit', tool_input: { file_path: path } }),
    };
    const refusals = {
      cursor: (reason: string) => ({ permission: 'deny', user_message: reason, agent_message: reason }),
      gemini: (reason: string) => ({ decision: 'deny', reason }),
      devin: (reason: string) => ({ decision: 'block', reason }),
    };
    const asking = repository({ [BRIEF_FILE]: brief({ affected: ['src/**'] }) }, { outOfScope: 'ask' });
    asking.git('checkout', '-q', '-b', 'brief/001-rotate');
    for (const agent of ['cursor', 'gemini', 'devin'] as const) {
      const run = (stdin: string, root = repo.root) => cli(['hook', agent], root, { stdin, env: {} });
      const refused = await run(questions[agent](schema));
      expect(refused.code, agent).toBe(0);
      expect(JSON.parse(refused.stdout), agent).toEqual(refusals[agent](why));
      expect(await run(questions[agent]('src/auth/b.ts')), agent).toEqual({ code: 0, stdout: '', stderr: '' });
      const held = await run('not json');
      expect(held.code, agent).toBe(0);
      expect(JSON.stringify(JSON.parse(held.stdout)), agent).toContain('the hook input is not JSON, so this write is held');
      const asked = JSON.stringify(JSON.parse((await run(questions[agent]('README.md', asking.root), asking.root)).stdout));
      expect(asked, agent).toContain("this write is the person's to decide");
    }
  });

  describe('hook codex and hook copilot, where the write is not decided as the brief says (ADR-0012)', () => {
    const AGENTS = ['codex', 'copilot'] as const;
    /** A write of `path`, asked from `cwd`, as each agent asks it: before the write, or after it for Codex. */
    const ask = (agent: (typeof AGENTS)[number], path: string, cwd: string, event = 'PreToolUse'): string =>
      agent === 'codex'
        ? JSON.stringify({ hook_event_name: event, cwd, tool_name: 'apply_patch', tool_input: { command: ['*** Begin Patch', `*** Update File: ${path}`, '*** End Patch', ''].join('\n') } })
        : JSON.stringify({ cwd, toolName: 'edit', toolArgs: { path } });
    /** Why the agent's answer refuses the write, where it does. */
    const refusal = (agent: (typeof AGENTS)[number], stdout: string): string => {
      const answer = JSON.parse(stdout) as { hookSpecificOutput?: { permissionDecision: string; permissionDecisionReason: string }; permissionDecision?: string; permissionDecisionReason?: string };
      const said = agent === 'codex' ? answer.hookSpecificOutput! : { permissionDecision: answer.permissionDecision!, permissionDecisionReason: answer.permissionDecisionReason! };
      expect(said.permissionDecision).toBe('deny');
      return said.permissionDecisionReason;
    };

    it('holds every write while the named brief is unknown or archived, in the words hook claude says it with', async () => {
      const closed = repository({ [BRIEF_FILE]: brief({ affected: ['src/**'] }) });
      closed.git('checkout', '-q', '-b', 'brief/001-rotate');
      mkdirSync(join(closed.root, 'briefs', 'archive'), { recursive: true });
      closed.git('mv', BRIEF_FILE, 'briefs/archive/001_rotate-tokens.md');
      closed.commit('the round is archived');
      for (const agent of AGENTS) {
        const unknown = await cli(['hook', agent], repo.root, { stdin: ask(agent, 'src/auth/a.ts', repo.root), env: { SPEC_BRIEF: '404' } });
        expect(unknown.code, agent).toBe(0);
        expect(refusal(agent, unknown.stdout)).toBe('spec-harness: the environment names brief 404, and spec-brief knows no such brief. Next: fix the brief or the branch before writing.');
        const archived = await cli(['hook', agent], closed.root, { stdin: ask(agent, 'src/a.ts', closed.root), env: {} });
        expect(refusal(agent, archived.stdout)).toBe(
          'spec-harness: the branch names brief 001, which is archived; a closed round writes nothing. Next: the round is archived and ends when this branch merges: write on the branch of a live brief.',
        );
      }
    });

    it('reads a question by the directory it names, passes one from a directory in no work tree, and answers nothing after a write', async () => {
      const elsewhere = temp();
      for (const agent of AGENTS) {
        // Started from a directory in no work tree, about a write in the repository.
        const refused = await cli(['hook', agent], elsewhere, { stdin: ask(agent, 'src/db/schema.ts', repo.root), env: {} });
        expect(refusal(agent, refused.stdout)).toContain('brief 001 does not empower this round to change src/db/schema.ts');
        expect(await cli(['hook', agent], elsewhere, { stdin: ask(agent, 'a.ts', elsewhere), env: {} }), agent).toEqual({ code: 0, stdout: '', stderr: '' });
      }
      expect(await cli(['hook', 'codex'], repo.root, { stdin: ask('codex', 'src/db/schema.ts', repo.root, 'PostToolUse'), env: {} })).toEqual({ code: 0, stdout: '', stderr: '' });
    });

    it('holds a write while the configuration does not load, but one to the configuration itself, and one spec-brief cannot answer for', async () => {
      const unloaded = repository({ '.spec-harness.json': '{ not json' }, null);
      const fake = temp();
      write(fake, 'fail.js', 'process.stderr.write("no config\\n"); process.exit(2);\n');
      const unanswered = repository({}, { tools: { 'spec-brief': ['node', join(fake, 'fail.js')] } });
      unanswered.git('checkout', '-q', '-b', 'brief/001-x');
      for (const agent of AGENTS) {
        const held = await cli(['hook', agent], unloaded.root, { stdin: ask(agent, 'a.ts', unloaded.root), env: {} });
        expect(refusal(agent, held.stdout)).toMatch(/^spec-harness: cannot check this write: \.spec-harness\.json is not valid JSON: .+\. Next: run spec-harness doctor, and fix what it says\.$/);
        expect(await cli(['hook', agent], unloaded.root, { stdin: ask(agent, '.spec-harness.json', unloaded.root), env: {} }), agent).toEqual({ code: 0, stdout: '', stderr: '' });
        const unlisted = await cli(['hook', agent], unanswered.root, { stdin: ask(agent, 'a.ts', unanswered.root), env: {} });
        expect(refusal(agent, unlisted.stdout)).toBe('spec-harness: cannot check this write: spec-brief could not list the briefs: no config. Next: run spec-harness doctor, and fix what it says.');
      }
    });
  });

  it('ignores a tool that writes no file, without asking spec-brief', async () => {
    // A command that cannot run: the hook must not need it for a Bash call.
    const broken = repository({}, { tools: { 'spec-brief': ['no-such-program-for-spec-harness'] } });
    expect(await claude(hookInput('PreToolUse', 'Bash', { command: 'rm -rf src' }, broken.root), { cwd: broken.root })).toEqual({ code: 0, stdout: '', stderr: '' });
    expect(await claude(hookInput('PreToolUse', 'Read', { file_path: 'src/db/schema.ts' }))).toEqual({ code: 0, stdout: '', stderr: '' });
    // Nor blocks it over a brief it cannot name: a write it would check never comes.
    expect(await claude(hookInput('PreToolUse', 'Bash', { command: 'ls' }), { env: { SPEC_BRIEF: '404' } })).toEqual({ code: 0, stdout: '', stderr: '' });
  });

  it('says input it cannot read to the person, with exit 0, which no onFailure takes for a hook that failed', async () => {
    expect(await claude('{"hook_event_name":')).toEqual({ code: 0, stdout: `${JSON.stringify({ systemMessage: 'spec-harness: the hook input is not JSON, so nothing it asks about is checked' })}\n`, stderr: '' });
    expect(await claude('{"tool_name":"Write"}')).toEqual({ code: 0, stdout: `${JSON.stringify({ systemMessage: 'spec-harness: the hook input names no event or tool, so nothing it asks about is checked' })}\n`, stderr: '' });
  });

  it('says a write that names no file, where it passed with no word, and reads a question past a byte order mark', async () => {
    const said = (tool: string) => `${JSON.stringify({ systemMessage: `spec-harness: the hook input names ${tool} and no file it writes, as a string in file_path, path or notebook_path, so nothing it asks about is checked` })}\n`;
    for (const input of [{}, { file_path: '' }, { file_path: 7 }]) {
      expect(await claude(hookInput('PreToolUse', 'Write', input)), JSON.stringify(input)).toEqual({ code: 0, stdout: said('Write'), stderr: '' });
    }
    expect(await claude(JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Edit', cwd: repo.root }))).toEqual({ code: 0, stdout: said('Edit'), stderr: '' });
    const marked = await claude(`${String.fromCharCode(0xfeff)}${hookInput('PreToolUse', 'Write', { file_path: join(repo.root, 'src', 'db', 'schema.ts') })}`);
    expect(JSON.parse(marked.stdout).hookSpecificOutput.permissionDecision).toBe('deny');
  });

  it('holds before a write a path through a share on this machine that names no drive, where paths are read as Windows reads them, and decides the rest after it', async () => {
    const share = '\\\\localhost\\work\\src\\a.ts';
    const held = `spec-harness: ${share} names a share on this machine, which can be the repository by another name, and the guard cannot tell which directory it is. Next: write the path as a local one, the drive and the directories, or through the drive's own share, such as C$.`;
    const asWindows = (stdin: string) => cli(['hook', 'claude'], repo.root, { stdin, env: {}, platform: 'win32' });
    // The share and a path in scope, in the two fields a Write may name: the share alone is held.
    const before = await asWindows(hookInput('PreToolUse', 'Write', { file_path: share, path: join(repo.root, 'src', 'auth', 'a.ts') }));
    expect(before.code).toBe(0);
    expect(JSON.parse(before.stdout).hookSpecificOutput).toEqual({ hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: held });
    // After a write, the share's held, and the rest decided as ever: a write outside the scope is warned of.
    const after = await asWindows(hookInput('PostToolUse', 'Write', { file_path: share, path: join(repo.root, 'README.md') }));
    expect(JSON.parse(after.stdout).hookSpecificOutput.additionalContext).toContain("README.md is outside brief 001's scope");
    // guard, from the command line, holds it as well.
    const guard = await cli(['guard', share, '--format', 'json'], repo.root, { platform: 'win32' });
    expect(parsed<{ decisions: { reason: string; message: string }[] }>(guard).decisions).toMatchObject([{ reason: 'held', message: `${share} names a share on this machine, which can be the repository by another name, and the guard cannot tell which directory it is` }]);
    expect(guard.code).toBe(1);
    // hook codex and hook copilot hold it in their own words.
    const codex = await cli(['hook', 'codex'], repo.root, { stdin: JSON.stringify({ hook_event_name: 'PreToolUse', cwd: repo.root, tool_name: 'apply_patch', tool_input: { command: `*** Begin Patch\n*** Add File: ${share}\n+x\n*** End Patch\n` } }), env: {}, platform: 'win32' });
    expect(JSON.parse(codex.stdout).hookSpecificOutput).toEqual({ hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: held });
    const copilot = await cli(['hook', 'copilot'], repo.root, { stdin: JSON.stringify({ cwd: repo.root, toolName: 'create', toolArgs: JSON.stringify({ path: share }) }), env: {}, platform: 'win32' });
    expect(JSON.parse(copilot.stdout)).toEqual({ permissionDecision: 'deny', permissionDecisionReason: held });
  });

  it.skipIf(process.platform !== 'win32')('reads a path through a drive\'s share on this machine as the drive, and holds one through another share of it', async () => {
    const local = join(repo.root, 'src', 'db', 'schema.ts');
    const drive = local.slice(0, 1);
    const tail = local.slice(2);
    for (const path of [`\\\\localhost\\${drive}$${tail}`, `\\\\127.0.0.1\\${drive.toLowerCase()}$${tail}`, `\\\\?\\UNC\\localhost\\${drive}$${tail}`, `//LOCALHOST/${drive}$${tail.replaceAll('\\', '/')}`]) {
      const answer = JSON.parse((await claude(hookInput('PreToolUse', 'Write', { file_path: path }))).stdout) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } };
      expect(answer.hookSpecificOutput.permissionDecision, path).toBe('deny');
      expect(answer.hookSpecificOutput.permissionDecisionReason, path).toContain('brief 001 does not empower this round to change src/db/schema.ts');
    }
    const shared = `\\\\localhost\\work${tail}`;
    const held = JSON.parse((await claude(hookInput('PreToolUse', 'Write', { file_path: shared }))).stdout) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } };
    expect(held.hookSpecificOutput).toMatchObject({ permissionDecision: 'deny' });
    expect(held.hookSpecificOutput.permissionDecisionReason).toBe(
      `spec-harness: ${shared} names a share on this machine, which can be the repository by another name, and the guard cannot tell which directory it is. Next: write the path as a local one, the drive and the directories, or through the drive's own share, such as C$.`,
    );
    const guard = await cli(['guard', `\\\\localhost\\${drive}$${tail}`, '--format', 'json'], repo.root);
    expect(JSON.parse(guard.stdout).decisions[0]).toMatchObject({ verdict: 'deny', reason: 'protected' });
    // hook codex and hook copilot read the drive's share as the drive, as hook claude does.
    const patch = ['*** Begin Patch', `*** Update File: \\\\localhost\\${drive}$${tail}`, '*** End Patch', ''].join('\n');
    const codex = await cli(['hook', 'codex'], repo.root, { stdin: JSON.stringify({ hook_event_name: 'PreToolUse', cwd: repo.root, tool_name: 'apply_patch', tool_input: { command: patch } }), env: {} });
    expect(JSON.parse(codex.stdout).hookSpecificOutput.permissionDecisionReason).toContain('brief 001 does not empower this round to change src/db/schema.ts');
    const copilot = await cli(['hook', 'copilot'], repo.root, { stdin: JSON.stringify({ cwd: repo.root, toolName: 'edit', toolArgs: { path: `//localhost/${drive}$${tail.replaceAll('\\', '/')}` } }), env: {} });
    expect(JSON.parse(copilot.stdout).permissionDecisionReason).toContain('brief 001 does not empower this round to change src/db/schema.ts');
  });

  it('finds the project from CLAUDE_PROJECT_DIR, or --root, when run from elsewhere', async () => {
    const elsewhere = temp();
    const input = hookInput('PreToolUse', 'Write', { file_path: join(repo.root, 'src', 'db', 'schema.ts') }, elsewhere);
    const fromEnv = await claude(input, { cwd: elsewhere, env: { CLAUDE_PROJECT_DIR: repo.root } });
    expect(JSON.parse(fromEnv.stdout).hookSpecificOutput.permissionDecision).toBe('deny');
    const fromRoot = await claude(input, { cwd: elsewhere, root: repo.root });
    expect(JSON.parse(fromRoot.stdout).hookSpecificOutput.permissionDecision).toBe('deny');
  });

  it('stays out of the way outside a git repository', async () => {
    const elsewhere = temp();
    expect(await claude(hookInput('PreToolUse', 'Write', { file_path: 'a.ts' }, elsewhere), { cwd: elsewhere })).toEqual({ code: 0, stdout: '', stderr: '' });
  });

  it('asks the person about a write outside the scope when the repository says to', async () => {
    const asking = repository({ [BRIEF_FILE]: brief({ affected: ['src/**'] }) }, { outOfScope: 'ask' });
    const result = await claude(hookInput('PreToolUse', 'Write', { file_path: 'README.md' }, asking.root), { cwd: asking.root, env: { SPEC_BRIEF: '1' } });
    expect(JSON.parse(result.stdout).hookSpecificOutput.permissionDecision).toBe('ask');
  });

  it('blocks every write while the named brief is unknown or archived (exit 2)', async () => {
    const result = await claude(hookInput('PreToolUse', 'Write', { file_path: 'src/auth/a.ts' }), { env: { SPEC_BRIEF: '404' } });
    expect(result).toEqual({
      code: 2,
      stdout: '',
      stderr: 'spec-harness: the environment names brief 404, and spec-brief knows no such brief. Fix the brief or the branch before writing.\n',
    });
  });

  it('blocks a write it cannot check because spec-brief cannot answer, and reports the same after a write', async () => {
    const fake = temp();
    write(fake, 'fail.js', 'process.stderr.write("no config\\n"); process.exit(2);\n');
    const broken = repository({}, { tools: { 'spec-brief': ['node', join(fake, 'fail.js')] } });
    broken.git('checkout', '-q', '-b', 'brief/001-x');
    const before = await claude(hookInput('PreToolUse', 'Write', { file_path: 'a.ts' }, broken.root), { cwd: broken.root });
    expect(before).toEqual({ code: 2, stdout: '', stderr: 'spec-harness: cannot check this write: spec-brief could not list the briefs: no config\n' });
    const after = await claude(hookInput('PostToolUse', 'Write', { file_path: 'a.ts' }, broken.root), { cwd: broken.root });
    expect(after).toEqual({ code: 2, stdout: '', stderr: 'spec-harness: spec-brief could not list the briefs: no config\n' });
  });
});

describe('hook git', () => {
  async function staged(change: (r: Repository) => void, files: Readonly<Record<string, string>> = {}): Promise<{ code: number; stdout: string; stderr: string }> {
    const r = repository({
      [BRIEF_FILE]: brief({ affected: ['src/auth/**'], protected: ['src/db/**'] }),
      'src/db/schema.ts': 'table;\n',
      'src/auth/a.ts': 'a;\n',
      ...files,
    });
    r.git('checkout', '-q', '-b', 'brief/001-x');
    change(r);
    return cli(['hook', 'git'], r.root);
  }

  it('stops a commit that changes a protected file', async () => {
    const result = await staged((r) => {
      r.write('src/db/schema.ts', 'changed;\n');
      r.write('src/auth/a.ts', 'b;\n');
      r.git('add', '-A');
    });
    expect(result.code).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe(
      [
        'refused  brief 001 does not empower this round to change src/db/schema.ts (protectedFiles: src/db/**)',
        '         if the round cannot be done without it, stop and ask for a ruling: spec-harness escalate --path <file> --reason <why>, or the request_escalation tool',
        "spec-harness: 1 file(s) this round may not change; the commit was stopped",
        '',
      ].join('\n'),
    );
  });

  it('stops a commit that deletes or renames a protected file away', async () => {
    const deleted = await staged((r) => r.git('rm', '-q', 'src/db/schema.ts'));
    expect(deleted.code).toBe(1);
    const renamed = await staged((r) => r.git('mv', 'src/db/schema.ts', 'src/auth/schema.ts'));
    expect(renamed.code).toBe(1);
    expect(renamed.stderr).toContain('src/db/schema.ts');
  });

  it('lets a commit through with a warning for a file outside the scope, and silently inside it', async () => {
    const outside = await staged((r) => {
      r.write('NOTES.md', 'x\n');
      r.git('add', '-A');
    });
    expect(outside.code).toBe(0);
    expect(outside.stderr).toContain("warning  NOTES.md is outside brief 001's scope");
    const inside = await staged((r) => {
      r.write('src/auth/b.ts', 'x\n');
      r.git('add', '-A');
    });
    expect(inside).toEqual({ code: 0, stdout: '', stderr: '' });
    expect(await staged(() => undefined)).toEqual({ code: 0, stdout: '', stderr: '' });
  });

  it('stops every commit while the named brief is unknown', async () => {
    const r = repository({ [BRIEF_FILE]: brief(), 'a.ts': 'a\n' });
    // A commit that stages nothing changes nothing to check.
    expect(await cli(['hook', 'git', '--brief', '404'], r.root)).toEqual({ code: 0, stdout: '', stderr: '' });
    r.write('a.ts', 'b\n');
    r.git('add', '-A');
    const result = await cli(['hook', 'git', '--brief', '404'], r.root);
    expect(result).toEqual({ code: 2, stdout: '', stderr: 'spec-harness: the flag names brief 404, and spec-brief knows no such brief\n' });
  });

  describe("on the branch of a round whose brief spec-brief lists as archived", () => {
    const ARCHIVED = 'briefs/archive/001_rotate-tokens.md';
    const HELD = 'spec-harness: the branch names brief 001, which is archived; a closed round writes nothing.';
    /** The move spec-brief's archive makes of brief 001, staged. */
    const archive = (r: Repository): void => {
      mkdirSync(join(r.root, 'briefs', 'archive'), { recursive: true });
      r.git('mv', BRIEF_FILE, ARCHIVED);
    };

    it('takes the commit that archives it, with the links spec-brief rewrote in a live brief', async () => {
      expect(await staged(archive)).toEqual({ code: 0, stdout: '', stderr: '' });
      const linked = await staged(
        (r) => {
          archive(r);
          r.write('briefs/002_other.md', brief({ title: '002 - Other', status: 'draft', body: '[The tokens](archive/001_rotate-tokens.md).' }));
          r.git('add', '-A');
        },
        { 'briefs/002_other.md': brief({ title: '002 - Other', status: 'draft', body: '[The tokens](001_rotate-tokens.md).' }) },
      );
      expect(linked).toEqual({ code: 0, stdout: '', stderr: '' });
    });

    it('holds it beside anything else, an archived brief of another round among them, and says to unstage the rest', async () => {
      const ALONE = `${HELD} The archive is a closed round's last commit, and takes nothing else with it: unstage the rest.\n`;
      const beside = await staged((r) => {
        archive(r);
        r.write('src/auth/b.ts', 'x\n');
        r.git('add', '-A');
      });
      expect(beside).toEqual({ code: 2, stdout: '', stderr: ALONE });
      const frozen = await staged(
        (r) => {
          archive(r);
          r.write('briefs/archive/000_old.md', brief({ title: '000 - Old', body: 'Changed.' }));
          r.git('add', '-A');
        },
        { 'briefs/archive/000_old.md': brief({ title: '000 - Old' }) },
      );
      expect(frozen).toEqual({ code: 2, stdout: '', stderr: ALONE });
    });

    it('holds every commit after it, with the round ending when the branch merges', async () => {
      const after = await staged((r) => {
        archive(r);
        r.git('commit', '-q', '--no-verify', '-m', 'Archive brief 001');
        r.write('src/auth/a.ts', 'b;\n');
        r.git('add', '-A');
      });
      expect(after).toEqual({ code: 2, stdout: '', stderr: `${HELD} The round is archived and ends when this branch merges: write on the branch of a live brief.\n` });
    });
  });

  it('answers only claude, codex, copilot, cursor, gemini, devin and git', async () => {
    expect(await cli(['hook'], repo.root)).toEqual({ code: 2, stdout: '', stderr: 'spec-harness: hook takes "claude", "codex", "copilot", "cursor", "gemini", "devin" or "git"\n' });
    for (const word of ['antigravity', 'constructor']) expect((await cli(['hook', word], repo.root)).code, word).toBe(2);
  });
});

describe('a tool writingTools names (ADR-0005, amended 2026-12-06)', () => {
  const WRITE = 'mcp__fs__write_file';
  const MOVE = 'mcp__fs__move_file';
  const WRITING_TOOLS = { [WRITE]: ['path'], [MOVE]: ['source', 'destination'] };
  let tools: Repository;

  beforeAll(() => {
    tools = repository({ [BRIEF_FILE]: brief({ affected: ['src/auth/**'], protected: ['src/db/**'] }), 'src/db/schema.ts': 'table;\n', 'src/auth/a.ts': 'a;\n', 'packages/a/.spec-harness.json': '{}\n' }, { writingTools: WRITING_TOOLS });
    tools.git('checkout', '-q', '-b', 'brief/001-rotate');
  });

  const ask = (tool: string, input: Record<string, unknown>, cwd: string | null = tools.root, event = 'PreToolUse'): string =>
    JSON.stringify({ session_id: 's', hook_event_name: event, tool_name: tool, tool_input: input, ...(cwd === null ? {} : { cwd }) });
  const decision = (stdout: string): string => (JSON.parse(stdout) as { hookSpecificOutput: { permissionDecision: string } }).hookSpecificOutput.permissionDecision;
  /** What hook claude has said of such a tool since ADR-0012, where it reads no path of it. */
  const unknown = (tool: string, field = 'path') =>
    `${JSON.stringify({ systemMessage: `spec-harness: the hook input is not one hook claude checks: its tool ${tool}, which the guard does not know, names a file in ${field}; hook claude checks the writes of Claude Code's Edit, Write, MultiEdit and NotebookEdit alone, so this one is not checked` })}\n`;
  const SCHEMA = (): string => join(tools.root, 'src', 'db', 'schema.ts');

  it('is a write hook claude decides, by the files the fields it names hold, before the write and after it', async () => {
    const refused = await claude(ask(WRITE, { path: 'src/db/schema.ts', content: 'x' }), { cwd: tools.root });
    expect(refused.code).toBe(0);
    expect(JSON.parse(refused.stdout).hookSpecificOutput).toMatchObject({ hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: expect.stringContaining('brief 001 does not empower this round to change src/db/schema.ts') });
    expect(decision((await claude(ask(MOVE, { source: 'src/auth/a.ts', destination: [SCHEMA()] }), { cwd: tools.root })).stdout)).toBe('deny');
    expect(await claude(ask(MOVE, { source: 'src/auth/a.ts', destination: ['src/auth/b.ts'] }), { cwd: tools.root })).toEqual({ code: 0, stdout: '', stderr: '' });
    const after = await claude(ask(WRITE, { path: 'README.md' }, tools.root, 'PostToolUse'), { cwd: tools.root });
    expect(JSON.parse(after.stdout).hookSpecificOutput).toMatchObject({ hookEventName: 'PostToolUse', additionalContext: expect.stringContaining("README.md is outside brief 001's scope") });
  });

  it('says a call that names no file in those fields to the person, as a write that names none, exit 0', async () => {
    const said = (tool: string, fields: string) =>
      `${JSON.stringify({ systemMessage: `spec-harness: the hook input names ${tool} and no file it writes, as a string or a list of strings in ${fields}, which writingTools names for it, so nothing it asks about is checked` })}\n`;
    expect(await claude(ask(WRITE, { content: 'x', file_path: SCHEMA() }), { cwd: tools.root })).toEqual({ code: 0, stdout: said(WRITE, 'path'), stderr: '' });
    expect(await claude(ask(MOVE, { source: '', destination: [7] }), { cwd: tools.root })).toEqual({ code: 0, stdout: said(MOVE, 'source or destination'), stderr: '' });
  });

  it('leaves a tool it does not name, and one every object answers to, as it was, and every tool where the configuration does not load', async () => {
    expect(await claude(ask('mcp__fs__other', { path: SCHEMA() }), { cwd: tools.root })).toEqual({ code: 0, stdout: unknown('mcp__fs__other'), stderr: '' });
    expect(await claude(ask('constructor', { path: SCHEMA() }), { cwd: tools.root })).toEqual({ code: 0, stdout: unknown('constructor'), stderr: '' });
    expect(await claude(ask('mcp__fs__other', { content: 'x' }), { cwd: tools.root })).toEqual({ code: 0, stdout: '', stderr: '' });
    // Nor is it read under an event before or after no tool.
    expect(await claude(ask(WRITE, { path: SCHEMA() }, tools.root, 'PermissionRequest'), { cwd: tools.root })).toEqual({ code: 0, stdout: unknown(WRITE), stderr: '' });
    for (const config of ['{ not json', JSON.stringify({ writingTools: { ...WRITING_TOOLS, Edit: ['path'] } })]) {
      const unloaded = repository({ '.spec-harness.json': config, [BRIEF_FILE]: brief({ affected: ['src/auth/**'], protected: ['src/db/**'] }) }, null);
      expect(await claude(ask(WRITE, { path: 'src/db/schema.ts' }, unloaded.root), { cwd: unloaded.root }), config).toEqual({ code: 0, stdout: unknown(WRITE), stderr: '' });
    }
  });

  it("is looked up in the work tree the line's root, the project Claude Code names, or the question's directory is in, in that order", async () => {
    const elsewhere = temp();
    const asked = ask(WRITE, { path: SCHEMA() }, elsewhere);
    expect(decision((await claude(asked, { cwd: elsewhere, root: tools.root, env: { CLAUDE_PROJECT_DIR: repo.root } })).stdout)).toBe('deny');
    expect(decision((await claude(ask(WRITE, { path: SCHEMA() }, repo.root), { cwd: elsewhere, env: { CLAUDE_PROJECT_DIR: tools.root } })).stdout)).toBe('deny');
    expect(decision((await claude(ask(WRITE, { path: SCHEMA() }, join(tools.root, 'src')), { cwd: elsewhere })).stdout)).toBe('deny');
    // In a package with a configuration of its own, which names no such tool, the one at the top is read as well.
    expect(decision((await claude(ask(WRITE, { path: SCHEMA() }, join(tools.root, 'packages', 'a')), { cwd: elsewhere })).stdout)).toBe('deny');
    // The directory the hook is started in, where the question names none.
    expect(decision((await claude(ask(WRITE, { path: SCHEMA() }, null), { cwd: tools.root })).stdout)).toBe('deny');
    expect(await claude(ask(WRITE, { path: SCHEMA() }, repo.root), { cwd: tools.root })).toEqual({ code: 0, stdout: unknown(WRITE), stderr: '' });
    expect(await claude(asked, { cwd: tools.root, env: { CLAUDE_PROJECT_DIR: repo.root } })).toEqual({ code: 0, stdout: unknown(WRITE), stderr: '' });
  });

  it('is looked up in the work tree git names, where GIT_DIR and GIT_WORK_TREE send it from the one the files name', async () => {
    const elsewhere = temp();
    const env = { GIT_DIR: join(tools.root, '.git'), GIT_WORK_TREE: tools.root };
    await withEnvironment(env, async () => {
      expect(decision((await claude(ask(WRITE, { path: SCHEMA() }, elsewhere), { cwd: elsewhere, env })).stdout)).toBe('deny');
      // From a project of its own the two answers differ, and no brief can be told from them.
      expect(await claude(ask(WRITE, { path: SCHEMA() }, repo.root), { cwd: repo.root, env })).toMatchObject({ code: 2, stdout: '', stderr: expect.stringContaining('cannot check this write: git names ') });
    });
  });

  it('is a write hook codex and hook copilot decide, held where it names no file, and looked up where the line or the question says', async () => {
    const elsewhere = temp();
    const copilot = (args: unknown, cwd = tools.root, root?: string) =>
      cli(['hook', 'copilot', ...(root === undefined ? [] : ['--root', root])], elsewhere, { stdin: JSON.stringify({ cwd, toolName: WRITE, toolArgs: args }), env: {} });
    const refusal = (stdout: string): string => {
      const answer = JSON.parse(stdout) as { permissionDecision: string; permissionDecisionReason: string };
      expect(answer.permissionDecision).toBe('deny');
      return answer.permissionDecisionReason;
    };
    expect(refusal((await copilot(JSON.stringify({ path: 'src/db/schema.ts' }))).stdout)).toContain('brief 001 does not empower this round to change src/db/schema.ts');
    expect(refusal((await copilot({ path: SCHEMA() }, elsewhere, tools.root)).stdout)).toContain('brief 001 does not empower this round to change src/db/schema.ts');
    expect(await copilot({ path: 'src/auth/b.ts' })).toEqual({ code: 0, stdout: '', stderr: '' });
    expect(await copilot({ path: SCHEMA() }, elsewhere)).toEqual({ code: 0, stdout: '', stderr: '' });
    expect(refusal((await copilot({ file: SCHEMA() })).stdout)).toBe(
      `spec-harness: the hook input names ${WRITE} and no file it writes, as a string or a list of strings in path, which writingTools names for it, so this write is held. Next: run spec-harness doctor, and fix what it says.`,
    );
    const codex = async (input: Record<string, unknown>, event = 'PreToolUse') => cli(['hook', 'codex'], elsewhere, { stdin: ask(MOVE, input, tools.root, event), env: {} });
    expect(decision((await codex({ source: 'src/auth/a.ts', destination: 'src/db/x.ts' })).stdout)).toBe('deny');
    expect(decision((await codex({})).stdout)).toBe('deny');
    expect(await codex({ source: 'src/db/x.ts' }, 'PostToolUse')).toEqual({ code: 0, stdout: '', stderr: '' });
    expect(await cli(['hook', 'codex'], elsewhere, { stdin: ask('mcp__fs__other', { path: SCHEMA() }), env: {} })).toEqual({ code: 0, stdout: '', stderr: '' });
  });
});
