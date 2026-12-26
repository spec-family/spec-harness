/**
 * The command `rule` prints to commit a ruling with, run in a shell as it is
 * printed: a ruling counts by the message it is committed under (ADR-0006,
 * amended 2026-12-23), so the line a person copies is part of what makes it
 * count. The shell is the platform's own, cmd.exe on Windows and sh
 * elsewhere, and the texts of the README and the reference are held to the
 * same words.
 */

import { execSync } from 'node:child_process';

import { afterAll, describe, expect, it, vi } from 'vitest';

import { withBudget } from '../../src/git.js';
import { createReader } from '../../src/reader.js';
import { recordRuling } from '../../src/round.js';
import { namedIn } from '../../src/rulings.js';
import { openWorkspace } from '../../src/workspace.js';
import { brief, BRIEF_FILE, cleanup, cli, hasSshKeygen, parsed, read, repository, ROOT, signingKey, temp, type Repository } from './helpers.js';

afterAll(cleanup);

const HEADER = '| Ruling | Paths | Decision | Note |\n| --- | --- | --- | --- |\n';

/** A round whose base lists the key that git is set to sign with, as a person's own configuration has it. */
function round(files: Readonly<Record<string, string>> = {}): Repository {
  const { key, signers } = signingKey(temp(), 'person@example.com');
  const repo = repository({ [BRIEF_FILE]: brief({ affected: ['src/auth/**'], protected: ['src/db/**'] }), 'src/db/schema.ts': 'table;\n', 'src/db/other.ts': 'other;\n', '.github/allowed_signers': signers, ...files });
  repo.git('config', 'gpg.format', 'ssh');
  repo.git('config', 'user.signingkey', key);
  repo.git('checkout', '-q', '-b', 'brief/001-rotate');
  return repo;
}

/** Raises a request for these paths and rules on it; what `rule` prints. */
async function ruled(repo: Repository, paths: readonly string[], ...how: string[]): Promise<string> {
  const { request } = parsed<{ request: { id: string } }>(await cli(['escalate', ...paths.flatMap((path) => ['--path', path]), '--reason', 'r', '--format', 'json'], repo.root));
  const { code, stdout, stderr } = await cli(['rule', request.id, '--note', 'One column.', ...how], repo.root);
  expect({ code, stderr }).toEqual({ code: 0, stderr: '' });
  return stdout;
}

/** The command in a text, which stands alone on a line and is indented by two. */
const printed = (text: string): string => /^ {2}(git commit .*)$/m.exec(text)![1]!;

const verified = async (repo: Repository): Promise<string[]> => parsed<{ verified: { id: string; signer: string }[] }>(await cli(['rulings', '--format', 'json'], repo.root)).verified.map(({ id, signer }) => `${id} by ${signer}`);

describe.skipIf(!hasSshKeygen())('the command rule prints, run as it is printed (needs ssh-keygen on PATH)', () => {
  const crlf = (repo: Repository): void => repo.write(BRIEF_FILE, repo.read(BRIEF_FILE).replaceAll('\n', '\r\n'));

  it.each<[string, Readonly<Record<string, string>>, readonly string[], (repo: Repository) => void]>([
    ['a ruling', {}, [], () => undefined],
    ['one bound to the content', {}, ['--bind'], () => undefined],
    ['one in a brief that ends its lines in CR LF', {}, [], crlf],
    ['one bound, in a brief whose table is there already and ends its lines in CR LF', {}, ['--bind'], (repo) => {
      repo.write(BRIEF_FILE, `${repo.read(BRIEF_FILE)}\n## Rulings\n\n${HEADER}`);
      crlf(repo);
    }],
    ['one in a brief that git checks out in CR LF and stores in LF', { '.gitattributes': '* text eol=crlf\n' }, ['--bind'], crlf],
  ])('has %s count', async (_, files, how, prepare) => {
    const repo = round(files);
    prepare(repo);
    const said = await ruled(repo, ['src/db/schema.ts'], '--allow', ...how);
    expect(await verified(repo)).toEqual([]);
    execSync(printed(said), { cwd: repo.root, stdio: 'pipe' });
    expect(repo.git('status', '--porcelain')).toBe('');
    expect(await verified(repo)).toEqual(['R-001-1 by person@example.com']);
  });

  it('has each of several rulings count in one commit where its line is added, as rule says, and no other', async () => {
    const repo = round();
    await ruled(repo, ['src/db/schema.ts'], '--allow');
    await ruled(repo, ['src/db/schema.ts', 'src/db/other.ts'], '--deny');
    await ruled(repo, ['src/db/other.ts'], '--allow');
    const said = await ruled(repo, ['src/db/other.ts'], '--allow', '--bind');
    expect(said).toContain('as well: R-001-1, R-001-2, R-001-3.');
    const added = / add (-m "ruling <id>: allow") to the command\n$/.exec(said)![1]!;
    // The flag anywhere before the path, as a person adds it.
    execSync(printed(said).replace(' -- ', ` ${added.replace('<id>', 'R-001-1')} -- `), { cwd: repo.root, stdio: 'pipe' });
    expect(await verified(repo)).toEqual(['R-001-1 by person@example.com', 'R-001-4 by person@example.com']);
  });

  it('has a ruling count in a brief where the next number stands in a comment, as a cell of its own', async () => {
    const repo = round();
    repo.write(BRIEF_FILE, `${repo.read(BRIEF_FILE)}\n<!-- | R-001-1 | \`src/db/**\` | allow | -->\n`);
    const said = await ruled(repo, ['src/db/schema.ts'], '--allow');
    execSync(printed(said), { cwd: repo.root, stdio: 'pipe' });
    expect(await verified(repo)).toEqual(['R-001-2 by person@example.com']);
  });

  it.each([
    ['has no section of either name', '', ['Rulings']],
    ['has the section that the round names', '\n## Decisions\n\nNone yet.\n', ['Decisions', 'Rulings']],
  ])('has a ruling count under the section that the base names, where the round names another and the brief %s', async (_, more, sections) => {
    const repo = round();
    repo.write(BRIEF_FILE, `${repo.read(BRIEF_FILE)}${more}`);
    const own = parsed<Record<string, unknown>>({ code: 0, stdout: repo.read('.spec-harness.json'), stderr: '' });
    repo.write('.spec-harness.json', JSON.stringify({ ...own, rulings: { section: 'Decisions' } }));
    repo.commit('another section');
    const said = await ruled(repo, ['src/db/schema.ts'], '--allow');
    const at = `the merge base with main, ${repo.git('rev-parse', 'main').slice(0, 12)}`;
    expect(said.split('\n').slice(0, 2)).toEqual([
      `rulings are read from the section "Rulings", as ${at} has it, and not from "Decisions", as the work tree's .spec-harness.json has it`,
      `${BRIEF_FILE} now holds ruling R-001-1:`,
    ]);
    expect([...repo.read(BRIEF_FILE).matchAll(/^## (Rulings|Decisions)$/gm)].map((match) => match[1])).toEqual(sections);
    expect(repo.read(BRIEF_FILE).split('## Rulings\n')[1]).toContain('| R-001-1 |');
    execSync(printed(said), { cwd: repo.root, stdio: 'pipe' });
    expect(await verified(repo)).toEqual(['R-001-1 by person@example.com']);
    // The guard reads the same section.
    expect((await cli(['guard', 'src/db/schema.ts'], repo.root)).code).toBe(0);
    expect((await cli(['guard', 'src/db/other.ts'], repo.root)).code).toBe(1);
  });

  it('asks git what it has to before it writes the ruling, which is written where every answer came and nowhere else', async () => {
    const repo = round();
    const { request } = parsed<{ request: { id: string } }>(await cli(['escalate', '--path', 'src/db/schema.ts', '--reason', 'r', '--format', 'json'], repo.root));
    const workspace = await openWorkspace({ root: undefined }, { stdout: { write: () => true }, stderr: { write: () => true }, cwd: repo.root, env: {} });
    const before = repo.read(BRIEF_FILE);
    const reader = createReader();
    const rule = (ms: number, sectionTables = reader.sectionTables): ReturnType<typeof recordRuling> => withBudget(ms, () => recordRuling(workspace, request.id, 'deny', 'n', { ...reader, sectionTables }, false));
    await expect(rule(0)).rejects.toThrow(/^git \S+ was not started: /);
    expect(repo.read(BRIEF_FILE)).toBe(before);
    // Whatever git were asked once the brief is read would find no time left.
    const now = performance.now.bind(performance);
    let ahead = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now() + ahead);
    try {
      const ruling = await rule(45_000, (text, section) => {
        ahead = 60_000;
        return reader.sectionTables(text, section);
      });
      expect(ruling).toMatchObject({ id: 'R-001-1', moved: null, others: [] });
    } finally {
      clock.mockRestore();
    }
    expect(repo.read(BRIEF_FILE)).toContain('| R-001-1 |');
  });

  it('names a ruling of a brief whose name is in small letters, which its row is read without', async () => {
    const text = brief({ affected: ['src/auth/**'], protected: ['src/db/**'] });
    const repo = round({ '.spec-brief.json': JSON.stringify({ files: '*.md', id: { source: 'frontmatter' } }), [BRIEF_FILE]: text.replace('---\n', '---\nid: auth\n') });
    repo.git('checkout', '-q', '-b', 'brief/auth');
    const said = await ruled(repo, ['src/db/schema.ts'], '--allow');
    expect(printed(said)).toBe(`git commit -S -m "ruling R-auth-1: allow" -- ${BRIEF_FILE}`);
    execSync(printed(said), { cwd: repo.root, stdio: 'pipe' });
    expect(await verified(repo)).toEqual(['R-AUTH-1 by person@example.com']);
  });
});

it('every command the README and the reference show to commit a ruling with is signed and names it', () => {
  for (const document of ['README.md', 'docs/reference/rulings.md']) {
    const commands = [...read(ROOT, document).matchAll(/^git commit (.*)$/gm)].map((match) => match[1]!);
    expect(commands, document).not.toEqual([]);
    for (const command of commands) {
      const messages = [...command.matchAll(/-m "([^"]*)"/g)].map((match) => match[1]!);
      expect(namedIn(messages.join('\n\n')).size, `${document}: ${command}`).toBeGreaterThan(0);
      expect(command).toMatch(/^-S /);
    }
  }
});
