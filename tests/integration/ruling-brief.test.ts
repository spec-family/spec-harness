/**
 * Which brief a ruling is of (ADR-0006, amended 2026-12-23). A signed commit
 * names a ruling by its id and says nothing of the brief it stands in, and a
 * person who commits a ruling of one brief commits what an agent left in
 * another. The id that `rule` gives has the brief's own in it, so it counts
 * there alone; an id a person wrote short has none.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { DEFAULT_CONFIG } from '../../src/config.js';
import { createReader } from '../../src/reader.js';
import { checkRulings, type Base } from '../../src/round.js';
import type { Workspace } from '../../src/workspace.js';
import { cleanup, brief as briefOf, cli, commitSigned, hasSshKeygen, parsed, repository, signingKey, temp, withEnvironment, type Repository } from './helpers.js';

afterAll(cleanup);

const PRINCIPAL = 'person@example.com';
const PATH = 'src/db/schema.ts';
const PROTECTED = briefOf({ affected: ['src/auth/**'], protected: ['src/db/**'] });
const FILE = 'briefs/001_rotate.md';
const OTHER = 'briefs/002_store.md';
const HEADER = '| Ruling | Paths | Decision | Note |\n| --- | --- | --- | --- |\n';
const row = (id: string, note = 'n', decision = 'allow'): string => `| ${id} | \`${PATH}\` | ${decision} | ${note} |\n`;
const holding = (rows: string): string => `${PROTECTED}\n## Rulings\n\n${HEADER}${rows}`;

let person: { readonly key: string; readonly signers: string };

beforeAll(() => {
  if (hasSshKeygen()) person = signingKey(temp(), PRINCIPAL);
});

/** A repository whose base lists the person's key and holds these briefs, each with no ruling yet. */
function round(files: readonly string[] = [FILE, OTHER], configured: Readonly<Record<string, unknown>> = {}): Repository {
  // Every name is one of a brief, where spec-brief takes those that begin with a digit.
  const repo = repository({ '.spec-brief.json': JSON.stringify({ files: '*.md', ...configured }), ...Object.fromEntries(files.map((file) => [file, PROTECTED])), [PATH]: 'table;\n', '.github/allowed_signers': person.signers });
  repo.git('checkout', '-q', '-b', 'brief/001-rotate');
  return repo;
}

/** What `rulings` says of each ruling of a brief that allows something, with who signed it or why it does not count. */
async function said(repo: Repository, id = '001'): Promise<Record<string, string>> {
  const { verified, unverified } = parsed<{ verified: { id: string; signer: string }[]; unverified: { id: string; reason: string }[] }>(await cli(['rulings', id, '--format', 'json'], repo.root));
  return Object.fromEntries([...verified.map((ruling) => [ruling.id, `signed by ${ruling.signer}`]), ...unverified.map((ruling) => [ruling.id, ruling.reason])]);
}

/** What a command answers, and what git was started to do for it, sorted, since some of it runs at once. */
async function traced<T>(run: () => Promise<T>): Promise<{ readonly answer: T; readonly started: readonly string[] }> {
  const trace = join(temp(), 'trace.txt');
  const answer = await withEnvironment({ GIT_TRACE: trace }, run);
  return { answer, started: readFileSync(trace, 'utf8').split('\n').flatMap((line) => /trace: built-in: git (\S+)/.exec(line)?.[1] ?? []).sort() };
}

/** What the hook decides of a write to the protected file and why, with what git was started to do for it. */
async function hook(repo: Repository, id = '001'): Promise<{ readonly decision: string; readonly reason: string; readonly started: readonly string[] }> {
  const stdin = JSON.stringify({ session_id: 's', cwd: repo.root, hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: join(repo.root, PATH), old_string: 'a', new_string: 'b' } });
  const { answer, started } = await traced(() => cli(['hook', 'claude', '--brief', id], repo.root, { stdin, env: { CLAUDE_PROJECT_DIR: repo.root } }));
  const { stdout } = answer;
  expect(answer).toMatchObject({ code: 0, stderr: '' });
  // A write that is let through is answered with nothing.
  if (stdout === '') return { decision: 'allow', reason: '', started };
  const { permissionDecision, permissionDecisionReason } = (JSON.parse(stdout) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } }).hookSpecificOutput;
  return { decision: permissionDecision, reason: permissionDecisionReason, started };
}

const counts = `signed by ${PRINCIPAL}`;

/** Why a ruling whose id names another brief counts for nothing, with the next free id of the brief it stands in. */
const foreign = (id: string, free: string): string =>
  `its id names another brief than this one, ${id}; to have it count, a person gives it an id of this brief that no other row has, such as ${free}, and commits it signed, with a line "ruling <id>: allow" in the message`;

describe.skipIf(!hasSshKeygen())('a ruling whose id names a brief (needs ssh-keygen on PATH)', () => {
  /** The person signs a ruling of brief 002; the agent has a row of the same id in brief 001. */
  const SHARED: readonly (readonly [string, (repo: Repository, id: string) => void])[] = [
    [
      'the signed commit does not touch',
      (repo, id) => {
        repo.write(FILE, holding(row(id, "the agent's")));
        repo.commit('the round');
      },
    ],
    ['the signed commit adds', (repo, id) => repo.write(FILE, holding(row(id, "the agent's")))],
    [
      'the signed commit writes in other spaces',
      (repo, id) => {
        repo.write(FILE, holding(row(id, "the agent's")));
        repo.commit('the round');
        repo.write(FILE, holding(row(id, "the agent's").replaceAll('| ', '|  ')));
      },
    ],
  ];
  const signedBeside = (leave: (repo: Repository, id: string) => void, id: string): Repository => {
    const repo = round();
    leave(repo, id);
    repo.write(OTHER, holding(row(id, "the person's")));
    commitSigned(repo, person.key, `ruling ${id}: allow`);
    return repo;
  };

  it.each(SHARED)('counts in that brief, and for nothing in another whose row of that id %s', async (_, leave) => {
    const repo = signedBeside(leave, 'R-002-1');
    expect(await said(repo, '002')).toEqual({ 'R-002-1': counts });
    expect(await hook(repo, '002')).toMatchObject({ decision: 'allow' });
    expect(await said(repo)).toEqual({ 'R-002-1': foreign('001', 'R-001-1') });
    expect(await hook(repo)).toMatchObject({ decision: 'deny' });
  });

  // The limit that ADR-0006 states: the message has no word on the brief.
  it.each([
    [SHARED[0]![0], SHARED[0]![1], 'deny'],
    [SHARED[1]![0], SHARED[1]![1], 'allow'],
    [SHARED[2]![0], SHARED[2]![1], 'allow'],
  ])('is not told from one of another brief where its id is short and its row is one %s', async (_, leave, decision) => {
    const repo = signedBeside(leave, '1');
    expect(await said(repo, '002')).toEqual({ 1: counts });
    expect(await hook(repo)).toMatchObject({ decision });
  });

  it('counts for nothing under an id that only looks like one of the brief, however it is signed', async () => {
    const repo = round();
    const ids = ['R-1-1', 'R-0001-1', 'R-AUTH-1', 'R-001-1-1', 'R-001-X-1', 'R-X-001-1'];
    repo.write(FILE, holding([...ids, 'R-001-1', 'R-7', 'AUTH-1'].map((id) => row(id)).join('')));
    commitSigned(repo, person.key, [...ids, 'R-001-1', 'R-7', 'AUTH-1'].map((id) => `ruling ${id}: allow`).join('\n'));
    expect(await said(repo)).toEqual({ ...Object.fromEntries(ids.map((id) => [id, foreign('001', 'R-001-2')])), 'R-001-1': counts, 'R-7': counts, 'AUTH-1': counts });
  });

  it('counts in a brief whose id is no number, by that id as it is read', async () => {
    const file = 'briefs/auth-store_rotate.md';
    const repo = round([file, FILE]);
    repo.write(file, holding(row('R-auth-store-1') + row('R-store-1') + row('R-auth-1')));
    commitSigned(repo, person.key, 'ruling R-auth-store-1: allow\nruling R-store-1: allow\nruling R-auth-1: allow');
    const other = foreign('auth-store', 'R-auth-store-2');
    expect(await said(repo, 'auth-store')).toEqual({ 'R-AUTH-STORE-1': counts, 'R-STORE-1': other, 'R-AUTH-1': other });
  });

  it('counts again once a person does what the reason says, to the letter', async () => {
    const repo = round();
    repo.write(FILE, holding(row('R-AUTH-1') + row('R-AUTH-2')));
    commitSigned(repo, person.key, 'ruling R-AUTH-1: allow\nruling R-AUTH-2: allow');
    for (const [id, free] of [['R-AUTH-1', 'R-001-1'], ['R-AUTH-2', 'R-001-2']] as const) {
      const [, named, line] = /such as (\S+), and commits it signed, with a line "(.+)" in the message$/.exec((await said(repo))[id]!)!;
      expect(named).toBe(free);
      repo.write(FILE, repo.read(FILE).replace(id, named!));
      commitSigned(repo, person.key, line!.replace('<id>', named!));
    }
    expect(await said(repo)).toEqual({ 'R-001-1': counts, 'R-001-2': counts });
    expect(await hook(repo)).toMatchObject({ decision: 'allow' });
  });

  it('counts for nothing once the brief has another number, and again under an id of that one', async () => {
    const repo = round([FILE]);
    repo.write(FILE, holding(row('R-001-1')));
    commitSigned(repo, person.key, 'ruling R-001-1: allow');
    expect(await said(repo)).toEqual({ 'R-001-1': counts });
    const renumbered = 'briefs/003_rotate.md';
    repo.git('mv', FILE, renumbered);
    repo.commit('renumbered');
    expect(await said(repo, '003')).toEqual({ 'R-001-1': foreign('003', 'R-003-1') });
    repo.write(renumbered, holding(row('R-003-1')));
    commitSigned(repo, person.key, 'ruling R-003-1: allow');
    expect(await said(repo, '003')).toEqual({ 'R-003-1': counts });
  });

  it('is said by rulings, the audit, the packet and the hook, each with why it does not count', async () => {
    const repo = round();
    repo.write(FILE, holding(row('R-001-1', 'a', 'deny') + row('R-002-1')));
    commitSigned(repo, person.key, 'ruling R-002-1: allow');
    const reason = foreign('001', 'R-001-2');
    const listed = await traced(() => cli(['rulings', '001'], repo.root));
    expect(listed.answer).toMatchObject({ code: 1, stdout: `R-001-1  deny  ${PATH}  refused\nR-002-1  allow  ${PATH}  not verified: ${reason}\n` });
    const { findings } = parsed<{ findings: { rule: string; message: string }[] }>(await cli(['audit', '001', '--format', 'json'], repo.root));
    expect(findings.filter(({ rule }) => rule === 'ruling-unverified').map(({ message }) => message)).toEqual([`ruling R-002-1 allows nothing: ${reason}`]);
    expect((await cli(['context', '001'], repo.root)).stdout).toContain(`\n- R-002-1: ${reason}\n`);
    const line = repo.read(FILE).split('\n').findIndex((one) => one.includes('R-002-1')) + 1;
    const answered = await hook(repo);
    expect(answered.reason).toContain(`(protectedFiles: src/db/**); the ruling on line ${line} of ${FILE} allows nothing: ${reason}. Next: `);
    // It is decided by the brief on disk: git is asked no more than for a
    // brief in which no row allows anything, for no signer and no commit.
    repo.write(FILE, holding(row('R-001-1', 'a', 'deny')));
    const without = await hook(repo);
    expect(without.reason).not.toContain('allows nothing');
    expect(answered.started).toEqual(without.started);
    expect(listed.started).toEqual((await traced(() => cli(['rulings', '001'], repo.root))).started);
  });

  it('leaves the rulings beside it as they are: one of this brief counts, and what the hook says of another file has why it does not', async () => {
    const repo = round();
    repo.write(FILE, holding(row('R-002-1').replace(PATH, 'src/db/**') + row('R-001-1')));
    commitSigned(repo, person.key, 'ruling R-001-1: allow\nruling R-002-1: allow');
    expect(await said(repo)).toEqual({ 'R-001-1': counts, 'R-002-1': foreign('001', 'R-001-2') });
    const answer = await cli(['guard', PATH, 'src/db/other.ts', 'src/app.ts', '--brief', '001', '--format', 'json'], repo.root);
    const [ruled, held, outside] = parsed<{ decisions: { reason: string; message: string }[] }>(answer).decisions;
    expect(ruled).toMatchObject({ reason: 'ruled', because: ['R-001-1'] });
    expect(held).toMatchObject({ reason: 'protected' });
    expect(held!.message).toContain(foreign('001', 'R-001-2'));
    expect([ruled, outside].filter((decision) => decision!.message.includes('allows nothing'))).toEqual([]);
  });

  it('is refused by its id alone where there is no base to read a signer from', async () => {
    const repo = round();
    repo.write(FILE, holding(row('R-002-1') + row('R-001-1')));
    const { unverified } = parsed<{ unverified: { id: string; reason: string }[] }>(await cli(['rulings', '001', '--format', 'json', '--base', 'none'], repo.root));
    expect(unverified).toEqual([
      { id: 'R-002-1', reason: foreign('001', 'R-001-2') },
      { id: 'R-001-1', reason: expect.stringMatching(/^no base to read the allowed signers from: /) as string },
    ]);
  });

  it('forbids what it forbade: a row that decides deny is read whatever brief its id names', async () => {
    const repo = round();
    repo.write(FILE, holding(row('R-002-1', 'n', 'deny') + row('R-AUTH-1', 'n', 'deny')));
    repo.commit('the round');
    expect(await cli(['rulings', '001'], repo.root)).toMatchObject({ code: 0, stdout: `R-002-1  deny  ${PATH}  refused\nR-AUTH-1  deny  ${PATH}  refused\n` });
    // And one with the id of a row that allows has that row count for nothing.
    repo.write(FILE, holding(row('R-001-1') + row('R-001-1', 'n', 'deny')));
    commitSigned(repo, person.key, 'ruling R-001-1: allow');
    expect(await hook(repo)).toMatchObject({ decision: 'deny' });
  });
});

describe.skipIf(!hasSshKeygen())('a ruling of a brief that its front matter names (needs ssh-keygen on PATH)', () => {
  const NAMED = { id: { source: 'frontmatter' } };
  /** A brief under this id line that holds these rows. */
  const under = (line: string, rows = ''): string => holding(rows).replace('---\n', `---\n${line}\n`);
  const elsewhere = (sha: string, id: string): string =>
    `commit ${sha.slice(0, 12)} is signed and wrote its line, and the id in the front matter of the brief has changed since; to have it count, a person changes a word of its note and commits it signed, with the line "ruling ${id}: allow" in the message`;
  const onDisk = (id: string): string => elsewhere('', id).replace(/^.*?and wrote its line, and the id in the front matter of the brief has changed since/, 'the id in the front matter of the brief is not the one that HEAD has');

  it("counts for nothing in a brief that takes another's id after the signing, on disk or in a commit, and counts once it is signed there", async () => {
    const repo = round([FILE, OTHER], NAMED);
    // The agent's row in brief 001 has the id of the person's in brief 002, and the person commits both.
    repo.write(FILE, under('id: "001"', row('R-002-1', "the agent's")));
    repo.write(OTHER, under('id: "002"', row('R-002-1', "the person's")));
    const signed = commitSigned(repo, person.key, 'ruling R-002-1: allow');
    expect(await said(repo)).toEqual({ 'R-002-1': foreign('001', 'R-001-1') });
    expect(await said(repo, '002')).toEqual({ 'R-002-1': counts });
    repo.write(FILE, under('id: "002"', row('R-002-1', "the agent's")));
    repo.write(OTHER, under('id: "003"', row('R-002-1', "the person's")));
    expect(await said(repo, '002')).toEqual({ 'R-002-1': onDisk('R-002-1') });
    expect(await hook(repo, '002')).toMatchObject({ decision: 'deny' });
    repo.commit('renumbered');
    expect(await said(repo, '002')).toEqual({ 'R-002-1': elsewhere(signed, 'R-002-1') });
    expect(await hook(repo, '002')).toMatchObject({ decision: 'deny' });
    repo.write(FILE, repo.read(FILE).replace("the agent's", "the person's"));
    commitSigned(repo, person.key, 'ruling R-002-1: allow');
    expect(await said(repo, '002')).toEqual({ 'R-002-1': counts });
    expect(await hook(repo, '002')).toMatchObject({ decision: 'allow' });
  });

  it('counts for nothing where the signed commit that gave the brief its id only spaced the row, and names no ruling', async () => {
    const repo = round([FILE], NAMED);
    repo.write(FILE, under('id: "001"', row('R-002-1')));
    commitSigned(repo, person.key, 'ruling R-002-1: allow');
    repo.write(FILE, under('id: "002"', row('R-002-1').replaceAll('| ', '|  ')));
    commitSigned(repo, person.key, 'Number the brief');
    expect(await hook(repo, '002')).toMatchObject({ decision: 'deny' });
  });

  it('counts while the front matter says the same id, however it is written and whatever else it says', async () => {
    const repo = round([FILE], NAMED);
    repo.write(FILE, under('id: "001"', row('R-001-1')));
    commitSigned(repo, person.key, 'ruling R-001-1: allow');
    for (const line of ["id: '001' # the number", 'owner: me\nid: 001']) {
      repo.write(FILE, under(line, row('R-001-1')));
      expect(await said(repo), line).toEqual({ 'R-001-1': counts });
      repo.commit('the round');
      expect(await said(repo), line).toEqual({ 'R-001-1': counts });
    }
  });

  it('has to be signed again where an id line is added later, though the name of its file gives the brief its id; one whose id names no brief has not', async () => {
    const repo = round([FILE]);
    repo.write(FILE, holding(row('R-001-1') + row('R-7')));
    const signed = commitSigned(repo, person.key, 'ruling R-001-1: allow\nruling R-7: allow');
    expect(await said(repo)).toEqual({ 'R-001-1': counts, 'R-7': counts });
    repo.write(FILE, under('id: "001"', row('R-001-1') + row('R-7')));
    repo.commit('the round');
    expect(await said(repo)).toEqual({ 'R-001-1': elsewhere(signed, 'R-001-1'), 'R-7': counts });
  });
});

it('counts for nothing in a brief whose own id is not known, and says so', async () => {
  const base: Base = { kind: 'unresolved', reason: 'none was asked for' };
  const { verified, unverified } = await checkRulings({ config: DEFAULT_CONFIG } as Workspace, { id: null, file: FILE }, holding(row('R-001-1')), createReader(), base);
  expect({ verified, unverified }).toEqual({ verified: [], unverified: [{ id: 'R-001-1', reason: 'its id names a brief, and this one has no id to compare it with; give the brief one' }] });
});
