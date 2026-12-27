/**
 * A write in a project whose work tree git does not name (ADR-0005).
 *
 * Every hook asks git first which work tree the write is in, and a git that
 * gave no answer, or another tree's, read as "nothing to guard": the write
 * went ahead with no word, in a project whose brief protects the file. What
 * the files on disk say is held against git's answer, and where the harness
 * is set up any answer but the one they give holds the write.
 */

import { cpSync, mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { UnnamedTree } from '../../src/workspace.js';
import { brief, BRIEF_FILE, cleanup, cli, git, repository, ROOT, temp, withEnvironment, write, type Captured } from './helpers.js';

const stub = vi.hoisted(() => ({ exits: null as { readonly code: number; readonly stderr: string; readonly on: string } | null }));

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  type Done = (error: (Error & { code?: number }) | null, stdout: string, stderr: string) => void;
  const started = actual.execFile as unknown as (file: string, args: string[], options: object, done: Done) => unknown;
  /** git as it is, or, for a line that holds `on`, one that says and exits what the test has it. */
  const execFile = (file: string, args: readonly string[], options: object, done: Done): unknown => {
    const { exits } = stub;
    if (basename(file).replace(/\.exe$/i, '') !== 'git' || exits === null || !args.join(' ').includes(exits.on)) return started(file, [...args], options, done);
    setImmediate(() => done(Object.assign(new Error('git failed'), { code: exits.code }), '', exits.stderr));
    return {};
  };
  return { ...actual, execFile };
});

// As `homedir` answers in a process of its own. Stryker runs the tests in a
// thread, whose environment is a copy that the system's call does not read.
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  return { ...actual, homedir: () => process.env[process.platform === 'win32' ? 'USERPROFILE' : 'HOME'] ?? actual.homedir() };
});

afterEach(() => {
  stub.exits = null;
});
afterAll(cleanup);

/** A project on the branch of a brief that protects src/db/**, made once and copied for each test. */
let made = '';
beforeAll(() => {
  const repo = repository({ [BRIEF_FILE]: brief({ affected: ['src/app/**'], protected: ['src/db/**'] }), 'src/db/schema.ts': 'table;\n' });
  repo.git('checkout', '-q', '-b', 'brief/001-rotate');
  made = repo.root;
});

function project(at = join(temp(), 'project')): string {
  cpSync(made, at, { recursive: true });
  return at;
}

const SCHEMA = 'src/db/schema.ts';

type Asker = 'claude' | 'codex' | 'copilot' | 'cursor' | 'gemini' | 'devin';

/** How each agent asks about a write of `path` from `cwd`, and what is in its answer where the write is refused. */
const ASKED: Readonly<Record<Asker, { readonly question: (path: string, cwd: string) => unknown; readonly refuses: (stdout: string) => string | null }>> = {
  claude: {
    question: (path, cwd) => ({ session_id: 's', cwd, hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: path, old_string: 'a', new_string: 'b' } }),
    refuses: () => null,
  },
  codex: {
    question: (path, cwd) => ({ hook_event_name: 'PreToolUse', cwd, tool_name: 'apply_patch', tool_input: { command: ['*** Begin Patch', `*** Update File: ${path}`, '*** End Patch', ''].join('\n') } }),
    refuses: (stdout) => {
      const { hookSpecificOutput: said } = JSON.parse(stdout) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } };
      return said.permissionDecision === 'deny' ? said.permissionDecisionReason : null;
    },
  },
  copilot: {
    question: (path, cwd) => ({ cwd, toolName: 'edit', toolArgs: { path } }),
    refuses: (stdout) => {
      const said = JSON.parse(stdout) as { permissionDecision: string; permissionDecisionReason: string };
      return said.permissionDecision === 'deny' ? said.permissionDecisionReason : null;
    },
  },
  cursor: {
    question: (path, cwd) => ({ conversation_id: 'c', cursor_version: '1.7', hook_event_name: 'preToolUse', cwd, tool_name: 'Write', tool_input: { file_path: path } }),
    refuses: (stdout) => {
      const said = JSON.parse(stdout) as { permission: string; agent_message: string };
      return said.permission === 'deny' ? said.agent_message : null;
    },
  },
  gemini: {
    question: (path, cwd) => ({ session_id: 's', hook_event_name: 'BeforeTool', cwd, tool_name: 'replace', tool_input: { file_path: path } }),
    refuses: (stdout) => {
      const said = JSON.parse(stdout) as { decision: string; reason: string };
      return said.decision === 'deny' ? said.reason : null;
    },
  },
  devin: {
    question: (path, cwd) => ({ session_id: 's', prompt_id: 'p', hook_event_name: 'PreToolUse', cwd, tool_name: 'edit', tool_input: { file_path: path } }),
    refuses: (stdout) => {
      const said = JSON.parse(stdout) as { decision: string; reason: string };
      return said.decision === 'block' ? said.reason : null;
    },
  },
};

type Env = Readonly<Record<string, string | undefined>>;

/** The hook asked about a write as the agent asks it, with `env` what the agent was started in. */
function asked(agent: Asker, path: string, cwd: string, env: Env = {}, question: Record<string, unknown> = {}): Promise<Captured> {
  const stdin = JSON.stringify({ ...(ASKED[agent].question(path, cwd) as object), ...question });
  return withEnvironment(env, () => cli(['hook', agent], cwd, { stdin, env: { ...env, ...(agent === 'claude' ? { CLAUDE_PROJECT_DIR: cwd } : {}) } }));
}

/** Why the write was refused, however the agent is told, or `null` where it went ahead. */
async function refused(agent: Asker, path: string, cwd: string, env: Env = {}): Promise<string | null> {
  const { code, stdout, stderr } = await asked(agent, path, cwd, env);
  if (agent === 'claude') return code === 2 ? stderr : /"permissionDecision":"deny"/.test(stdout) ? stdout : null;
  expect(code).toBe(0);
  return stdout === '' ? null : ASKED[agent].refuses(stdout);
}

const SILENT = { code: 0, stdout: '', stderr: '' };

interface Damage {
  readonly name: string;
  /** What is done to a project; the variables it leaves the agent with, where it is done by them. */
  readonly to: (root: string) => Env | void;
  /** What the refusal says of git. */
  readonly said: string | RegExp;
  /** What it says a person does, where it is not what most have in common. */
  readonly mend?: RegExp;
}

const NOT_A_REPOSITORY = /git names no work tree for .+ \(fatal: .+\)/;

const OTHER_REPOSITORY = /git reads another repository for [^]+ than the files there name, as GIT_DIR has it do/;
const ANOTHER_TREE = /git names .+ as the work tree of .+project, and the files on disk say that one begins at .+project/;

const DAMAGES: readonly Damage[] = [
  { name: 'its .git moved away', to: (root) => renameSync(join(root, '.git'), join(root, 'git.bak')), said: NOT_A_REPOSITORY },
  { name: 'a HEAD that is no ref', to: (root) => writeFileSync(join(root, '.git', 'HEAD'), 'junk\n'), said: NOT_A_REPOSITORY },
  { name: 'no HEAD', to: (root) => rmSync(join(root, '.git', 'HEAD')), said: NOT_A_REPOSITORY },
  { name: 'no objects', to: (root) => renameSync(join(root, '.git', 'objects'), join(root, 'objects')), said: NOT_A_REPOSITORY },
  { name: 'no refs', to: (root) => renameSync(join(root, '.git', 'refs'), join(root, 'refs')), said: NOT_A_REPOSITORY },
  { name: 'a configuration git cannot read', to: (root) => writeFileSync(join(root, '.git', 'config'), '[core\n'), said: NOT_A_REPOSITORY },
  { name: 'a format git does not know', to: (root) => writeFileSync(join(root, '.git', 'config'), '[core]\n\trepositoryformatversion = 99\n'), said: NOT_A_REPOSITORY },
  { name: 'core.bare set', to: (root) => void git(root, 'config', 'core.bare', 'true'), said: NOT_A_REPOSITORY },
  {
    name: 'an empty directory for its .git',
    to: (root) => {
      renameSync(join(root, '.git'), join(root, 'git.bak'));
      mkdirSync(join(root, '.git'));
    },
    said: NOT_A_REPOSITORY,
  },
  {
    name: 'a .git file that names nothing',
    to: (root) => {
      renameSync(join(root, '.git'), join(root, 'git.bak'));
      writeFileSync(join(root, '.git'), '');
    },
    said: NOT_A_REPOSITORY,
  },
  {
    name: 'a .git that is a link to nothing',
    to: (root) => {
      renameSync(join(root, '.git'), join(root, 'git.bak'));
      symlinkSync(join(root, 'gone'), join(root, '.git'), 'junction');
    },
    said: NOT_A_REPOSITORY,
  },
  { name: "another user's name on it", to: () => ({ GIT_TEST_ASSUME_DIFFERENT_OWNER: '1' }), said: /detected dubious ownership .+; for a repository its owner trusts, git gives the command: git config --global --add safe\.directory / },
  { name: 'a GIT_DIR that names no repository', to: (root) => ({ GIT_DIR: join(root, 'src') }), said: NOT_A_REPOSITORY },
  {
    name: 'a .git file that names nothing, and a GIT_DIR that names the repository that stood there',
    to: (root) => {
      renameSync(join(root, '.git'), join(root, 'git.bak'));
      writeFileSync(join(root, '.git'), '');
      return { GIT_DIR: join(root, 'git.bak'), GIT_WORK_TREE: root };
    },
    said: OTHER_REPOSITORY,
  },
  {
    name: 'its .git moved away, and a GIT_DIR and a GIT_WORK_TREE that give it the repository around it',
    to: (root) => {
      const around = join(root, '..');
      git(around, 'init', '-q');
      renameSync(join(root, '.git'), join(root, 'git.bak'));
      return { GIT_DIR: join(around, '.git'), GIT_WORK_TREE: root };
    },
    said: OTHER_REPOSITORY,
  },
  { name: 'a GIT_WORK_TREE that names another directory for its own repository', to: (root) => ({ GIT_DIR: join(root, '.git'), GIT_WORK_TREE: temp() }), said: ANOTHER_TREE },
  { name: 'a core.worktree that names another directory', to: (root) => void git(root, 'config', 'core.worktree', temp()), said: ANOTHER_TREE },
  { name: "a GIT_DIR that names another repository", to: () => ({ GIT_DIR: join(project(), '.git') }), said: OTHER_REPOSITORY },
  {
    name: 'its .git moved away inside another repository',
    to: (root) => {
      git(join(root, '..'), 'init', '-q');
      renameSync(join(root, '.git'), join(root, 'git.bak'));
    },
    said: /git names .+ as the work tree of .+, and the files on disk say that one begins at .+project/,
    mend: /a person has to look: delete .+project.\.spec-harness\.json, which is read at the top of a work tree alone, or bring back the \.git that stood beside it/,
  },
  {
    name: 'an empty directory for its .git inside another repository that tracks its configuration',
    to: (root) => {
      renameSync(join(root, '.git'), join(root, 'git.bak'));
      mkdirSync(join(root, '.git'));
      git(join(root, '..'), 'init', '-q');
      git(join(root, '..'), 'add', 'project/.spec-harness.json');
    },
    said: /git names .+ as the work tree of .+, and the files on disk say that one begins at .+project/,
  },
];

describe('a project whose work tree git does not name', () => {
  it('has the write decided by its brief for every agent while git names it', async () => {
    const root = project();
    for (const agent of Object.keys(ASKED) as Asker[]) expect(await refused(agent, SCHEMA, root), agent).toContain('brief 001 does not empower this round to change src/db/schema.ts');
  });

  for (const { name, to, said, mend = /a person has to mend the repository, and git status there names the trouble/ } of DAMAGES) {
    it(`holds every write with ${name}, and says what git said`, async () => {
      const root = project();
      const env = to(root) ?? {};
      for (const agent of ['claude', 'codex'] as const) {
        for (const path of [SCHEMA, 'src/app/a.ts']) {
          const why = await refused(agent, path, root, env);
          expect(why, `${agent}, ${path}`).toMatch(said);
          expect(why).toMatch(/spec-harness: cannot check this write: .+, and spec-harness is set up at .+, so no brief can be read; a person has to/);
          expect(why).toMatch(mend);
        }
      }
    });
  }

  it('is held for every other agent in its own form, and none is told how to take the hook out', async () => {
    const root = project();
    renameSync(join(root, '.git'), join(root, 'git.bak'));
    for (const agent of Object.keys(ASKED) as Asker[]) {
      const why = await refused(agent, SCHEMA, root);
      expect(why, agent).toMatch(NOT_A_REPOSITORY);
      expect(why, agent).not.toContain('settings');
      if (agent !== 'claude') expect(why, agent).toMatch(/Next: stop, and tell the person what git says\.$/);
    }
  });

  it('holds a write asked from below the top, and one a tool of its own makes', async () => {
    const root = project();
    write(root, '.spec-harness.json', JSON.stringify({ base: 'main', writingTools: { mcp__fs__put: ['path'] } }));
    renameSync(join(root, '.git'), join(root, 'git.bak'));
    expect((await asked('claude', 'schema.ts', join(root, 'src', 'db'))).stderr).toMatch(NOT_A_REPOSITORY);
    const tool = await asked('claude', SCHEMA, root, {}, { tool_name: 'mcp__fs__put', tool_input: { path: SCHEMA } });
    expect(tool).toMatchObject({ code: 2, stdout: '', stderr: expect.stringMatching(NOT_A_REPOSITORY) });
    // A tool the configuration does not name is no write the hook knows of, and it says so.
    const other = await asked('claude', SCHEMA, root, {}, { tool_name: 'mcp__fs__get', tool_input: { path: SCHEMA } });
    expect(other).toMatchObject({ code: 0, stdout: expect.stringContaining('its tool mcp__fs__get, which the guard does not know') });
  });

  it('says nothing after a write, which nothing holds any more', async () => {
    const root = project();
    renameSync(join(root, '.git'), join(root, 'git.bak'));
    expect(await asked('claude', SCHEMA, root, {}, { hook_event_name: 'PostToolUse', tool_response: {} })).toEqual(SILENT);
  });

  it('is said as the session starts, where a person reads that the hook can be taken out, and at the end of a turn', async () => {
    const root = project();
    renameSync(join(root, '.git'), join(root, 'git.bak'));
    const started = await asked('claude', SCHEMA, root, {}, { hook_event_name: 'SessionStart', source: 'startup' });
    expect(started.code).toBe(0);
    expect(started.stdout).toMatch(/git names no work tree for .+, so every write of this session is held until it is mended, or until a person takes the hook out of the settings; spec-harness doctor says more/);
    const ended = await asked('claude', SCHEMA, root, {}, { hook_event_name: 'Stop' });
    expect(ended.stdout).toMatch(/git names no work tree for .+, so what the work tree holds is not reported/);
  });
});

describe('a git that fails at one question, in words of its own or in none', () => {
  // What git says is translated, and a wrapper's words are its own: only the answer that was asked for opens the tree.
  it('holds the write whichever question it is, where a status of 1 with no word is a detached head', async () => {
    const root = project();
    const unnamed = /git names no work tree for/;
    const unsaid = /cannot check this write: git could not say which branch .+ is on: /;
    for (const [exits, said] of [
      [{ code: 3, stderr: '', on: 'rev-parse' }, unnamed],
      [{ code: 3, stderr: 'nope\n', on: 'rev-parse' }, unnamed],
      [{ code: 3, stderr: '', on: 'symbolic-ref' }, unsaid],
      [{ code: 1, stderr: 'nope\n', on: 'symbolic-ref' }, unsaid],
    ] as const) {
      stub.exits = exits;
      for (const agent of ['claude', 'codex'] as const) {
        const why = await refused(agent, SCHEMA, root);
        expect(why, `${agent}, ${JSON.stringify(exits)}`).toMatch(said);
        expect(why).toContain(exits.stderr === '' ? 'git failed and said nothing' : 'nope');
      }
    }
    stub.exits = null;
    git(root, 'checkout', '-q', '--detach');
    expect(await asked('claude', SCHEMA, root)).toEqual(SILENT);
  });

  // The first answer of git is one line for each name, and Windows has no name of two lines.
  it.skipIf(process.platform === 'win32')('holds the write where the name of the directory has two lines, and git does not say which repository it is of', async () => {
    const root = project(join(temp(), 'two\nlines'));
    expect(await refused('codex', SCHEMA, root)).toContain('brief 001 does not empower this round');
    stub.exits = { code: 3, stderr: 'nope\n', on: 'rev-parse --path-format=absolute --git-common-dir' };
    expect(await refused('codex', SCHEMA, root)).toMatch(OTHER_REPOSITORY);
  });

  it('is said under a name of its own to a caller that catches it', () => {
    expect(new UnnamedTree('nope')).toMatchObject({ name: 'UnnamedTree', message: 'nope' });
  });
});

describe('where nothing says the harness is set up', () => {
  /** A directory with the install of one package, and nothing else of the harness's. */
  const installed = (name: string): string => {
    const root = temp();
    write(root, `node_modules/@spec-family/${name}/package.json`, '{}\n');
    return root;
  };

  it('says nothing, with git naming no work tree, and with a repository git cannot read', async () => {
    const plain = temp();
    const damaged = temp();
    git(damaged, 'init', '-q');
    rmSync(join(damaged, '.git', 'HEAD'));
    for (const cwd of [plain, damaged, installed('spec-guard'), installed('spec-graph')]) {
      for (const agent of ['claude', 'codex'] as const) expect(await asked(agent, 'a.ts', cwd), `${agent}, ${cwd}`).toEqual(SILENT);
    }
  });

  it('is told by an install of spec-harness or spec-brief, there or above, below the home directory alone', async () => {
    for (const name of ['spec-harness', 'spec-brief']) {
      const root = installed(name);
      mkdirSync(join(root, 'scratch'));
      expect(await refused('claude', 'a.ts', root), name).toContain('spec-harness is set up at');
      expect(await refused('claude', 'a.ts', join(root, 'scratch')), name).toContain('spec-harness is set up at');
      // What a home directory holds says nothing of a directory below it.
      expect(await asked('claude', 'a.ts', join(root, 'scratch'), { HOME: root, USERPROFILE: root }), name).toEqual(SILENT);
      // Asked from the home directory itself, it is the project.
      expect(await refused('claude', 'a.ts', root, { HOME: root, USERPROFILE: root }), name).toContain('spec-harness is set up at');
    }
  });
});

describe("a package's own .spec-harness.json, below the top, where nothing reads it", () => {
  const packaged = (root: string): string => {
    write(root, 'packages/a/.spec-harness.json', '{}\n');
    return join(root, 'packages', 'a');
  };

  it("holds a write below it until git tracks it, and then has the top's brief decide", async () => {
    const root = project();
    const at = packaged(root);
    const held = /git names .+project as the work tree of .+packages.a, and the files on disk say that one begins at .+packages.a, .+; a person has to look: delete .+packages.a.\.spec-harness\.json, which/;
    expect(await refused('gemini', join(root, SCHEMA), at)).toMatch(held);
    git(root, 'add', 'packages/a/.spec-harness.json');
    for (const cwd of [at, join(at, 'src')]) {
      mkdirSync(cwd, { recursive: true });
      expect(await refused('gemini', join(root, SCHEMA), cwd), cwd).toContain('brief 001 does not empower this round to change src/db/schema.ts');
      expect(await asked('gemini', join(root, 'src/app/a.ts'), cwd), cwd).toEqual(SILENT);
    }
  });

  it('takes one mark away and not the next: a project whose .git is gone holds the write, whatever the repository around it tracks below', async () => {
    const root = project();
    const at = packaged(root);
    renameSync(join(root, '.git'), join(root, 'git.bak'));
    git(join(root, '..'), 'init', '-q');
    git(join(root, '..'), 'add', 'project/packages/a/.spec-harness.json');
    expect(await refused('gemini', join(root, SCHEMA), at)).toMatch(/the files on disk say that one begins at .+project, .+; a person has to look: delete .+project.\.spec-harness\.json, which/);
  });
});

describe('a set-up git and the disk agree on', () => {
  /** On main, where no brief is named, a write anywhere has nothing said of it. */
  const quiet = async (root: string, env: Env = {}): Promise<void> => {
    git(root, 'checkout', '-q', 'main');
    for (const agent of ['claude', 'codex'] as const) expect(await asked(agent, SCHEMA, root, env), agent).toEqual(SILENT);
  };

  it('is open to a write through a link, below the top, in a linked worktree, and with its git directory kept apart', async () => {
    const root = project();
    const link = join(temp(), 'link');
    symlinkSync(root, link, 'junction');
    await quiet(link);
    await quiet(join(root, 'src'));
    const beside = join(temp(), 'beside');
    git(root, 'worktree', 'add', '-q', '-b', 'other', beside);
    expect(await asked('claude', SCHEMA, beside)).toEqual(SILENT);
    const apart = project();
    git(apart, 'init', '-q', '--separate-git-dir', join(temp(), 'kept'));
    await quiet(apart);
  });

  it('is open where core.worktree names the directory it stands in, and where GIT_DIR names the .git there', async () => {
    const root = project();
    git(root, 'config', 'core.worktree', root);
    await quiet(root);
    await quiet(project(), {});
    const named = project();
    await quiet(named, { GIT_DIR: join(named, '.git'), GIT_WORK_TREE: named });
  });

  it('is open to a write in a submodule and in a repository of its own inside the project', async () => {
    const root = project();
    git(root, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', project(), 'vendor/sub');
    git(root, 'init', '-q', 'vendor/own');
    git(root, 'checkout', '-q', 'main');
    git(join(root, 'vendor', 'sub'), 'checkout', '-q', 'main');
    for (const cwd of ['.', 'vendor/sub', 'vendor/own']) expect(await asked('claude', 'src/db/schema.ts', join(root, cwd)), cwd).toEqual(SILENT);
    for (const path of ['vendor/sub/a.ts', 'vendor/own/a.ts']) expect(await asked('claude', path, root), path).toEqual(SILENT);
  });

  it('is open from a directory with no mark, where GIT_DIR and GIT_WORK_TREE send git to the project', async () => {
    const root = project();
    const elsewhere = temp();
    const env = { GIT_DIR: join(root, '.git'), GIT_WORK_TREE: root };
    expect(await refused('claude', join(root, SCHEMA), elsewhere, env)).toContain('brief 001 does not empower this round');
    // An install says that the harness is set up there, and nothing of where a work tree begins.
    write(elsewhere, 'node_modules/@spec-family/spec-harness/package.json', '{}\n');
    expect(await refused('claude', join(root, SCHEMA), elsewhere, env)).toContain('brief 001 does not empower this round');
  });
});

/** The `.git` of a linked worktree with nothing in it. git hides the file on Windows, where a hidden one is made anew and not written over. */
function emptied(worktree: string): void {
  rmSync(join(worktree, '.git'));
  writeFileSync(join(worktree, '.git'), '');
}

describe('a linked worktree the repository records and git does not name', () => {
  const linked = (): { root: string; beside: string } => {
    const root = project();
    git(root, 'checkout', '-q', 'main');
    const beside = join(root, 'trees', 'one');
    git(root, 'worktree', 'add', '-q', beside, 'brief/001-rotate');
    return { root, beside };
  };

  it("has its brief decide a write from the project, and a write there held once its .git is gone, damaged or gone with it", async () => {
    const { root, beside } = linked();
    const path = 'trees/one/src/db/schema.ts';
    expect(await refused('claude', path, root)).toContain('brief 001 does not empower this round');
    const harms: readonly [string, () => void, RegExp][] = [
      ['an emptied .git', () => emptied(beside), /\(fatal: .+\)/],
      ['no .git', () => rmSync(join(beside, '.git')), /\(git names .+project there\)/],
      ['no directory', () => rmSync(beside, { recursive: true }), /\(no directory is there\)/],
    ];
    for (const [name, harm, said] of harms) {
      harm();
      const why = await refused('claude', path, root);
      expect(why, name).toMatch(/cannot check this write: .+trees.one is a work tree of this repository, and git does not name it as one \(.+\), so its brief cannot be read; mend it, as git worktree repair does, or take it out of the repository's list with git worktree prune/);
      expect(why).toMatch(said);
      // After the write nothing is left to hold.
      expect(await asked('claude', path, root, {}, { hook_event_name: 'PostToolUse', tool_response: {} }), name).toEqual(SILENT);
      // A write elsewhere in the project is the project's.
      expect(await asked('claude', SCHEMA, root), name).toEqual(SILENT);
    }
    git(root, 'worktree', 'prune');
    expect(await asked('claude', path, root)).toEqual(SILENT);
  });

  it('is held by the place its .git names where the record is gone, and by a record that cannot be read where a file stands there', async () => {
    const { root, beside } = linked();
    renameSync(join(root, '.git', 'worktrees'), join(root, 'worktrees'));
    expect(await refused('claude', 'trees/one/a.ts', root)).toContain('git does not name it as one');
    expect(await refused('claude', 'a.ts', beside)).toMatch(NOT_A_REPOSITORY);
    renameSync(join(root, 'worktrees'), join(root, '.git', 'worktrees'));
    rmSync(join(root, '.git', 'worktrees', 'one', 'gitdir'));
    emptied(beside);
    expect(await refused('claude', 'trees/one/a.ts', root)).toContain('git does not name it as one');
    // A clone inside the project is no work tree of it, whatever the records hold.
    git(root, 'init', '-q', 'vendor/clone');
    expect(await asked('claude', 'vendor/clone/a.ts', root)).toEqual(SILENT);
  });

  it('is said by guard as well, which exits 2, and as the session starts there', async () => {
    const { root, beside } = linked();
    emptied(beside);
    const guard = await cli(['guard', 'trees/one/src/db/schema.ts'], root);
    expect(guard).toMatchObject({ code: 2, stdout: '', stderr: expect.stringContaining('git does not name it as one') });
    const stdin = JSON.stringify({ session_id: 's', cwd: beside, hook_event_name: 'SessionStart', source: 'startup' });
    expect((await cli(['hook', 'claude'], root, { stdin, env: { CLAUDE_PROJECT_DIR: root } })).stdout).toContain('git does not name it as one');
  });
});

describe('every other command where git names no work tree', () => {
  it('says why, with the command git gives for a repository another user owns', async () => {
    const root = project();
    const env = { GIT_TEST_ASSUME_DIFFERENT_OWNER: '1' };
    const doctor = await withEnvironment(env, () => cli(['doctor'], root, { env }));
    expect(doctor).toMatchObject({ code: 2, stdout: '' });
    expect(doctor.stderr).toMatch(/is not inside a git work tree \(fatal: detected dubious ownership .+ git config --global --add safe\.directory .+\); spec-harness measures rounds by their commits/);
  });

  it("ends doctor on a fault of git at the root the hook's line names, which is no root that git names no work tree for", async () => {
    const [root, other] = [project(), project()];
    write(root, '.claude/settings.json', JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: 'node', args: [join(ROOT, 'bin', 'spec-harness.js'), 'hook', 'claude', '--root', other], timeout: 60 }] }] } }));
    writeFileSync(join(other, '.git', 'HEAD'), 'junk\n');
    const held = await cli(['doctor'], root);
    expect(held.stdout).toMatch(/git names no work tree for .+, and spec-harness is set up at .+, so the hook holds every write until that is mended: mend that repository, or leave --root out/);
    // A repository git finds, on a branch whose name git reads as none.
    writeFileSync(join(other, '.git', 'HEAD'), 'ref: refs/heads/a..b\n');
    expect(await cli(['doctor'], root)).toEqual({ code: 2, stdout: '', stderr: expect.stringMatching(/^spec-harness: git could not say which branch .+ is on: /) });
  });

  // git cannot tell whose a share's files are, and refuses a repository there until it is named as safe.
  it.skipIf(process.platform !== 'win32')("takes a project named by its drive's share for the one its files are in, once git reads it there", async () => {
    const root = project();
    git(root, 'checkout', '-q', 'main');
    const share = `\\\\localhost\\${root.replace(':', '$')}`;
    const env = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'safe.directory', GIT_CONFIG_VALUE_0: '*' };
    const hook = (path: string): Promise<Captured> => withEnvironment(env, () => cli(['hook', 'claude', '--root', share], root, { stdin: JSON.stringify(ASKED.claude.question(join(root, path), root)), env }));
    expect(await hook(SCHEMA)).toEqual(SILENT);
  });
});
