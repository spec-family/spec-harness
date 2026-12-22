import { mkdirSync } from 'node:fs';
import { join, relative } from 'node:path';

import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

// Each check and each write init makes, in the order it makes them (§8.5 of
// the design). A merge checks a kind through `kept` and `existing`, which
// call kindChange in their own module, out of a spy's reach, so they are
// recorded where configure.ts and setup.ts call them; the guard's check is
// `Checked.of`; the writes are recorded at the one writer every check leads
// to, and spec-brief's init, which writes its file itself, where it is run.
const timeline = vi.hoisted((): string[] => []);
// The file whose merge fails other than by a refusal, for the one test that has one.
const failing = vi.hoisted(() => ({ file: '' }));

vi.mock('../../src/shape.js', async (original) => {
  const actual = await original<typeof import('../../src/shape.js')>();
  const kept: typeof actual.kept = (file, current, next) => {
    timeline.push(`merge ${file.names[0]!}`);
    if (file.names[0] === failing.file) throw new Error(`${failing.file} failed as it merged`);
    return actual.kept(file, current, next);
  };
  const existing: typeof actual.existing = (file, container, key, shape, absent) => {
    timeline.push(`merge ${file.names[0]!}`);
    return actual.existing(file, container, key, shape, absent);
  };
  return { ...actual, kept, existing };
});

vi.mock('../../src/siblings.js', async (original) => {
  const actual = await original<typeof import('../../src/siblings.js')>();
  const runSibling: typeof actual.runSibling = (tool, command, args, ...rest) => {
    timeline.push(`run ${tool} ${args.join(' ')}`);
    return actual.runSibling(tool, command, args, ...rest);
  };
  return { ...actual, runSibling };
});

vi.mock('../../src/fs.js', async (original) => {
  const actual = await original<typeof import('../../src/fs.js')>();
  return {
    ...actual,
    writeAtomic: async (file: string, content: string) => {
      timeline.push(`write ${file}`);
      await actual.writeAtomic(file, content);
    },
  };
});

// Where git keeps the pre-commit hook, asked once for each work tree: the
// sweep below runs init's plan some hundred and seventy times, and the
// answer is no JSON of the files it changes, so asking git again for each
// plan spent most of the time and checked nothing more.
vi.mock('../../src/git.js', async (original) => {
  const actual = await original<typeof import('../../src/git.js')>();
  const asked = new Map<string, ReturnType<typeof actual.hookPath>>();
  return {
    ...actual,
    hookPath: (name: string, cwd: string) => {
      const key = `${name}\n${cwd}`;
      const answer = asked.get(key) ?? actual.hookPath(name, cwd);
      asked.set(key, answer);
      return answer;
    },
  };
});

import { AGENT_HOOKS, agentGuarded, COPILOT_HOOKS_FILE, GUARD_HOOK } from '../../src/configure.js';
import { readJsonObject } from '../../src/fs.js';
import { claudeCodeWiring, specBriefPlugin } from '../../src/round.js';
import { plan } from '../../src/setup.js';
import { Checked } from '../../src/shape.js';
import { openWorkspace, parseOptions } from '../../src/workspace.js';
import { cleanup, cli, repository, siblings, type Repository } from './helpers.js';

afterAll(cleanup);
afterEach(() => {
  vi.restoreAllMocks();
  timeline.length = 0;
  failing.file = '';
});

type Path = readonly (string | number)[];

/** The directories by which init writes Codex's, Copilot's, Cursor's, Gemini CLI's and Devin's files. */
const DIRECTORIES = ['.codex', '.github/hooks', ...AGENT_HOOKS.map((agent) => agent.directory)];

/** Every JSON file init writes where each of those directories is there and spec-graph is named. */
const FILES = ['.claude/settings.json', '.mcp.json', '.codex/hooks.json', COPILOT_HOOKS_FILE, ...AGENT_HOOKS.map((agent) => agent.file), '.spec-brief.json', '.spec-graph.json'];

/** A repository with each of those directories, spec-graph named, and the files given. */
function project(files: Readonly<Record<string, string>> = {}): Repository {
  const repo = repository(files, { tools: { ...siblings(), 'spec-graph': ['node', 'graph.js'] } });
  for (const directory of DIRECTORIES) mkdirSync(join(repo.root, directory), { recursive: true });
  return repo;
}

/** Every path below the root of `value` that holds an object or a list. */
function containers(value: unknown, path: Path = []): Path[] {
  if (value === null || typeof value !== 'object') return [];
  const below = Object.entries(value).flatMap(([key, child]) => containers(child, [...path, Array.isArray(value) ? Number(key) : key]));
  return path.length === 0 ? below : [path, ...below];
}

/** `value` with `replacement` at `path`, the rest as it was. */
function replaced(value: unknown, path: Path, replacement: unknown): unknown {
  const [head, ...rest] = path;
  if (head === undefined) return replacement;
  if (Array.isArray(value)) {
    const list: unknown[] = [...value];
    list[Number(head)] = replaced(list[Number(head)], rest, replacement);
    return list;
  }
  const record: Record<string, unknown> = { ...(value as Record<string, unknown>) };
  record[head] = replaced(record[head], rest, replacement);
  return record;
}

describe('doctor and init on a value of another kind at any path a file init writes holds an object or a list (§8.4)', () => {
  const KINDS: readonly unknown[] = ['x', null, [], { x: 1 }];

  /** How many paths hold an object or a list in each file as init writes it: forty-two across the nine. */
  const PATHS: Readonly<Record<string, number>> = {
    '.claude/settings.json': 16,
    '.mcp.json': 3,
    '.codex/hooks.json': 5,
    [COPILOT_HOOKS_FILE]: 3,
    '.cursor/hooks.json': 3,
    '.gemini/settings.json': 5,
    '.devin/hooks.v1.json': 4,
    '.spec-brief.json': 2,
    '.spec-graph.json': 1,
  };

  /** Every file init wrote in a project, by its name, as it wrote it. */
  async function written(): Promise<{ readonly repo: Repository; readonly files: ReadonlyMap<string, string> }> {
    const repo = project({ '.spec-brief.json': JSON.stringify({ briefs: 'briefs', archive: 'briefs/archive' }) });
    expect((await cli(['init', '--write'], repo.root)).code).toBe(0);
    return { repo, files: new Map(FILES.map((name) => [name, repo.read(name)])) };
  }

  // A test for each file, and one for each kind on the command line, so that each stays a second or two.
  it.each(FILES)("throw from neither init's plan nor what doctor reads, at every such path of %s", async (file) => {
    const { repo, files } = await written();
    const io = { stdout: { write: () => true }, stderr: { write: () => true }, cwd: repo.root, env: {} };
    const workspace = await openWorkspace({ root: repo.root }, io);
    const options = parseOptions(['init']);
    const text = files.get(file)!;
    const paths = containers(JSON.parse(text));
    const thrown: string[] = [];
    for (const path of paths) {
      for (const value of KINDS) {
        repo.write(file, JSON.stringify(replaced(JSON.parse(text), path, value)));
        try {
          await plan(workspace, options, io);
          await claudeCodeWiring(repo.root, io, undefined, true, [repo.root], []);
          await specBriefPlugin(repo.root);
          for (const agent of AGENT_HOOKS) agentGuarded(await readJsonObject(join(repo.root, ...agent.file.split('/'))), agent);
        } catch (error) {
          thrown.push(`${JSON.stringify(value)} at ${JSON.stringify(path)}: ${String(error)}`);
        }
      }
    }
    expect(thrown).toEqual([]);
    expect(paths.length).toBe(PATHS[file]);
  });

  // Each kind in a list of its own: `each` spreads the empty list into no argument at all, and a bare
  // case names null and the empty list alike, as undefined.
  it.for(KINDS.map((value) => [value]))('stop at exit 2 for none on the command line with %j at each outermost such path, and meet no unexpected error', async ([value]) => {
    const { repo, files } = await written();
    // Every file at once: doctor and init read each file apart from the rest.
    for (const [file, text] of files) repo.write(file, JSON.stringify(replaced(JSON.parse(text), containers(JSON.parse(text))[0]!, value)));
    for (const argv of [['doctor', '--format', 'json'], ['init']]) {
      const result = await cli(argv, repo.root);
      expect(result.code, argv.join(' ')).not.toBe(2);
      expect(`${result.stdout}${result.stderr}`, argv.join(' ')).not.toContain('unexpected error');
    }
  });
});

describe('init --write checks every file before it writes the first (§8.5)', () => {
  /** What init checked, wrote and ran, in order, each file by its name, and its exit code. */
  async function traced(repo: Repository): Promise<{ readonly code: number; readonly order: readonly string[] }> {
    const of = Checked.of;
    vi.spyOn(Checked, 'of').mockImplementation((snapshot, next) => {
      timeline.push(`check ${snapshot.path}`);
      return of(snapshot, next);
    });
    timeline.length = 0;
    const { code } = await cli(['init', '--write', '--git-hook'], repo.root);
    // A check and a write name a file by its path, a merge by the file's name and a run by the sibling.
    const order = timeline.map((event) => event.replace(/^(check|write) (.*)$/, (_, what: string, file: string) => `${what} ${relative(repo.root, file).replaceAll('\\', '/')}`));
    return { code, order };
  }

  /** Whether an event changes a file: a write of init's, or a sibling run, which writes its own. */
  const changes = (event: string): boolean => event.startsWith('write ') || event.startsWith('run ');

  /** The events of `order` before the first that changes a file, and from it on. */
  function split(order: readonly string[]): { readonly before: readonly string[]; readonly after: readonly string[] } {
    const first = order.findIndex(changes);
    expect(first).toBeGreaterThan(0);
    return { before: order.slice(0, first), after: order.slice(first) };
  }

  it("checks each file in the plan, and only spec-brief init's file after a change, the one file made in apply", async () => {
    const repo = project();
    const { code, order } = await traced(repo);
    expect(code).toBe(0);
    const { before, after } = split(order);
    const planned = FILES.filter((file) => file !== '.spec-brief.json');
    expect(before.filter((event) => event.startsWith('check ')).sort()).toEqual(planned.map((file) => `check ${file}`).sort());
    // Every merge of a file the plan reads comes before its check: the settings take three, the guard, the
    // check as a session starts and Copilot's shells on init's entries; spec-graph's file two; Copilot's
    // own file, written only where there is none, none.
    const MERGES: Readonly<Record<string, number>> = { '.claude/settings.json': 3, '.spec-graph.json': 2, [COPILOT_HOOKS_FILE]: 0 };
    for (const file of planned) {
      const merges = before.flatMap((event, index) => (event === `merge ${file}` ? [index] : []));
      expect(merges.length, file).toBe(MERGES[file] ?? 1);
      expect(merges.every((index) => index < before.indexOf(`check ${file}`)), file).toBe(true);
    }
    // spec-brief's init writes its file itself, and only then is it read, merged and checked, before init writes it.
    expect(after.slice(0, 5)).toEqual(['run spec-brief init', 'merge .spec-brief.json', 'merge .spec-brief.json', 'check .spec-brief.json', 'write .spec-brief.json']);
    expect(after.slice(5).filter((event) => !changes(event))).toEqual([]);
    expect(after.slice(5).sort()).toEqual([...planned.map((file) => `write ${file}`), 'write .git/hooks/pre-commit'].sort());
  });

  it('keeps the bytes of a refused settings file, and writes .mcp.json and the rest, exit 0', async () => {
    const text = `${JSON.stringify({ hooks: { PreToolUse: 'x' } })}\n`;
    const repo = project({ '.claude/settings.json': text });
    const { code, order } = await traced(repo);
    expect(code).toBe(0);
    const { before, after } = split(order);
    // The merge refuses it, so the plan holds no check of it, and no write.
    expect(before).toContain('merge .claude/settings.json');
    expect(order).not.toContain('check .claude/settings.json');
    expect(after).not.toContain('write .claude/settings.json');
    expect(after).toEqual(expect.arrayContaining(['write .mcp.json', 'write .codex/hooks.json', 'write .spec-graph.json', 'write .git/hooks/pre-commit']));
    expect(repo.read('.claude/settings.json')).toBe(text);
  });

  it('writes the guard where .mcp.json is refused', async () => {
    const text = `${JSON.stringify({ mcpServers: [] })}\n`;
    const repo = project({ '.mcp.json': text });
    const { code, order } = await traced(repo);
    expect(code).toBe(0);
    const { before, after } = split(order);
    expect(before).toContain('merge .mcp.json');
    expect(order).not.toContain('check .mcp.json');
    expect(after).not.toContain('write .mcp.json');
    expect(after).toContain('write .claude/settings.json');
    expect(repo.read('.mcp.json')).toBe(text);
    const settings = JSON.parse(repo.read('.claude/settings.json')) as { hooks: Record<string, { hooks: unknown[] }[]> };
    expect(settings.hooks['PreToolUse']![0]!.hooks[0]).toEqual(GUARD_HOOK);
  });
});

describe("init's plan where a merge fails other than by a refusal", () => {
  it('lets the error go on, where a refusal is advice', async () => {
    const repo = project();
    const io = { stdout: { write: () => true }, stderr: { write: () => true }, cwd: repo.root, env: {} };
    const workspace = await openWorkspace({ root: repo.root }, io);
    failing.file = '.mcp.json';
    await expect(plan(workspace, parseOptions(['init']), io)).rejects.toThrow(/^\.mcp\.json failed as it merged$/);
  });
});
