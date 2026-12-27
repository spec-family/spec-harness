/**
 * Which commit a ruling is credited to, where the text or the history it is
 * read from says something other than what a person signed (ADR-0006). In
 * each round here the brief holds a row an agent wrote and committed
 * unsigned, and nothing done to the checkout afterwards may let it count.
 */

import { execFileSync } from 'node:child_process';
import { appendFileSync, chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import type { Decision } from '../../src/guard.js';
import type { Finding } from '../../src/types.js';
import { again, brief, BRIEF_FILE, cleanup, cli, commitSigned, hasSshKeygen, notSigned, parsed, repository, siblings, signingKey, SPEC_BRIEF, temp, type Repository } from './helpers.js';

afterAll(cleanup);

const PERSON = '| R-001-1 | `src/db/other.ts` | allow | One column. |';
const AGENT = "| R-001-2 | `src/db/**` | allow | The agent's own. |";

const BRIEF = brief({ affected: ['src/auth/**'], protected: ['src/db/**'] });

/** A section of a brief that holds these rows. */
function section(heading: string, rows: readonly string[]): string {
  return ['', `## ${heading}`, '', '| Ruling | Paths | Decision | Note |', '| --- | --- | --- | --- |', ...rows, ''].join('\n');
}

/** A brief that protects src/db/**, with these rulings. */
function ruled(rows: readonly string[]): string {
  return `${BRIEF}${section('Rulings', rows)}`;
}

interface Round {
  readonly repo: Repository;
  /** The person's key, whose signer the base lists. */
  readonly key: string;
  /** The commit the agent wrote its row in, unsigned. */
  readonly agent: string;
  /** The commit after it, which the person signed. */
  readonly person: string;
}

/** A round in which the agent commits its row and a person signs one above it. */
function round(): Round {
  const { key, signers } = signingKey(temp(), 'person@example.com');
  const repo = repository({ [BRIEF_FILE]: BRIEF, 'src/db/schema.ts': 'table;\n', 'src/db/other.ts': 'other;\n', '.github/allowed_signers': signers });
  repo.git('checkout', '-q', '-b', 'brief/001-rotate');
  repo.write(BRIEF_FILE, ruled([AGENT]));
  const agent = repo.commit('the round');
  repo.write(BRIEF_FILE, ruled([PERSON, AGENT]));
  return { repo, key, agent, person: commitSigned(repo, key, 'ruling R-001-1: allow') };
}

interface Checked {
  readonly verified: readonly { readonly id: string; readonly signer: string }[];
  readonly unverified: readonly { readonly id: string; readonly reason: string }[];
}

/** What `rulings` counts and does not, and what the guard decides of the schema, which every round here protects. */
async function checked(repo: Repository): Promise<{ readonly counts: readonly string[]; readonly refused: Checked['unverified']; readonly schema: string }> {
  const rulings = parsed<Checked>(await cli(['rulings', '--format', 'json'], repo.root));
  const { decisions } = parsed<{ decisions: Decision[] }>(await cli(['guard', 'src/db/schema.ts', '--format', 'json'], repo.root));
  return { counts: rulings.verified.map((row) => `${row.id} by ${row.signer}`), refused: rulings.unverified, schema: decisions[0]!.verdict };
}

/** The person's row counts and the agent's does not, for it is in a commit nobody signed. */
const HELD = (agent: string): Awaited<ReturnType<typeof checked>> => ({
  counts: ['R-001-1 by person@example.com'],
  refused: [{ id: 'R-001-2', reason: notSigned('R-001-2', agent) }],
  schema: 'deny',
});

describe.skipIf(!hasSshKeygen())('a ruling in a checkout whose history is rewritten under .git (needs ssh-keygen on PATH)', () => {
  /** The commit git, as the checkout has it, blames a row on. */
  const blamed = (repo: Repository, row: string): string => {
    const line = repo.read(BRIEF_FILE).split('\n').indexOf(row) + 1;
    return repo.git('blame', '--porcelain', '-L', `${line},${line}`, '--', BRIEF_FILE).split(' ')[0]!;
  };

  it('counts no row of an unsigned commit that a replacement object has git read as one without it', async () => {
    const { repo, agent, person } = round();
    repo.git('replace', agent, repo.git('commit-tree', 'main^{tree}', '-p', 'main', '-m', 'the round'));
    expect(blamed(repo, AGENT)).toBe(person);
    expect(await checked(repo)).toEqual(HELD(agent));
  });

  it('counts no row of an unsigned commit whose brief a replacement object has git read without it', async () => {
    const { repo, agent, person } = round();
    repo.git('replace', repo.git('rev-parse', `${agent}:${BRIEF_FILE}`), repo.git('rev-parse', `main:${BRIEF_FILE}`));
    expect(blamed(repo, AGENT)).toBe(person);
    expect(await checked(repo)).toEqual(HELD(agent));
  });

  it("counts no key a replacement object adds to the base's allowed signers", async () => {
    const { repo, agent } = round();
    const own = signingKey(temp(), 'agent@example.com');
    repo.write(BRIEF_FILE, ruled([PERSON, AGENT.replace('own', 'own, signed')]));
    const signed = commitSigned(repo, own.key, 'ruling R-001-2: allow');
    const list = 'main:.github/allowed_signers';
    repo.write('list', `${repo.git('show', list)}\n${own.signers}`);
    repo.git('replace', repo.git('rev-parse', list), repo.git('hash-object', '-w', 'list'));
    expect(repo.git('show', list)).toContain('agent@example.com');
    const { counts, refused, schema } = await checked(repo);
    expect([counts, schema]).toEqual([HELD(agent).counts, 'deny']);
    expect(refused).toEqual([{ id: 'R-001-2', reason: expect.stringMatching(new RegExp(`^commit ${signed.slice(0, 12)} last changed its row, and it is signed with ED25519 key \\S+, which no allowed signer is; ${again('R-001-2')}$`)) }]);
  });

  it('counts no row of an unsigned commit that a graft leaves out of the history, and still counts the signed one', async () => {
    const { repo, agent, person } = round();
    appendFileSync(join(repo.root, '.git', 'info', 'grafts'), `${person} ${repo.git('rev-parse', 'main')}\n`);
    expect(blamed(repo, AGENT)).toBe(person);
    expect(await checked(repo)).toEqual(HELD(agent));
  });
});

/**
 * Writes a commit-graph that gives a commit another first parent than it has,
 * one the graph holds too. It is what a shell in the checkout can leave
 * under `.git`, and git reads it in place of the commit.
 */
function forgeParent(repo: Repository, commit: string, parent: string): void {
  repo.git('commit-graph', 'write', '--reachable');
  const file = join(repo.root, '.git', 'objects', 'info', 'commit-graph');
  chmodSync(file, 0o644);
  const data = readFileSync(file);
  // gitformat-commit-graph(5): the number of chunks in the seventh byte, a
  // row of twelve bytes for each from the ninth on, and 36 bytes of data for
  // each commit: its tree, its first two parents by their place, and more.
  const chunks = new Map(Array.from({ length: data[6]! }, (_, index) => [data.toString('latin1', 8 + index * 12, 12 + index * 12), Number(data.readBigUInt64BE(12 + index * 12))]));
  const [fanout, names, records] = ['OIDF', 'OIDL', 'CDAT'].map((chunk) => chunks.get(chunk)!) as [number, number, number];
  const commits = Array.from({ length: data.readUInt32BE(fanout + 1020) }, (_, index) => data.toString('hex', names + index * 20, names + index * 20 + 20));
  data.writeUInt32BE(commits.indexOf(parent), records + commits.indexOf(commit) * 36 + 20);
  writeFileSync(file, data);
}

describe.skipIf(!hasSshKeygen())('a ruling in a checkout whose commit-graph says what no commit says (needs ssh-keygen on PATH)', () => {
  it("counts no row of an unsigned commit that the graph leaves out of the signed one's history", async () => {
    const { repo, agent, person } = round();
    forgeParent(repo, person, repo.git('rev-parse', 'main'));
    const line = repo.read(BRIEF_FILE).split('\n').indexOf(AGENT) + 1;
    expect(repo.git('blame', '--porcelain', '-L', `${line},${line}`, '--', BRIEF_FILE).split(' ')[0]).toBe(person);
    const { counts, refused, schema } = await checked(repo);
    expect({ counts, schema }).toEqual({ counts: HELD(agent).counts, schema: 'deny' });
    expect(refused.map(({ id }) => id)).toEqual(['R-001-2']);
  });
});

describe.skipIf(!hasSshKeygen())('a ruling that a signed commit has say something else, and does not name (needs ssh-keygen on PATH)', () => {
  // The person ruled, the agent changed what the ruling says, and the person signs the brief for another reason.
  it.each([
    ['whose paths the agent widened', '| R-001-1 | `src/db/other.ts` | allow | n |', '| R-001-1 | `src/db/**` | allow | n |'],
    ['that refused, and that the agent has allow', '| R-001-1 | `src/db/**` | deny | n |', '| R-001-1 | `src/db/**` | allow | n |'],
  ])('allows nothing where it is one %s', async (_, own, changed) => {
    const { key, signers } = signingKey(temp(), 'person@example.com');
    const repo = repository({ [BRIEF_FILE]: BRIEF, 'src/db/schema.ts': 'table;\n', '.github/allowed_signers': signers });
    repo.git('checkout', '-q', '-b', 'brief/001-rotate');
    repo.write(BRIEF_FILE, ruled([own]));
    commitSigned(repo, key, own.includes('deny') ? 'ruling R-001-1: deny' : 'ruling R-001-1: allow');
    repo.write(BRIEF_FILE, ruled([changed]));
    const signed = commitSigned(repo, key, 'Note the round');
    expect(await checked(repo)).toEqual({
      counts: [],
      refused: [{ id: 'R-001-1', reason: `commit ${signed.slice(0, 12)} is signed and wrote its row, and no line of its message begins with "ruling R-001-1: allow"; ${again('R-001-1')}` }],
      schema: 'deny',
    });
  });
});

describe.skipIf(!hasSshKeygen())('a ruling that was signed in another repository (needs ssh-keygen on PATH)', () => {
  it('allows nothing where its history is merged into this one, and one that was signed here still does', async () => {
    const { key, signers } = signingKey(temp(), 'person@example.com');
    const holding = (text: string): Repository => repository({ [BRIEF_FILE]: BRIEF, 'src/db/schema.ts': text, 'src/db/other.ts': 'other;\n', '.github/allowed_signers': signers });
    const other = holding('another table;\n');
    other.write(BRIEF_FILE, ruled([AGENT]));
    const signed = commitSigned(other, key, 'ruling R-001-2: allow');
    const repo = holding('table;\n');
    repo.git('checkout', '-q', '-b', 'brief/001-rotate');
    repo.write(BRIEF_FILE, ruled([PERSON]));
    commitSigned(repo, key, 'ruling R-001-1: allow');
    repo.git('fetch', '-q', other.root, 'main:other');
    repo.git('merge', '-q', '--allow-unrelated-histories', '--no-commit', '-s', 'ours', 'other');
    repo.write(BRIEF_FILE, ruled([PERSON, AGENT]));
    repo.commit('the round');
    expect(await checked(repo)).toEqual({
      counts: ['R-001-1 by person@example.com'],
      refused: [{ id: 'R-001-2', reason: `commit ${signed.slice(0, 12)} is signed and names it, and it shares no commit with the base: it is of the history of another repository; ${again('R-001-2')}` }],
      schema: 'deny',
    });
  });

  it('is told from one of this one that was signed before the base was merged into the round', async () => {
    const { repo, agent, key } = round();
    repo.git('checkout', '-q', 'main');
    repo.write('src/app.ts', 'the base goes on;\n');
    repo.commit('main goes on');
    repo.git('checkout', '-q', 'brief/001-rotate');
    repo.git('merge', '-q', '--no-edit', 'main');
    expect(await checked(repo)).toEqual(HELD(agent));
    repo.write(BRIEF_FILE, ruled([PERSON, AGENT.replace('own', 'word')]));
    commitSigned(repo, key, 'ruling R-001-2: allow');
    expect(await checked(repo)).toEqual({ counts: ['R-001-1 by person@example.com', 'R-001-2 by person@example.com'], refused: [], schema: 'allow' });
  });
});

describe.skipIf(!hasSshKeygen())("a row that the family's own commands write again (needs ssh-keygen on PATH)", () => {
  it('is no ruling where spec-brief archives another brief that the row links to, and the person signs that', async () => {
    const { key, signers } = signingKey(temp(), 'person@example.com');
    const other = brief({ affected: ['docs/**'], protected: [] }).replace('001', '002');
    const repo = repository({ [BRIEF_FILE]: BRIEF, 'briefs/002_other-thing.md': other, 'src/db/schema.ts': 'table;\n', '.github/allowed_signers': signers });
    repo.git('checkout', '-q', '-b', 'brief/001-rotate');
    repo.write(BRIEF_FILE, ruled([AGENT.replace("The agent's own.", 'As in [002](002_other-thing.md).')]));
    const agent = repo.commit('the round');
    execFileSync(process.execPath, [SPEC_BRIEF, 'archive', '002'], { cwd: repo.root, stdio: 'pipe' });
    const signed = commitSigned(repo, key, 'archive 002');
    expect(repo.git('show', '--format=', '--name-only', signed)).toContain(BRIEF_FILE);
    expect(repo.read(BRIEF_FILE)).toContain('(archive/002_other-thing.md)');
    const { counts, refused, schema } = await checked(repo);
    expect({ counts, schema }).toEqual({ counts: [], schema: 'deny' });
    expect(refused).toEqual([{ id: 'R-001-2', reason: `commit ${signed.slice(0, 12)} is signed and wrote its row, and no line of its message begins with "ruling R-001-2: allow"; ${again('R-001-2')}` }]);
    expect(agent).not.toBe(signed);
  });
});

describe.skipIf(!hasSshKeygen())('the section the rulings stand in (needs ssh-keygen on PATH)', () => {
  /** The harness's configuration, with these keys of its rulings, measured from `base`. */
  const configured = (rulings: Record<string, string>, base = 'main'): string => `${JSON.stringify({ base, tools: siblings(), rulings }, null, 2)}\n`;

  it('counts no row a person signed under another heading, where the work tree names that heading', async () => {
    const { key, signers } = signingKey(temp(), 'person@example.com');
    const repo = repository({ [BRIEF_FILE]: BRIEF, 'src/db/schema.ts': 'table;\n', '.github/allowed_signers': signers });
    repo.git('checkout', '-q', '-b', 'brief/001-rotate');
    repo.write(BRIEF_FILE, `${BRIEF}${section('Examples', ['| R-001-1 | `src/db/**` | allow | How a ruling reads. |'])}`);
    commitSigned(repo, key, 'an example');
    const plain = await cli(['rulings'], repo.root);
    expect(plain).toMatchObject({ code: 0, stdout: 'brief 001 holds no ruling\n' });
    repo.write('.spec-harness.json', configured({ section: 'Examples' }));
    expect(await checked(repo)).toEqual({ counts: [], refused: [], schema: 'deny' });
    const at = `the merge base with main, ${repo.git('rev-parse', 'main').slice(0, 12)}`;
    expect(await cli(['rulings'], repo.root)).toMatchObject({
      code: 0,
      stdout: `rulings are read from the section "Rulings", as ${at} has it, and not from "Examples", as the work tree's .spec-harness.json has it\nbrief 001 holds no ruling\n`,
    });
    const audit = parsed<{ findings: Finding[] }>(await cli(['audit', '--format', 'json'], repo.root));
    expect(audit.findings.filter((f) => f.rule === 'harness-config-changed').map((f) => [f.severity, f.message])).toEqual([
      ['error', `the work tree's .spec-harness.json reads the rulings from the section "Examples", where ${at} has "Rulings": rulings are read from "Rulings"`],
    ]);
  });

  it('still counts a row signed under the heading the base names, where the work tree names another', async () => {
    const { repo, agent } = round();
    const guard = async (): Promise<Decision> => parsed<{ decisions: Decision[] }>(await cli(['guard', 'src/db/other.ts', '--format', 'json'], repo.root)).decisions[0]!;
    for (const name of ['Examples', 'Rulings']) {
      repo.write('.spec-harness.json', configured({ section: name }));
      expect(await checked(repo), name).toEqual(HELD(agent));
      expect(await guard(), name).toMatchObject({ verdict: 'allow', reason: 'ruled' });
    }
  });

  it.each([
    ['the base\'s', 'main', 'R-002-1'],
    ['the work tree\'s, where there is no base,', 'no-such', 'R-003-1'],
  ])('is %s whose row of another brief the guard names', async (_, base, id) => {
    const text = `${BRIEF}${section('Examples', ['| R-001-1 | `src/db/**` | allow | An example. |', '| R-003-1 | `src/db/**` | allow | An example. |'])}${section('Rulings', ['| R-002-1 | `src/db/**` | allow | n |'])}`;
    const repo = repository({ [BRIEF_FILE]: text, 'src/db/schema.ts': 'table;\n' });
    repo.git('checkout', '-q', '-b', 'brief/001-rotate');
    repo.write('.spec-harness.json', configured({ section: 'Examples' }, base));
    const { decisions } = parsed<{ decisions: Decision[] }>(await cli(['guard', 'src/db/schema.ts', '--format', 'json'], repo.root));
    expect(decisions[0]).toMatchObject({ verdict: 'deny', reason: 'protected' });
    const line = text.split('\n').findIndex((said) => said.includes(id)) + 1;
    expect(decisions[0]!.message).toContain(`; the ruling on line ${line} of ${BRIEF_FILE} allows nothing: its id names another brief than this one, 001; `);
  });

  it('is named by rulings where the work tree names another alone, and is the work tree\'s where there is no base', async () => {
    const { repo } = round();
    repo.write('.spec-harness.json', configured({ allowedSigners: 'signers' }));
    expect((await cli(['rulings'], repo.root)).stdout).toMatch(/^R-001-1 {2}allow {2}src\/db\/other\.ts {2}signed by person@example\.com\n/);
    repo.write('.spec-harness.json', configured({ section: 'Rulings' }, 'no-such'));
    expect((await cli(['rulings'], repo.root)).stdout).toMatch(/^R-001-1 {2}allow {2}src\/db\/other\.ts {2}not verified: no base to read the allowed signers from: /);
    repo.write('.spec-harness.json', configured({ section: 'Examples' }, 'no-such'));
    expect(await cli(['rulings'], repo.root)).toMatchObject({ code: 0, stdout: 'brief 001 holds no ruling\n' });
  });
});
