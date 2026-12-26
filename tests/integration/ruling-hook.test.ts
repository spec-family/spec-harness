/**
 * What the hook does to read a brief's rulings (ADR-0006, amended
 * 2026-12-23), counted as work and not as time: the processes of git it
 * starts, and the characters that are read.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const read = {
  /** The length of each text whose tables were read, in order. */
  lengths: [] as number[],
  /** Called before each reading, with how many there were before it. */
  before: (_: number): void => {},
};

vi.mock('../../src/reader.js', async (original) => {
  const actual = await original<typeof import('../../src/reader.js')>();
  return {
    ...actual,
    createReader: () => {
      const reader = actual.createReader();
      return {
        ...reader,
        sectionTables: (text: string, section: string) => {
          read.before(read.lengths.length);
          read.lengths.push(text.length);
          return reader.sectionTables(text, section);
        },
      };
    },
  };
});

import { LONGEST } from '../../src/rulings.js';
import { brief, BRIEF_FILE, cleanup, cli, commitSigned, hasSshKeygen, repository, signingKey, temp, withEnvironment, type Repository } from './helpers.js';

beforeEach(() => {
  read.lengths = [];
  read.before = () => {};
});
afterEach(() => vi.restoreAllMocks());
afterAll(cleanup);

const HEADER = '| Ruling | Paths | Decision | Note |\n| --- | --- | --- | --- |\n';
const table = (rows: string): string => `${brief({ affected: ['src/auth/**'], protected: ['src/db/**'] })}\n## Rulings\n\n${HEADER}${rows}`;
const row = (id: string, decision = 'allow', note = 'n'): string => `| R-001-${id} | \`src/auth/a.ts\` | ${decision} | ${note} |\n`;
/** This many rows, each with an id of its own. */
const rows = (count: number, decision = 'allow'): string => Array.from({ length: count }, (_, n) => row(`${n + 1}`, decision)).join('');

/** A round on brief 001, whose base lists the person's key. */
function round(): { readonly repo: Repository; readonly key: string } {
  const { key, signers } = signingKey(temp(), 'person@example.com');
  const repo = repository({ [BRIEF_FILE]: brief({ affected: ['src/auth/**'], protected: ['src/db/**'] }), 'src/db/schema.ts': 'table;\n', '.github/allowed_signers': signers });
  repo.git('checkout', '-q', '-b', 'brief/001-rotate');
  return { repo, key };
}

const FILE = 'src/db/schema.ts';
const QUESTIONS = {
  claude: (root: string) => ({ session_id: 's', cwd: root, hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: join(root, FILE), old_string: 'a', new_string: 'b' } }),
  codex: (root: string) => ({ hook_event_name: 'PreToolUse', cwd: root, tool_name: 'apply_patch', tool_input: { command: `*** Begin Patch\n*** Update File: ${FILE}\n@@\n-table;\n+x\n*** End Patch\n` } }),
  copilot: (root: string) => ({ timestamp: 0, cwd: root, toolName: 'edit', toolArgs: JSON.stringify({ path: join(root, FILE), old_str: 'a', new_str: 'b' }) }),
};

/** The answer to an agent that is about to write to a protected file. */
const asked = (repo: Repository, host: keyof typeof QUESTIONS = 'claude') =>
  cli(['hook', host], repo.root, { stdin: JSON.stringify(QUESTIONS[host](repo.root)), env: { CLAUDE_PROJECT_DIR: repo.root } });

/** What the hook decides of the write, and what git was started to do for it. */
async function decided(repo: Repository): Promise<{ readonly decision: string; readonly started: readonly string[] }> {
  const trace = join(temp(), 'trace.txt');
  const { code, stdout, stderr } = await withEnvironment({ GIT_TRACE: trace }, () => asked(repo));
  expect({ code, stderr }).toEqual({ code: 0, stderr: '' });
  const started = readFileSync(trace, 'utf8').split('\n').flatMap((line) => /trace: built-in: git (\S+)/.exec(line)?.[1] ?? []);
  return { decision: (JSON.parse(stdout) as { hookSpecificOutput: { permissionDecision: string } }).hookSpecificOutput.permissionDecision, started };
}

const times = (started: readonly string[], command: string): number => started.filter((one) => one === command).length;

describe.skipIf(!hasSshKeygen())('a brief whose rulings the hook reads (needs ssh-keygen on PATH)', () => {
  /** The work tree's brief is read to see whether a row allows anything, and again to look each up; HEAD's is read once. */
  const READINGS = 3;

  it.each<[string, string, number?]>([
    ['a note of combining marks', row('1', 'allow', `a${String.fromCharCode(0x301, 0x323).repeat(400_000)}`)],
    ['a heading of colons', `${row('1')}\n## ${':'.repeat(800_000)}x\n`],
    ['as many rows as it can hold, each allowing something', rows(20_000)],
    ['as many rows as it can hold, none allowing anything', rows(20_000, 'deny')],
    ['one id in every row', row('1').repeat(20_000)],
    ['as many rows as it can hold, each with an id of another brief', rows(20_000).replaceAll('R-001-', 'R-002-')],
    // Two readings each look for an id to give such a row.
    ['such rows beside one of its own', `${rows(20_000).replaceAll('R-001-', 'R-002-')}${row('1')}`, 5],
    ['its id in every line of a comment', `${row('1')}\n<!--\n${'| R-001-1\n'.repeat(80_000)}-->\n`],
    ['a cell in every second character', `${row('1')}\n${'|a'.repeat(400_000)}\n`],
    ['a line in every second character, for an editor', `${row('1')}\n${`|${String.fromCharCode(0x2028)}`.repeat(400_000)}\n`],
    ['a cell of signs before its last letter', `${row('1')}\n| a${'-'.repeat(800_000)}b |\n`],
    ['a cell of letters and signs', `${row('1')}\n| ${'a.'.repeat(400_000)} |\n`],
  ])('is read as often as any other, with %s', async (_, text, often = 3) => {
    const { repo } = round();
    const folded: number[] = [];
    const { normalize } = String.prototype;
    vi.spyOn(String.prototype, 'normalize').mockImplementation(function (this: string, form?: string) {
      folded.push(this.length);
      return normalize.call(this, form);
    });
    // What is gone over for the cells of the text, in characters.
    let cells = 0;
    const { split } = String.prototype;
    vi.spyOn(String.prototype, 'split').mockImplementation(function (this: string, splitter, limit) {
      if ((splitter as unknown) === '|') cells += this.length;
      return split.call(this, splitter, limit);
    });
    repo.write(BRIEF_FILE, table(text));
    const { decision, started } = await decided(repo);
    expect(decision).toBe('deny');
    expect(cells).toBeLessThanOrEqual(often * table(text).length);
    expect(read.lengths.length).toBeLessThanOrEqual(READINGS);
    expect(folded.filter((length) => length > 10_000)).toEqual([]);
    expect(times(started, 'blame')).toBe(0);
    expect(started.length).toBeLessThan(20);
  });

  it('is not read at all where it is longer than the longest that is read', async () => {
    const { repo } = round();
    repo.write(BRIEF_FILE, table(`${row('1')}\n${'x'.repeat(LONGEST)}\n`));
    const { decision, started } = await decided(repo);
    expect(decision).toBe('deny');
    expect(read.lengths).toEqual([]);
    expect(times(started, 'cat-file')).toBe(0);
    const { stdout } = await cli(['rulings', '001'], repo.root);
    expect(stdout).toContain(`not verified: ${BRIEF_FILE} is longer than ${LONGEST} characters, and no ruling of so long a brief is looked for; shorten it`);
  });

  it('is read where it is as long as the longest that is read', async () => {
    const { repo, key } = round();
    const text = table(row('1').replace('src/auth/a.ts', FILE));
    repo.write(BRIEF_FILE, `${text}${'x'.repeat(LONGEST - text.length)}`);
    commitSigned(repo, key, 'a ruling\n\nruling R-001-1: allow');
    expect(repo.read(BRIEF_FILE)).toHaveLength(LONGEST);
    const { stdout } = await asked(repo);
    expect(stdout).not.toContain('"deny"');
    expect((await cli(['rulings', '001'], repo.root)).stdout).toContain('signed by person@example.com');
  });

  it('has git asked once for every 500 of its rows where they are committed, and no more often for more commits', async () => {
    const { repo } = round();
    repo.write(BRIEF_FILE, table(rows(1_200)));
    repo.commit('the round');
    const { decision, started } = await decided(repo);
    expect(decision).toBe('deny');
    expect(times(started, 'blame')).toBe(3);
    expect(times(started, 'verify-commit')).toBe(0);
    expect(read.lengths).toHaveLength(READINGS);
  });

  it('has git asked of none of its rows that have an id of another brief, though they are committed', async () => {
    const { repo } = round();
    repo.write(BRIEF_FILE, table(rows(1_200).replaceAll('R-001-', 'R-002-') + row('1')));
    repo.commit('the round');
    const { decision, started } = await decided(repo);
    expect(decision).toBe('deny');
    expect(times(started, 'blame')).toBe(1);
  });

  it('has no version read that no row of it comes from, though each says that it is signed', async () => {
    const { repo, key } = round();
    // Commits whose header of a signature is one word.
    let parent = repo.git('rev-parse', 'HEAD');
    for (let n = 0; n < 12; n += 1) {
      repo.write(BRIEF_FILE, table(`${rows(500)}${row(`${1_000 + n}`)}`));
      repo.git('add', '-A');
      repo.write('commit.txt', `tree ${repo.git('write-tree')}\nparent ${parent}\nauthor a <a@example.com> 1 +0000\ncommitter a <a@example.com> 1 +0000\ngpgsig x\n\nthe round\n`);
      parent = repo.git('hash-object', '-t', 'commit', '-w', '--literally', 'commit.txt');
    }
    repo.git('reset', '-q', '--hard', parent);
    const text = table(row('1').replace('src/auth/a.ts', 'src/db/other.ts').replace('| n |', '| One column. |'));
    repo.write(BRIEF_FILE, text);
    commitSigned(repo, key, 'ruling R-001-1: allow');
    const { decision, started } = await decided(repo);
    expect(decision).toBe('deny');
    expect(times(started, 'verify-commit')).toBe(1);
    // The version that was signed is the one at HEAD.
    expect(read.lengths).toEqual([text.length, text.length, text.length]);
  });

  it.each(['claude', 'codex', 'copilot'] as const)('is held for %s where the time runs out as an earlier version is to be read', async (host) => {
    const { repo, key } = round();
    repo.write(BRIEF_FILE, table(row('1').replace('src/auth/a.ts', FILE)));
    commitSigned(repo, key, 'ruling R-001-1: allow');
    repo.write(BRIEF_FILE, `${repo.read(BRIEF_FILE)}\nMore.\n`);
    commitSigned(repo, key, 'More');
    const first = await asked(repo, host);
    expect({ code: first.code, stdout: first.stdout }).toEqual({ code: 0, stdout: host === 'copilot' ? expect.not.stringContaining('deny') : expect.not.stringContaining('"deny"') });
    const now = performance.now.bind(performance);
    let ahead = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now() + ahead);
    read.lengths = [];
    // HEAD's version takes a minute, and the one that was signed is not read.
    read.before = (count) => {
      if (count === 2) ahead = 60_000;
    };
    const { code, stdout, stderr } = await asked(repo, host);
    const said = "cannot check this write: ";
    if (host === 'claude') {
      expect({ code, stdout }).toEqual({ code: 2, stdout: '' });
      expect(stderr).toMatch(new RegExp(`^spec-harness: ${said}.* the 45 seconds the hook's run is given had passed\\n$`));
    } else {
      expect({ code, stderr }).toEqual({ code: 0, stderr: '' });
      expect(stdout).toContain('deny');
      expect(stdout).toContain(said);
    }
  });
});
