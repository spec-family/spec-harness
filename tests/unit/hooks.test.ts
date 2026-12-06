import { describe, expect, it } from 'vitest';

import type { Decision, Verdict } from '../../src/guard.js';
import { afterResponse, AGENT_QUESTIONS, AGENT_RESPONSES, CALL_VARIABLES, CALLABLE_TOOLS, callFile, callRecord, claudeResponse, codexResponse, configuredPaths, COPILOT_WRITING_TOOLS, copilotResponse, cursorResponse, devinResponse, geminiResponse, gitResponse, heldResponse, isAgent, keptCall, mendResponse, otherAgent, otherAgentLine, parseClaudeHook, parseCodexHook, parseCopilotHook, parseCursorHook, parseDevinHook, parseGeminiHook, patchPaths, SESSION_START, sessionOf, sessionResponse, stagedArchive, TURN_END, toolInput, turnResponse, warningsKept, warningsOf, WRITING_TOOLS, writtenBy, type HookRequest } from '../../src/hooks.js';

function hook(fields: Record<string, unknown>): string {
  return JSON.stringify({ session_id: 's', hook_event_name: 'PreToolUse', tool_name: 'Write', cwd: '/repo', ...fields });
}

function decision(verdict: Verdict, path = 'a.ts'): Decision {
  return {
    path,
    verdict,
    reason: verdict === 'allow' ? 'in-scope' : verdict === 'deny' ? 'protected' : 'out-of-scope',
    because: [],
    message: `${path} is ${verdict}`,
    hint: `fix ${path}`,
  };
}

describe('reading a Claude Code hook', () => {
  it('reads the file a writing tool names under file_path, path or notebook_path', () => {
    expect(parseClaudeHook(hook({ tool_input: { file_path: '/repo/a.ts', content: 'x' } }))).toEqual({
      event: 'PreToolUse',
      tool: 'Write',
      cwd: '/repo',
      paths: ['/repo/a.ts'],
      session: 's',
      call: null,
    });
    expect(parseClaudeHook(hook({ tool_name: 'Edit', tool_input: { path: 'b.ts' } }))).toMatchObject({ paths: ['b.ts'] });
    expect(parseClaudeHook(hook({ tool_name: 'NotebookEdit', tool_input: { notebook_path: '/repo/n.ipynb' } }))).toMatchObject({
      tool: 'NotebookEdit',
      paths: ['/repo/n.ipynb'],
    });
    expect(parseClaudeHook(hook({ tool_name: 'MultiEdit', tool_input: { file_path: 'm.ts', edits: [] } }))).toMatchObject({ paths: ['m.ts'] });
  });

  it('reads every field a tool fills, once each', () => {
    // A guard that read only the first field would allow whatever a renamed field named.
    const request = parseClaudeHook(hook({ tool_input: { file_path: 'a.ts', path: 'b.ts', notebook_path: 'a.ts' } }));
    expect(request).toMatchObject({ paths: ['a.ts', 'b.ts'] });
  });

  it('says it cannot read a writing tool that names no file, as one empty, not a string, or with no input', () => {
    const named = (tool: string) => ({ error: `the hook input names ${tool} and no file it writes, as a string in file_path, path or notebook_path` });
    expect(parseClaudeHook(hook({ tool_input: { file_path: '', path: 7, notebook_path: null } }))).toEqual(named('Write'));
    expect(parseClaudeHook(hook({ tool_input: 'a.ts' }))).toEqual(named('Write'));
    expect(parseClaudeHook(hook({ tool_input: ['a.ts'] }))).toEqual(named('Write'));
    expect(parseClaudeHook(hook({}))).toEqual(named('Write'));
    expect(parseClaudeHook(hook({ tool_name: 'NotebookEdit', tool_input: { file_path: 3 } }))).toEqual(named('NotebookEdit'));
    // One field read is enough, where the others are empty.
    expect(parseClaudeHook(hook({ tool_input: { file_path: '', path: 'a.ts' } }))).toMatchObject({ paths: ['a.ts'] });
    // A tool that writes no file names none, and is read as before.
    expect(parseClaudeHook(hook({ tool_name: 'Bash', tool_input: { command: 'ls' } }))).toMatchObject({ tool: 'Bash', paths: [] });
  });

  it('reads past a byte order mark before the JSON', () => {
    const mark = String.fromCharCode(0xfeff);
    expect(parseClaudeHook(`${mark}${hook({ tool_input: { file_path: 'a.ts' } })}`)).toMatchObject({ event: 'PreToolUse', paths: ['a.ts'] });
    expect(parseClaudeHook(`${mark}${mark}{}`)).toEqual({ error: 'the hook input is not JSON' });
  });

  it('reads no path from a tool that does not write files', () => {
    expect(WRITING_TOOLS).toEqual(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
    for (const tool of ['Read', 'Bash', 'Grep', 'write', 'WebFetch']) {
      expect(parseClaudeHook(hook({ tool_name: tool, tool_input: { file_path: '/repo/a.ts', path: '/repo' } }))).toMatchObject({ tool, paths: [] });
    }
  });

  it('calls callable the tools a supported Claude Code has, each one a tool the hook reads a path from', () => {
    expect(CALLABLE_TOOLS).toEqual(['Edit', 'Write', 'NotebookEdit']);
    for (const tool of CALLABLE_TOOLS) expect(WRITING_TOOLS, tool).toContain(tool);
    // The one name more is read all the same: a Claude Code that still has the tool is answered for it.
    const legacy = WRITING_TOOLS.filter((tool) => !CALLABLE_TOOLS.includes(tool));
    expect(legacy).toEqual(['MultiEdit']);
    for (const tool of legacy) expect(parseClaudeHook(hook({ tool_name: tool, tool_input: { file_path: '/repo/a.ts' } }))).toMatchObject({ tool, paths: ['/repo/a.ts'] });
  });

  it('reads the working directory only when it is a string', () => {
    expect(parseClaudeHook(hook({ cwd: 3, tool_input: { file_path: 'a' } }))).toMatchObject({ cwd: null });
    expect(parseClaudeHook(JSON.stringify({ hook_event_name: 'PostToolUse', tool_name: 'Read' }))).toEqual({
      event: 'PostToolUse',
      tool: 'Read',
      cwd: null,
      paths: [],
      session: null,
      call: null,
    });
  });

  it('reads the session and the call it is about only where each is a string', () => {
    expect(parseClaudeHook(hook({ tool_use_id: 'toolu_01', tool_input: { file_path: 'a' } }))).toMatchObject({ session: 's', call: 'toolu_01' });
    expect(parseClaudeHook(hook({ session_id: 7, tool_use_id: ['toolu_01'], tool_input: { file_path: 'a' } }))).toMatchObject({ session: null, call: null });
  });

  it('says why it cannot read malformed input', () => {
    expect(parseClaudeHook('{"hook_event_name":')).toEqual({ error: 'the hook input is not JSON' });
    expect(parseClaudeHook('')).toEqual({ error: 'the hook input is not JSON' });
    expect(parseClaudeHook('[1]')).toEqual({ error: 'the hook input is not a JSON object' });
    expect(parseClaudeHook('null')).toEqual({ error: 'the hook input is not a JSON object' });
    expect(parseClaudeHook(JSON.stringify({ tool_name: 'Write' }))).toEqual({ error: 'the hook input names no event or tool' });
    expect(parseClaudeHook(JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 3 }))).toEqual({ error: 'the hook input names no event or tool' });
  });
});

describe("another agent's question (ADR-0012)", () => {
  const ask = (fields: Record<string, unknown>): string | null => otherAgent(JSON.stringify(fields))?.said ?? null;

  it("names the field or the event of another agent's hooks", () => {
    expect(ask({ cursor_version: '1.7', hook_event_name: 'preToolUse', tool_name: 'Write', tool_input: { file_path: 'a.ts' } })).toBe("it carries cursor_version, as Cursor's does");
    expect(ask({ toolName: 'edit', toolArgs: '{}' })).toBe("it carries toolName, as GitHub Copilot's does");
    expect(ask({ toolArgs: '{}' })).toBe("it carries toolArgs, as GitHub Copilot's does");
    expect(ask({ hook_event_name: 'preToolUse', tool_name: 'Write', tool_input: { file_path: 'a.ts' } })).toBe("its event is preToolUse, Cursor's");
    expect(ask({ hook_event_name: 'postToolUse' })).toBe("its event is postToolUse, Cursor's");
    expect(ask({ hook_event_name: 'BeforeTool', tool_name: 'write_file' })).toBe("its event is BeforeTool, Gemini CLI's");
    expect(ask({ hook_event_name: 'AfterTool' })).toBe("its event is AfterTool, Gemini CLI's");
  });

  it('names a tool the guard does not know that names a file, or carries a patch', () => {
    const pre = { hook_event_name: 'PreToolUse' };
    expect(ask({ ...pre, tool_name: 'mcp__fs__write_file', tool_input: { path: 'a.ts' } })).toBe('its tool mcp__fs__write_file, which the guard does not know, names a file in path');
    expect(ask({ ...pre, tool_name: 'write_file', tool_input: { filePath: 'a.ts' } })).toBe('its tool write_file, which the guard does not know, names a file in filePath');
    expect(ask({ ...pre, tool_name: 'x', tool_input: { TargetFile: 'a.ts' } })).toBe('its tool x, which the guard does not know, names a file in TargetFile');
    expect(ask({ ...pre, tool_name: 'x', tool_input: { target_file: 'a.ts' } })).toBe('its tool x, which the guard does not know, names a file in target_file');
    expect(ask({ ...pre, tool_name: 'Delete', tool_input: { file_path: 'a.ts' } })).toBe('its tool Delete, which the guard does not know, names a file in file_path');
    expect(ask({ ...pre, tool_name: 'n', tool_input: { notebook_path: 'a.ipynb' } })).toBe('its tool n, which the guard does not know, names a file in notebook_path');
    const patch = ['*** Begin Patch', '*** Update File: src/a.ts', '@@', '-a', '+b', '*** End Patch', ''].join('\n');
    expect(ask({ ...pre, tool_name: 'apply_patch', tool_input: { command: patch } })).toBe("its tool apply_patch carries a patch, as Codex's apply_patch does");
  });

  it("says nothing of Claude Code's own questions, a tool that names no file, or what is not a JSON object", () => {
    for (const tool of ['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Read', 'Glob', 'Grep', 'LS', 'NotebookRead']) {
      expect(ask({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: { file_path: 'a.ts', path: 'b', notebook_path: 'c' } }), tool).toBeNull();
    }
    expect(ask({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls' } })).toBeNull();
    expect(ask({ hook_event_name: 'PreToolUse', tool_name: 'x', tool_input: { file_path: 3 } })).toBeNull();
    expect(ask({ hook_event_name: 'PreToolUse', tool_name: 'x', tool_input: 'a.ts' })).toBeNull();
    expect(ask({ hook_event_name: 'PreToolUse', tool_name: 3, tool_input: { file_path: 'a.ts' } })).toBeNull();
    expect(ask({ hook_event_name: 'SessionStart' })).toBeNull();
    expect(otherAgent('not json')).toBeNull();
    // JSON that is no object: a field is looked for in an object alone.
    for (const text of ['null', '"toolName"', '7']) expect(otherAgent(text), text).toBeNull();
    expect(otherAgent('[{"cursor_version":"1"}]')).toBeNull();
    expect(otherAgent(`${String.fromCharCode(0xfeff)}{"toolName":"edit"}`)?.said).toBe("it carries toolName, as GitHub Copilot's does");
  });

  it("knows Devin's question by its fields, and names the hook that guards each agent", () => {
    expect(ask({ hook_event_name: 'PreToolUse', tool_name: 'write', prompt_id: 'p' })).toBe("it carries prompt_id, as Devin's does");
    expect(ask({ hook_event_name: 'PreToolUse', tool_name: 'write', tool_provenance: 'builtin' })).toBe("it carries tool_provenance, as Devin's does");
    const adapter = (fields: Record<string, unknown>): string | null => otherAgent(JSON.stringify(fields))?.adapter ?? null;
    expect(adapter({ cursor_version: '1' })).toBe('hook cursor, from .cursor/hooks.json');
    expect(adapter({ toolName: 'edit' })).toBe('hook copilot, from .github/hooks/spec-harness.json');
    expect(adapter({ hook_event_name: 'BeforeTool' })).toBe('hook gemini, from .gemini/settings.json');
    expect(adapter({ prompt_id: 'p' })).toBe('hook devin, from .devin/hooks.v1.json');
    expect(adapter({ hook_event_name: 'PreToolUse', tool_name: 'apply_patch', tool_input: { command: '*** Begin Patch\n*** Add File: a.ts\n*** End Patch' } })).toBe('hook codex, from .codex/hooks.json');
    expect(adapter({ hook_event_name: 'PreToolUse', tool_name: 'x', tool_input: { path: 'a.ts' } })).toBeNull();
    const checked = "the hook input is not one hook claude checks: it carries prompt_id, as Devin's does; hook claude checks the writes of Claude Code's Edit, Write, MultiEdit and NotebookEdit alone, so this one is not checked";
    expect(otherAgentLine({ said: "it carries prompt_id, as Devin's does", adapter: 'hook devin, from .devin/hooks.v1.json' })).toBe(`${checked}: hook devin, from .devin/hooks.v1.json, checks that agent's, and spec-harness init --write writes it where the directory is`);
    expect(otherAgentLine({ said: "it carries prompt_id, as Devin's does", adapter: null })).toBe(checked);
  });
});

describe('a patch in the form apply_patch takes', () => {
  it('names each file it adds, deletes, updates or moves to, once, as written', () => {
    const patch = [
      '*** Begin Patch',
      '*** Add File: src/new.ts',
      '+export const a = 1;',
      '+*** Add File: not/a/header.ts',
      '*** Update File: src/old.ts',
      '*** Move to: src/moved.ts',
      '@@',
      '-a',
      '+b',
      '  *** Delete File: /abs/gone.ts  ',
      '*** Update File: src/new.ts',
      '*** End Patch',
      '',
    ].join('\n');
    expect(patchPaths(patch)).toEqual(['src/new.ts', 'src/old.ts', 'src/moved.ts', '/abs/gone.ts']);
    expect(patchPaths('*** Begin Patch\r\n*** Update File: a.ts\r\n*** End Patch\r\n')).toEqual(['a.ts']);
    expect(patchPaths('no patch here')).toEqual([]);
    expect(patchPaths('*** Add File:   ')).toEqual([]);
    // A name straight after the colon, and a name of one character.
    expect(patchPaths(['*** Update File:x.ts', '*** Add File: a'].join('\n'))).toEqual(['x.ts', 'a']);
  });
});

describe("Codex's question (ADR-0012)", () => {
  const patch = '*** Begin Patch\n*** Update File: src/db/schema.ts\n@@\n-a\n+b\n*** End Patch\n';
  const codex = (fields: Record<string, unknown>): string => JSON.stringify({ session_id: 's', turn_id: 't', hook_event_name: 'PreToolUse', cwd: '/repo', tool_use_id: 'call_1', ...fields });

  it('reads the files apply_patch writes from the patch it carries, and from a shell command that hands it one', () => {
    expect(parseCodexHook(codex({ tool_name: 'apply_patch', tool_input: { command: patch } }))).toEqual({ event: 'PreToolUse', tool: 'apply_patch', cwd: '/repo', paths: ['src/db/schema.ts'], session: 's', call: 'call_1' });
    expect(parseCodexHook(codex({ tool_name: 'Bash', tool_input: { command: `apply_patch <<'EOF'\n${patch}EOF` } }))).toMatchObject({ tool: 'Bash', paths: ['src/db/schema.ts'] });
    // apply_patch's command is its patch, with the line that opens it or without.
    expect(parseCodexHook(codex({ tool_name: 'apply_patch', tool_input: { command: '*** Update File: a.ts' } }))).toMatchObject({ tool: 'apply_patch', paths: ['a.ts'] });
  });

  it('reads past a byte-order mark, and a tool with no tool_input as one that writes no file', () => {
    expect(parseCodexHook(`${String.fromCharCode(0xfeff)}${codex({ tool_name: 'apply_patch', tool_input: { command: patch } })}`)).toMatchObject({ tool: 'apply_patch', paths: ['src/db/schema.ts'] });
    expect(parseCodexHook(codex({ tool_name: 'Bash' }))).toMatchObject({ tool: 'Bash', paths: [] });
  });

  it('reads a shell command with no patch as writing no file, and a writing tool of Claude Code\'s as hook claude does', () => {
    expect(parseCodexHook(codex({ tool_name: 'Bash', tool_input: { command: 'ls' } }))).toMatchObject({ tool: 'Bash', paths: [] });
    expect(parseCodexHook(codex({ tool_name: 'Write', tool_input: { file_path: 'a.ts' } }))).toMatchObject({ paths: ['a.ts'] });
    expect(parseCodexHook(codex({ tool_name: 'Bash', tool_input: { command: 7 } }))).toMatchObject({ paths: [] });
  });

  it('says what it cannot read: no JSON, apply_patch with no patch, a patch that names no file', () => {
    expect(parseCodexHook('nope')).toEqual({ error: 'the hook input is not JSON' });
    expect(parseCodexHook(codex({ tool_name: 'apply_patch', tool_input: {} }))).toEqual({ error: 'the hook input names apply_patch and no patch in tool_input.command' });
    expect(parseCodexHook(codex({ tool_name: 'apply_patch', tool_input: { command: '*** Begin Patch\n*** End Patch\n' } }))).toEqual({ error: 'the hook input names apply_patch with a patch that names no file' });
    expect(parseCodexHook(codex({ tool_name: 'Bash', tool_input: { command: 'echo "*** Begin Patch"' } }))).toEqual({ error: 'the hook input names Bash with a patch that names no file' });
  });
});

describe("Copilot's question (ADR-0012)", () => {
  const copilot = (fields: Record<string, unknown>): string => JSON.stringify({ sessionId: 'c1', timestamp: 1_731_400_000_000, cwd: '/repo', ...fields });

  it('reads a writing tool\'s file from its arguments, given as a JSON string or as an object', () => {
    expect(COPILOT_WRITING_TOOLS).toEqual(['create', 'edit', 'str_replace_editor', 'apply_patch']);
    expect(parseCopilotHook(copilot({ toolName: 'edit', toolArgs: JSON.stringify({ path: 'src/a.ts', old_str: 'a', new_str: 'b' }) }))).toEqual({ event: 'PreToolUse', tool: 'edit', cwd: '/repo', paths: ['src/a.ts'], session: 'c1', call: null });
    // Each field once, in the order they are read, an empty one not at all.
    expect(parseCopilotHook(copilot({ toolName: 'create', toolArgs: { file_path: 'b.ts', filePath: 'c.ts', filename: 'e.ts', file: 'd.ts', path: '' } }))).toMatchObject({ paths: ['b.ts', 'c.ts', 'e.ts', 'd.ts'] });
    expect(parseCopilotHook(copilot({ toolName: 'create', toolArgs: { path: 'a.ts', file: 'a.ts' } }))).toMatchObject({ paths: ['a.ts'] });
    expect(parseCopilotHook(copilot({ toolName: 'apply_patch', toolArgs: { input: '*** Begin Patch\n*** Add File: e.ts\n+x\n*** End Patch' } }))).toMatchObject({ paths: ['e.ts'] });
    // A file a field and the patch both name is read once; an argument that is no text, or no patch, names none.
    expect(parseCopilotHook(copilot({ toolName: 'apply_patch', toolArgs: { path: 'e.ts', lines: 3, note: 'no patch', input: '*** Begin Patch\n*** Add File: e.ts\n*** Add File: f.ts\n*** End Patch' } }))).toMatchObject({ paths: ['e.ts', 'f.ts'] });
  });

  it('reads past a byte-order mark, and a cwd or a session that is no string as none', () => {
    expect(parseCopilotHook(`${String.fromCharCode(0xfeff)}${copilot({ toolName: 'edit', toolArgs: { path: 'a.ts' } })}`)).toMatchObject({ tool: 'edit', paths: ['a.ts'] });
    expect(parseCopilotHook(JSON.stringify({ sessionId: 7, cwd: 3, toolName: 'edit', toolArgs: { path: 'a.ts' } }))).toEqual({ event: 'PreToolUse', tool: 'edit', cwd: null, paths: ['a.ts'], session: null, call: null });
  });

  it('reads any other tool as writing no file, and the form Claude Code\'s hooks have as hook claude reads it', () => {
    expect(parseCopilotHook(copilot({ toolName: 'bash', toolArgs: '{"command":"ls"}' }))).toMatchObject({ tool: 'bash', paths: [] });
    expect(parseCopilotHook(JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Write', cwd: '/repo', tool_input: { file_path: 'f.ts' } }))).toMatchObject({ tool: 'Write', paths: ['f.ts'] });
  });

  it('says what it cannot read', () => {
    expect(parseCopilotHook('{')).toEqual({ error: 'the hook input is not JSON' });
    for (const text of ['[]', 'null', '7']) expect(parseCopilotHook(text), text).toEqual({ error: 'the hook input is not a JSON object' });
    expect(parseCopilotHook(copilot({ toolName: 3 }))).toEqual({ error: 'the hook input names no tool' });
    expect(parseCopilotHook(copilot({ toolName: 'edit', toolArgs: '{path' }))).toEqual({ error: 'the hook input names edit with arguments that are not JSON' });
    expect(parseCopilotHook(copilot({ toolName: 'edit', toolArgs: { old_str: 'a' } }))).toEqual({ error: 'the hook input names edit and no file it writes' });
    expect(parseCopilotHook(copilot({ toolName: 'create' }))).toEqual({ error: 'the hook input names create and no file it writes' });
  });
});

describe("Cursor's, Gemini CLI's and Devin's questions (ADR-0012)", () => {
  it("reads Cursor's preToolUse: every edit as Write, its file under any name an editing tool gives one", () => {
    const cursor = (fields: Record<string, unknown>) => JSON.stringify({ conversation_id: 'c1', cursor_version: '1.7', hook_event_name: 'preToolUse', cwd: '/repo', ...fields });
    expect(parseCursorHook(cursor({ tool_name: 'Write', tool_use_id: 't1', tool_input: { file_path: 'src/a.ts', content: 'x' } }))).toEqual({ event: 'PreToolUse', tool: 'Write', cwd: '/repo', paths: ['src/a.ts'], session: 'c1', call: 't1' });
    expect(parseCursorHook(cursor({ tool_name: 'Write', tool_input: { path: 'b.ts', filePath: 'c.ts', filename: 'e.ts', file: 'd.ts' } }))).toMatchObject({ paths: ['b.ts', 'c.ts', 'e.ts', 'd.ts'] });
    expect(parseCursorHook(cursor({ tool_name: 'Write', tool_input: { content: 'x' } }))).toEqual({ error: 'the hook input names Write and no file it writes' });
    expect(parseCursorHook(cursor({ tool_name: 'Write' }))).toEqual({ error: 'the hook input names Write and no file it writes' });
    // A tool that writes no file, and another event, ask nothing.
    expect(parseCursorHook(cursor({ tool_name: 'Shell', tool_input: { command: 'ls' } }))).toEqual({ event: 'PreToolUse', tool: 'Shell', cwd: '/repo', paths: [], session: 'c1', call: null });
    expect(parseCursorHook(cursor({ hook_event_name: 'postToolUse', tool_name: 'Write', tool_input: { file_path: 'a.ts' } }))).toMatchObject({ event: 'postToolUse', paths: [] });
    expect(parseCursorHook(cursor({ hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: 'a.ts' } }))).toMatchObject({ event: 'PreToolUse', paths: [] });
    expect(parseCursorHook(cursor({ tool_name: 'Edit', tool_input: { file_path: 'a.ts' } }))).toMatchObject({ paths: [] });
  });

  it("reads Gemini CLI's BeforeTool: write_file and replace, by file_path", () => {
    const gemini = (fields: Record<string, unknown>) => JSON.stringify({ session_id: 'g1', hook_event_name: 'BeforeTool', cwd: '/repo', ...fields });
    expect(parseGeminiHook(gemini({ tool_name: 'write_file', tool_input: { file_path: 'a.ts', content: 'x' } }))).toEqual({ event: 'PreToolUse', tool: 'write_file', cwd: '/repo', paths: ['a.ts'], session: 'g1', call: null });
    expect(parseGeminiHook(gemini({ tool_name: 'replace', tool_input: { file_path: '/repo/b.ts', path: 'c.ts' } }))).toMatchObject({ tool: 'replace', paths: ['/repo/b.ts'] });
    expect(parseGeminiHook(gemini({ tool_name: 'replace', tool_input: { path: 'c.ts' } }))).toEqual({ error: 'the hook input names replace and no file it writes' });
    expect(parseGeminiHook(gemini({ tool_name: 'read_file', tool_input: { file_path: 'a.ts' } }))).toMatchObject({ tool: 'read_file', paths: [] });
    expect(parseGeminiHook(gemini({ hook_event_name: 'AfterTool', tool_name: 'write_file', tool_input: { file_path: 'a.ts' } }))).toMatchObject({ event: 'AfterTool', paths: [] });
  });

  it("reads Devin's PreToolUse: write, edit, apply_patch and notebook_edit, every name a file is given and a patch's files", () => {
    const devin = (fields: Record<string, unknown>) => JSON.stringify({ session_id: 'd1', prompt_id: 'p', hook_event_name: 'PreToolUse', cwd: '/repo', ...fields });
    expect(parseDevinHook(devin({ tool_name: 'write', tool_input: { file_path: 'a.ts' } }))).toEqual({ event: 'PreToolUse', tool: 'write', cwd: '/repo', paths: ['a.ts'], session: 'd1', call: null });
    expect(parseDevinHook(devin({ tool_name: 'edit', tool_input: { path: 'b.ts' } }))).toMatchObject({ paths: ['b.ts'] });
    expect(parseDevinHook(devin({ tool_name: 'notebook_edit', tool_input: { notebook_path: 'n.ipynb' } }))).toMatchObject({ paths: ['n.ipynb'] });
    expect(parseDevinHook(devin({ tool_name: 'apply_patch', tool_input: { patch: '*** Begin Patch\n*** Update File: c.ts\n*** Move to: d.ts\n*** End Patch' } }))).toMatchObject({ paths: ['c.ts', 'd.ts'] });
    expect(parseDevinHook(devin({ tool_name: 'apply_patch', tool_input: { patch: 'not one' } }))).toEqual({ error: 'the hook input names apply_patch and no file it writes' });
    expect(parseDevinHook(devin({ tool_name: 'exec', tool_input: { command: 'ls' } }))).toMatchObject({ tool: 'exec', paths: [] });
    expect(parseDevinHook(devin({ tool_name: 'Write', tool_input: { file_path: 'a.ts' } }))).toMatchObject({ paths: [] });
  });

  it('reads the session and the call where they are strings alone, and refuses what it cannot read', () => {
    for (const parse of [parseCursorHook, parseGeminiHook, parseDevinHook]) {
      expect(parse('{'), parse.name).toEqual({ error: 'the hook input is not JSON' });
      for (const text of ['[]', 'null', '7']) expect(parse(text), text).toEqual({ error: 'the hook input is not a JSON object' });
      expect(parse(JSON.stringify({ tool_name: 'x' })), parse.name).toEqual({ error: 'the hook input names no event or tool' });
      expect(parse(JSON.stringify({ hook_event_name: 'x', tool_name: 3 })), parse.name).toEqual({ error: 'the hook input names no event or tool' });
    }
    expect(parseGeminiHook(`${String.fromCharCode(0xfeff)}${JSON.stringify({ hook_event_name: 'BeforeTool', tool_name: 'write_file', tool_input: { file_path: 'a.ts' } })}`)).toMatchObject({ paths: ['a.ts'] });
    expect(parseGeminiHook(JSON.stringify({ session_id: 7, cwd: 3, tool_use_id: 4, hook_event_name: 'BeforeTool', tool_name: 'write_file', tool_input: { file_path: 'a.ts' } }))).toEqual({ event: 'PreToolUse', tool: 'write_file', cwd: null, paths: ['a.ts'], session: null, call: null });
    expect(parseGeminiHook(JSON.stringify({ hook_event_name: 'BeforeTool', tool_name: 'write_file', tool_input: 'a.ts' }))).toEqual({ error: 'the hook input names write_file and no file it writes' });
    expect(parseGeminiHook(JSON.stringify({ hook_event_name: 'BeforeTool', tool_name: 'write_file', tool_input: { file_path: '' } }))).toEqual({ error: 'the hook input names write_file and no file it writes' });
  });
});

describe('the files an agent\'s question names (ADR-0012, amended 2026-12-05)', () => {
  it('reads a patch only from a string that holds one, passes over an argument that is no string, and names each file once', () => {
    const question = (input: Record<string, unknown>): string => JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'apply_patch', session_id: 's', tool_input: input });
    const patch = '*** Begin Patch\n*** Update File: a.ts\n@@\n-a\n+b\n*** End Patch\n';
    // A file named in a field and again in the patch is one file; a number, an object and a string that only looks like a patch's line name none.
    expect(parseDevinHook(question({ file_path: 'a.ts', patch, count: 5, options: { x: 1 }, note: '*** Add File: b.ts' }))).toMatchObject({ paths: ['a.ts'] });
    expect(parseDevinHook(question({ patch, also: '*** Begin Patch\n*** Add File: c.ts\n*** Update File: a.ts\n*** End Patch\n' }))).toMatchObject({ paths: ['a.ts', 'c.ts'] });
  });
});

describe("answering Codex and Copilot (ADR-0012)", () => {
  it('refuses for Codex in the words Claude Code reads, and refuses where the guard would ask, saying why', () => {
    expect(codexResponse([decision('allow'), decision('warn')])).toEqual({ stdout: '', exitCode: 0 });
    const denied = JSON.parse(codexResponse([decision('ask', 'y.ts'), decision('deny', 'x.ts')]).stdout);
    expect(denied).toEqual({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'spec-harness: x.ts is deny. Next: fix x.ts.' } });
    const asked = codexResponse([decision('ask', 'y.ts')]);
    expect(asked.exitCode).toBe(0);
    expect(JSON.parse(asked.stdout).hookSpecificOutput).toEqual({
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason:
        "spec-harness: this write is the person's to decide, and Codex cannot ask them through a hook, so it is refused: approve it outside the session, or run it in Claude Code, which asks\nspec-harness: y.ts is ask. Next: fix y.ts.",
    });
  });

  it('answers Copilot with permissionDecision at the top, deny or ask, and its reason', () => {
    expect(copilotResponse([decision('allow')])).toEqual({ stdout: '', exitCode: 0 });
    expect(copilotResponse([decision('deny', 'x.ts'), decision('ask', 'y.ts')])).toEqual({ stdout: `${JSON.stringify({ permissionDecision: 'deny', permissionDecisionReason: 'spec-harness: x.ts is deny. Next: fix x.ts.' })}\n`, exitCode: 0 });
    expect(JSON.parse(copilotResponse([decision('ask', 'y.ts')]).stdout)).toEqual({ permissionDecision: 'ask', permissionDecisionReason: 'spec-harness: y.ts is ask. Next: fix y.ts.' });
  });

  it('refuses for Cursor, Gemini CLI and Devin in their words, where the guard refuses or would ask, and says nothing where it allows', () => {
    for (const answer of [cursorResponse, geminiResponse, devinResponse]) expect(answer([decision('allow'), decision('warn')])).toEqual({ stdout: '', exitCode: 0 });
    const denied = 'spec-harness: x.ts is deny. Next: fix x.ts.';
    expect(cursorResponse([decision('ask', 'y.ts'), decision('deny', 'x.ts')])).toEqual({ stdout: `${JSON.stringify({ permission: 'deny', user_message: denied, agent_message: denied })}\n`, exitCode: 0 });
    expect(geminiResponse([decision('deny', 'x.ts')])).toEqual({ stdout: `${JSON.stringify({ decision: 'deny', reason: denied })}\n`, exitCode: 0 });
    expect(devinResponse([decision('deny', 'x.ts')])).toEqual({ stdout: `${JSON.stringify({ decision: 'block', reason: denied })}\n`, exitCode: 0 });
    const asked = (name: string) => `spec-harness: this write is the person's to decide, and ${name} cannot ask them through a hook, so it is refused: approve it outside the session, or run it in Claude Code, which asks\nspec-harness: y.ts is ask. Next: fix y.ts.`;
    expect(JSON.parse(cursorResponse([decision('ask', 'y.ts')]).stdout)).toEqual({ permission: 'deny', user_message: asked('Cursor'), agent_message: asked('Cursor') });
    expect(JSON.parse(geminiResponse([decision('ask', 'y.ts')]).stdout)).toEqual({ decision: 'deny', reason: asked('Gemini CLI') });
    expect(JSON.parse(devinResponse([decision('ask', 'y.ts')]).stdout)).toEqual({ decision: 'block', reason: asked('Devin') });
  });

  it('answers and reads each agent by its own name, and no other word', () => {
    expect(AGENT_RESPONSES).toEqual({ codex: codexResponse, copilot: copilotResponse, cursor: cursorResponse, gemini: geminiResponse, devin: devinResponse });
    expect(AGENT_QUESTIONS).toEqual({ codex: parseCodexHook, copilot: parseCopilotHook, cursor: parseCursorHook, gemini: parseGeminiHook, devin: parseDevinHook });
    for (const word of ['codex', 'copilot', 'cursor', 'gemini', 'devin']) expect(isAgent(word), word).toBe(true);
    for (const word of ['claude', 'git', 'constructor', 'toString', '', undefined]) expect(isAgent(word), String(word)).toBe(false);
    // One agent named is one, whatever the others are.
    expect(['codex', 'nope'].map((word) => isAgent(word))).toEqual([true, false]);
  });

  it('holds a write it cannot check, in each agent\'s words', () => {
    const why = 'spec-harness: why. Next: run spec-harness doctor, and fix what it says.';
    expect(JSON.parse(heldResponse('cursor', 'why').stdout)).toEqual({ permission: 'deny', user_message: why, agent_message: why });
    expect(JSON.parse(heldResponse('gemini', 'why').stdout)).toEqual({ decision: 'deny', reason: why });
    expect(JSON.parse(heldResponse('devin', 'why').stdout)).toEqual({ decision: 'block', reason: why });
    expect(JSON.parse(heldResponse('copilot', 'why').stdout)).toEqual({ permissionDecision: 'deny', permissionDecisionReason: 'spec-harness: why. Next: run spec-harness doctor, and fix what it says.' });
    expect(JSON.parse(heldResponse('codex', 'why', 'mend it').stdout).hookSpecificOutput).toEqual({ hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'spec-harness: why. Next: mend it.' });
  });
});

describe('answering Claude Code', () => {
  it('refuses before the write, with every refused path, its reason and the next step', () => {
    const response = claudeResponse('PreToolUse', [decision('allow'), decision('deny', 'x.ts'), decision('ask', 'y.ts'), decision('deny', 'z.ts')]);
    expect(response.exitCode).toBe(0);
    expect(response.stdout.endsWith('\n')).toBe(true);
    expect(JSON.parse(response.stdout)).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: 'spec-harness: x.ts is deny. Next: fix x.ts.\nspec-harness: z.ts is deny. Next: fix z.ts.',
      },
    });
  });

  it('asks the person when nothing is refused and something is to be asked', () => {
    const response = claudeResponse('PreToolUse', [decision('warn'), decision('ask', 'y.ts')]);
    expect(JSON.parse(response.stdout)).toEqual({
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: 'spec-harness: y.ts is ask. Next: fix y.ts.' },
    });
  });

  it('says nothing before a write it allows or only warns about: never "allow"', () => {
    // "allow" would skip the person's own permission prompt.
    expect(claudeResponse('PreToolUse', [decision('allow'), decision('warn')])).toEqual({ stdout: '', exitCode: 0 });
    expect(claudeResponse('PreToolUse', [])).toEqual({ stdout: '', exitCode: 0 });
    for (const verdicts of [['allow'], ['warn'], ['ask'], ['deny'], ['allow', 'warn', 'ask', 'deny']] as Verdict[][]) {
      for (const event of ['PreToolUse', 'PostToolUse', 'Stop']) {
        expect(claudeResponse(event, verdicts.map((v) => decision(v))).stdout).not.toContain('"allow"');
      }
    }
  });

  it('warns after a write outside the scope, as context for the model', () => {
    const response = claudeResponse('PostToolUse', [decision('allow'), decision('warn', 'w.ts'), decision('deny', 'd.ts')]);
    expect(response.exitCode).toBe(0);
    expect(JSON.parse(response.stdout)).toEqual({
      hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: 'spec-harness: w.ts is warn. Next: fix w.ts.' },
    });
  });

  it('says nothing after a write it has nothing to warn about, and nothing to other events', () => {
    expect(claudeResponse('PostToolUse', [decision('allow'), decision('deny')])).toEqual({ stdout: '', exitCode: 0 });
    expect(claudeResponse('UserPromptSubmit', [decision('deny'), decision('warn')])).toEqual({ stdout: '', exitCode: 0 });
  });
});

describe('answering git', () => {
  it('stops a commit that changes a refused path, and one that would need a question', () => {
    const response = gitResponse([decision('allow'), decision('deny', 'x.ts'), decision('ask', 'y.ts')]);
    expect(response.exitCode).toBe(1);
    expect(response.text).toBe(
      [
        'refused  x.ts is deny',
        '         fix x.ts',
        'refused  y.ts is ask',
        '         fix y.ts',
        "spec-harness: 2 file(s) this round may not change; the commit was stopped",
        '',
      ].join('\n'),
    );
  });

  it('lets a commit through with a warning for a path outside the scope', () => {
    const response = gitResponse([decision('warn', 'w.ts'), decision('allow')]);
    expect(response).toEqual({ text: 'warning  w.ts is warn\n         fix w.ts\n', exitCode: 0 });
  });

  it('says nothing about a commit it allows', () => {
    expect(gitResponse([decision('allow'), decision('allow')])).toEqual({ text: '', exitCode: 0 });
    expect(gitResponse([])).toEqual({ text: '', exitCode: 0 });
  });
});

describe("what is staged of a round's own archive", () => {
  const LIVE = 'briefs/001_rotate.md';
  const ARCHIVED = 'briefs/archive/001_rotate.md';
  const OTHER = 'briefs/002_other.md';
  const moved = { status: 'R', from: LIVE, path: ARCHIVED } as const;
  const added = { status: 'A', path: ARCHIVED } as const;
  const deleted = { status: 'D', path: LIVE } as const;

  it('reads the move as a rename, and as a file deleted and a file added', () => {
    expect(stagedArchive([moved], ARCHIVED, [])).toBe('alone');
    expect(stagedArchive([deleted, added], ARCHIVED, [])).toBe('alone');
    expect(stagedArchive([added, deleted], ARCHIVED, [])).toBe('alone');
  });

  it('takes a live brief whose links the archive rewrote, and no other file beside the move', () => {
    const rewritten = { status: 'M', path: OTHER } as const;
    expect(stagedArchive([moved, rewritten], ARCHIVED, [OTHER])).toBe('alone');
    expect(stagedArchive([moved, rewritten], ARCHIVED, [])).toBe('beside');
    expect(stagedArchive([moved, { status: 'D', path: OTHER }], ARCHIVED, [OTHER])).toBe('beside');
    expect(stagedArchive([deleted, added, { status: 'A', path: 'src/a.ts' }], ARCHIVED, [])).toBe('beside');
  });

  it('reads a file of another name that arrives at the archive as no brief, whatever git pairs it with', () => {
    expect(stagedArchive([{ status: 'R', from: 'src/db/schema.ts', path: ARCHIVED }], ARCHIVED, [])).toBe('beside');
    expect(stagedArchive([{ status: 'D', path: 'src/db/schema.ts' }, added], ARCHIVED, [])).toBe('beside');
    expect(stagedArchive([added], ARCHIVED, [])).toBe('beside');
  });

  it('finds no archive where the file is not one the commit brings', () => {
    expect(stagedArchive([{ status: 'M', path: ARCHIVED }], ARCHIVED, [])).toBe('absent');
    expect(stagedArchive([{ status: 'D', path: ARCHIVED }], ARCHIVED, [])).toBe('absent');
    expect(stagedArchive([{ status: 'A', path: 'src/a.ts' }], ARCHIVED, [])).toBe('absent');
    expect(stagedArchive([], ARCHIVED, [])).toBe('absent');
  });
});

describe('the hook as a session starts', () => {
  it('reads a SessionStart question, which names no tool and no file, and no other event without a tool', () => {
    expect(SESSION_START).toBe('SessionStart');
    expect(parseClaudeHook(JSON.stringify({ hook_event_name: 'SessionStart', cwd: '/repo', source: 'resume' }))).toEqual({ event: 'SessionStart', tool: '', cwd: '/repo', paths: [], session: null, call: null });
    // A tool named beside it is read as named, and a file only a writing tool's.
    expect(parseClaudeHook(JSON.stringify({ hook_event_name: 'SessionStart', tool_name: 'Edit', tool_input: { file_path: '/repo/a.ts' } }))).toEqual({ event: 'SessionStart', tool: 'Edit', cwd: null, paths: ['/repo/a.ts'], session: null, call: null });
    expect(parseClaudeHook(JSON.stringify({ hook_event_name: 'SessionStart', tool_name: 7, tool_input: { file_path: '/repo/a.ts' } }))).toEqual({ event: 'SessionStart', tool: '', cwd: null, paths: [], session: null, call: null });
    for (const event of ['UserPromptSubmit', 'sessionstart', 'stop', 'SubagentStop']) expect(parseClaudeHook(JSON.stringify({ hook_event_name: event })), event).toEqual({ error: 'the hook input names no event or tool' });
    expect(parseClaudeHook(JSON.stringify({ tool_name: 'Edit' }))).toEqual({ error: 'the hook input names no event or tool' });
  });

  it('says a problem once for the person and once for Claude, exit 0, and nothing where there is none', () => {
    expect(sessionResponse(null)).toEqual({ stdout: '', exitCode: 0 });
    const said = sessionResponse('every write is held');
    expect(said.exitCode).toBe(0);
    expect(said.stdout.endsWith('}\n')).toBe(true);
    expect(JSON.parse(said.stdout)).toEqual({ systemMessage: 'spec-harness: every write is held', hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'spec-harness: every write is held' } });
  });
});

describe('the write a configuration that does not load lets through', () => {
  it("decides nothing, so the person's own prompt stands, and says the line once for the person and once for Claude, exit 0", () => {
    const said = mendResponse('the file does not load');
    expect(said.exitCode).toBe(0);
    expect(said.stdout.endsWith('}\n')).toBe(true);
    expect(JSON.parse(said.stdout)).toStrictEqual({ systemMessage: 'spec-harness: the file does not load', hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: 'spec-harness: the file does not load' } });
  });
});

describe('what the run before a write keeps for the run after it', () => {
  const request: HookRequest = { event: 'PreToolUse', tool: 'Edit', cwd: '/repo', paths: ['/repo/a.ts'], session: 'abc-123', call: 'toolu_01ABC' };
  const line = { root: undefined, brief: undefined, base: undefined };
  const env = { CLAUDE_PROJECT_DIR: '/repo', HOME: '/home/a' };
  const record = callRecord(request, line, '/repo', env, '0.19.0')!;

  it('names the call by its session, its call, the tool, its paths, its directories, its line and the variables the hook reads', () => {
    expect(record).toEqual({
      release: '0.19.0',
      session: 'abc-123',
      call: 'toolu_01ABC',
      tool: 'Edit',
      paths: ['/repo/a.ts'],
      cwd: '/repo',
      line: [null, null, null],
      started: '/repo',
      env: ['/repo', null, null, null, null, null, null, null, null, null, null, null, null, null, null],
    });
    expect(CALL_VARIABLES).toEqual([
      'CLAUDE_PROJECT_DIR',
      'SPEC_BRIEF',
      'GITHUB_HEAD_REF',
      'GITHUB_REF_TYPE',
      'GITHUB_REF_NAME',
      'CI_MERGE_REQUEST_SOURCE_BRANCH_NAME',
      'CI_COMMIT_BRANCH',
      'TF_BUILD',
      'SYSTEM_PULLREQUEST_SOURCEBRANCH',
      'BUILD_SOURCEBRANCH',
      'JENKINS_URL',
      'CHANGE_BRANCH',
      'CHANGE_ID',
      'TAG_NAME',
      'BRANCH_NAME',
    ]);
    expect(callRecord(request, { root: '/r', brief: '001', base: 'main' }, '/repo', env, '0.19.0')?.line).toEqual(['/r', '001', 'main']);
    expect(callFile(record)).toBe('abc-123.toolu_01ABC.json');
  });

  it('names no call where the question names no session or call, or one no file could be named by', () => {
    for (const ids of [
      { session: null, call: 'toolu_01' },
      { session: 'abc', call: null },
      { session: '', call: 'toolu_01' },
      { session: 'abc', call: '../toolu_01' },
      { session: 'a/b', call: 'toolu_01' },
      { session: 'abc', call: 'toolu 01' },
      { session: 'abc', call: `x${'1'.repeat(256)}` },
    ]) {
      expect(callRecord({ ...request, ...ids }, line, '/repo', env, '0.19.0'), JSON.stringify(ids)).toBeNull();
    }
    expect(callRecord({ ...request, call: '1'.repeat(256) }, line, '/repo', env, '0.19.0')).not.toBeNull();
  });

  it('answers the call it was kept for with the warnings it decided, and nothing for one that decided none', () => {
    const warned = [decision('warn', 'notes.md'), decision('allow'), decision('ask', 'b.ts')];
    expect(warningsOf(warned)).toEqual([{ message: 'notes.md is warn', hint: 'fix notes.md' }]);
    const kept = keptCall(record, warningsOf(warned));
    expect(kept.endsWith('}\n')).toBe(true);
    expect(warningsKept(kept, record)).toEqual([{ message: 'notes.md is warn', hint: 'fix notes.md' }]);
    expect(afterResponse(warningsKept(kept, record)!)).toEqual(claudeResponse('PostToolUse', warned));
    expect(warningsKept(keptCall(record, []), record)).toEqual([]);
    expect(afterResponse([])).toEqual({ stdout: '', exitCode: 0 });
  });

  it("answers no other call with them: any part of the call that differs is another call's", () => {
    const kept = keptCall(record, [{ message: 'm', hint: 'h' }]);
    const others: Partial<typeof record>[] = [
      { release: '0.18.0' },
      { session: 'abc-124' },
      { call: 'toolu_01ABD' },
      { tool: 'Write' },
      { paths: ['/repo/b.ts'] },
      { cwd: '/repo/src' },
      { line: ['/r', null, null] },
      { started: '/elsewhere' },
      { env: ['/repo', '001', null, null, null, null, null] },
    ];
    for (const other of others) expect(warningsKept(kept, { ...record, ...other }), JSON.stringify(other)).toBeNull();
  });

  it('reads nothing kept that is not JSON, holds no record, or holds anything but warnings', () => {
    for (const text of [
      '',
      '{ "record": ',
      'null',
      '[]',
      JSON.stringify({ warnings: [] }),
      JSON.stringify({ record, warnings: null }),
      JSON.stringify({ record, warnings: {} }),
      JSON.stringify({ record, warnings: [{ message: 'm' }] }),
      JSON.stringify({ record, warnings: [{ hint: 'h' }] }),
      JSON.stringify({ record, warnings: [{ message: 1, hint: 'h' }] }),
      JSON.stringify({ record, warnings: [null] }),
      JSON.stringify({ record, warnings: ['m'] }),
    ]) {
      expect(warningsKept(text, record), text).toBeNull();
    }
    // What a warning holds besides its message and its next step is not read.
    expect(warningsKept(JSON.stringify({ record, warnings: [{ message: 'm', hint: 'h', verdict: 'deny' }] }), record)).toEqual([{ message: 'm', hint: 'h' }]);
  });
});

describe("the session spec-brief's answers are kept for", () => {
  const request: HookRequest = { event: 'PreToolUse', tool: 'Edit', cwd: '/repo', paths: ['/repo/a.ts'], session: 'abc-123', call: null };

  it("is the question's session, in the form Claude Code's ids have, whether or not it names a call", () => {
    expect(sessionOf(request)).toBe('abc-123');
    expect(sessionOf({ ...request, event: SESSION_START, tool: '', paths: [] })).toBe('abc-123');
    expect(sessionOf({ ...request, session: 'a'.repeat(256) })).toBe('a'.repeat(256));
  });

  it('is none where the question names none, or one in another form', () => {
    for (const session of [null, '', '../abc', 'a/b', 'a b', `x${'1'.repeat(256)}`]) expect(sessionOf({ ...request, session }), String(session)).toBeNull();
  });
});

describe('the hook as a turn ends', () => {
  it('reads a Stop question, which names no tool and no file', () => {
    expect(TURN_END).toBe('Stop');
    expect(parseClaudeHook(JSON.stringify({ session_id: 's', hook_event_name: 'Stop', cwd: '/repo', stop_hook_active: false, last_assistant_message: 'Done.' }))).toEqual({ event: 'Stop', tool: '', cwd: '/repo', paths: [], session: 's', call: null });
    expect(parseClaudeHook(JSON.stringify({ hook_event_name: 'Stop', tool_name: 7, tool_input: { file_path: '/repo/a.ts' } }))).toEqual({ event: 'Stop', tool: '', cwd: null, paths: [], session: null, call: null });
  });

  it('answers with the report alone, as a message, exit 0, and nothing where there is none', () => {
    expect(turnResponse(null)).toEqual({ stdout: '', exitCode: 0 });
    const said = turnResponse('spec-harness: one\n- two');
    expect(said.exitCode).toBe(0);
    expect(said.stdout.endsWith('}\n')).toBe(true);
    expect(said.stdout.split('\n')).toHaveLength(2);
    // No field that would have Claude go on: no decision, no context, no continue.
    expect(JSON.parse(said.stdout)).toEqual({ systemMessage: 'spec-harness: one\n- two' });
  });
});

describe('a tool writingTools names (ADR-0005, amended 2026-12-06)', () => {
  const question = (fields: Record<string, unknown>): string => JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'mcp__fs__move', cwd: '/repo', ...fields });

  it('is one the guard knows, so nothing is said of it as of another agent', () => {
    const raw = question({ tool_input: { path: 'a.ts' } });
    expect(otherAgent(raw)?.said).toBe('its tool mcp__fs__move, which the guard does not know, names a file in path');
    expect(otherAgent(raw, true)).toBeNull();
    // Another agent's question is still one, whatever tool it names.
    expect(otherAgent(JSON.stringify({ cursor_version: '1', tool_name: 'mcp__fs__move' }), true)?.said).toBe("it carries cursor_version, as Cursor's does");
  });

  it("is read from its input: Claude Code's tool_input, or Copilot's toolArgs, as an object or as JSON text", () => {
    expect(toolInput(question({ tool_input: { path: 'src/a.ts' } }))).toEqual({ path: 'src/a.ts' });
    expect(toolInput(`${String.fromCharCode(0xfeff)}${question({ tool_input: { path: 'src/a.ts' } })}`)).toEqual({ path: 'src/a.ts' });
    expect(toolInput(question({}))).toBeUndefined();
    expect(toolInput(JSON.stringify({ toolName: 'mcp__fs__move', toolArgs: { path: 'src/a.ts' } }))).toEqual({ path: 'src/a.ts' });
    expect(toolInput(JSON.stringify({ toolName: 'mcp__fs__move', toolArgs: '{"path":"src/a.ts"}', tool_input: { path: 'b' } }))).toEqual({ path: 'src/a.ts' });
    expect(toolInput(JSON.stringify({ toolName: 'mcp__fs__move' }))).toBeUndefined();
    expect(toolInput(JSON.stringify({ toolName: 'mcp__fs__move', toolArgs: 'not json' }))).toBeNull();
    for (const raw of ['not json', '[1]', 'null', '"x"']) expect(toolInput(raw), raw).toBeNull();
  });

  it('names the files its input holds in the fields it is given, each once, in the order of the fields', () => {
    expect(configuredPaths({ path: 'src/a.ts' }, ['path'])).toEqual(['src/a.ts']);
    expect(configuredPaths({ destination: 'src/b.ts', source: 'src/a.ts' }, ['source', 'destination'])).toEqual(['src/a.ts', 'src/b.ts']);
    expect(configuredPaths({ source: 'src/a.ts', destination: 'src/a.ts' }, ['source', 'destination'])).toEqual(['src/a.ts']);
    expect(configuredPaths({ paths: ['src/a.ts', 'src/b.ts', 'src/a.ts'], path: 'src/b.ts' }, ['paths', 'path'])).toEqual(['src/a.ts', 'src/b.ts']);
    expect(configuredPaths({ path: 'src/a.ts', other: 'src/c.ts' }, ['path'])).toEqual(['src/a.ts']);
  });

  it('reads a path where it is a string that is not empty, at the top of the input, and nothing else', () => {
    expect(configuredPaths({ paths: ['', 1, null, true, 'src/a.ts', ['src/b.ts'], { path: 'src/c.ts' }] }, ['paths'])).toEqual(['src/a.ts']);
    expect(configuredPaths({ path: '' }, ['path'])).toEqual([]);
    expect(configuredPaths({ path: 7 }, ['path'])).toEqual([]);
    expect(configuredPaths({ args: { path: 'src/a.ts' } }, ['path'])).toEqual([]);
    expect(configuredPaths({}, ['path'])).toEqual([]);
    for (const input of [null, undefined, 'src/a.ts', ['src/a.ts'], 7]) expect(configuredPaths(input, ['path', '0', 'length']), JSON.stringify(input)).toEqual([]);
    // What an object read from JSON answers to is no field it holds.
    expect(configuredPaths(JSON.parse('{}'), ['constructor', 'toString', '__proto__'])).toEqual([]);
  });

  it('is a write of the files it names beside those the agent read, or a question the hook cannot answer where it names none', () => {
    const request = parseClaudeHook(question({ session_id: 's', tool_input: { source: 'src/a.ts', destination: 'src/b.ts' } })) as HookRequest;
    expect(request.paths).toEqual([]);
    const raw = question({ session_id: 's', tool_input: { source: 'src/a.ts', destination: 'src/b.ts' } });
    expect(writtenBy(request, raw, ['source', 'destination'])).toEqual({ ...request, paths: ['src/a.ts', 'src/b.ts'] });
    expect(writtenBy({ ...request, paths: ['src/b.ts', 'src/p.ts'] }, raw, ['source', 'destination'])).toEqual({ ...request, paths: ['src/b.ts', 'src/p.ts', 'src/a.ts'] });
    expect(writtenBy({ ...request, paths: ['src/p.ts'] }, question({ tool_input: {} }), ['path'])).toEqual({ ...request, paths: ['src/p.ts'] });
    const none = question({ tool_input: { other: 'src/a.ts' } });
    expect(writtenBy(request, none, ['path'])).toEqual({ error: 'the hook input names mcp__fs__move and no file it writes, as a string or a list of strings in path, which writingTools names for it' });
    expect(writtenBy(request, none, ['source', 'destination'])).toEqual({
      error: 'the hook input names mcp__fs__move and no file it writes, as a string or a list of strings in source or destination, which writingTools names for it',
    });
    expect(writtenBy(request, none, ['a', 'b', 'c'])).toEqual({ error: 'the hook input names mcp__fs__move and no file it writes, as a string or a list of strings in a, b or c, which writingTools names for it' });
    expect(writtenBy(request, 'not json', ['path'])).toEqual({ error: 'the hook input names mcp__fs__move and no file it writes, as a string or a list of strings in path, which writingTools names for it' });
  });
});
