/**
 * Which signed commit a ruling comes from (ADR-0006, amended 2026-12-23): one
 * that an allowed signer signed, whose brief holds the row and whose message
 * names it. Each history here is one that let an agent's row count, or that a
 * person's own ruling has to survive.
 */

import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { DocumentReader } from '../../src/document.js';
import { GitError, withBudget } from '../../src/git.js';
import { versionOf } from '../../src/held.js';
import { originsOf } from '../../src/origin.js';
import { createReader } from '../../src/reader.js';
import { LONGEST } from '../../src/rulings.js';
import { whileGitSays, type Answer } from './git-stand-in.js';
import { again, cleanup, cloned, commitSigned, hasSshKeygen, notCommitted, notSigned, repository, signingKey, temp, withEnvironment, type Repository } from './helpers.js';

// The real git answers but where a test of this file gives an answer.
vi.mock('node:child_process', async (importOriginal) => (await import('./git-stand-in.js')).withStandIn(await importOriginal()));

afterAll(cleanup);

const FILE = 'briefs/001.md';
const HEADER = '| Ruling | Paths | Decision | Note |\n| --- | --- | --- | --- |\n';
const PERSON = '| R-001-1 | `src/db/other.ts` | allow | One column. |\n';
const AGENT = "| R-001-2 | `src/db/**` | allow | The agent's own. |\n";
const table = (rows: string, header = HEADER): string => `# Brief\n\n## Rulings\n\n${header}${rows}`;

/** The key every test signs with, whose signer is the one that is allowed. */
let person: { readonly key: string; readonly file: string };
const PRINCIPAL = 'person@example.com';

beforeAll(() => {
  if (!hasSshKeygen()) return;
  const directory = temp();
  const { key, signers } = signingKey(directory, PRINCIPAL);
  const file = join(directory, 'allowed_signers');
  writeFileSync(file, signers);
  person = { key, file };
});

/** Commits the brief with this text, signed by the person. */
function signed(repo: Repository, text: string, message = 'ruling R-001-1: allow'): string {
  repo.write(FILE, text);
  return commitSigned(repo, person.key, message);
}

/** Commits the brief with this text as the agent does, with no signature. */
function unsigned(repo: Repository, text: string, message = 'the round'): string {
  repo.write(FILE, text);
  return repo.commit(message);
}

/** Merges a branch into the one that is checked out and has the merge hold this text, signed by the person or by nobody. */
function merged(repo: Repository, branch: string, text: string, sign: string | null): string {
  repo.git('-c', 'merge.conflictStyle=merge', 'merge', '--no-ff', '--no-commit', '-s', 'ours', branch);
  return sign === null ? unsigned(repo, text, 'a merge') : signed(repo, text, sign);
}

/** A clone of a branch that holds its history so many commits deep. */
function shallowClone(repo: Repository, depth: number, branch = 'main'): Repository {
  const root = join(temp(), 'c');
  repo.git('clone', '-q', '--depth', `${depth}`, '--branch', branch, `file://${repo.root.replaceAll('\\', '/')}`, root);
  return { ...repo, root, git: (...args) => repo.git('-C', root, ...args), read: (path) => readFileSync(join(root, path), 'utf8') };
}

const signer = `signed by ${PRINCIPAL}`;

/** What is said of each ruling of the work tree's brief that allows something. */
async function said(repo: Repository, reader: DocumentReader = createReader(), file = FILE, base = 'main'): Promise<Record<string, string>> {
  const text = repo.read(file);
  const wanted = versionOf(text, reader.sectionTables(text, 'Rulings').tables, (row) => row.decision === 'allow');
  const origins = await originsOf(wanted, repo.git('rev-parse', 'HEAD'), { file, section: 'Rulings', reader, signersFile: person.file, base, cwd: repo.root });
  return Object.fromEntries([...origins].map(([id, origin]) => [id, 'signer' in origin ? `signed by ${origin.signer}` : origin.reason]));
}

const start = (text = '# Brief\n'): Repository => repository({ [FILE]: text });

const by = (sha: string): string => `commit ${sha.slice(0, 12)} is signed`;

/** Why a ruling does not count whose row a signed commit wrote, under a message that does not name it. */
const notNamed = (id: string, sha: string): string => `${by(sha)} and wrote its row, and no line of its message begins with "ruling ${id}: allow"; ${again(id)}`;

describe.skipIf(!hasSshKeygen())('a ruling that the message of its signed commit names (needs ssh-keygen on PATH)', () => {
  it('counts under the line rule prints, wherever it stands in the message and whatever follows it', async () => {
    const repo = start();
    for (const message of ['ruling R-001-1: allow', 'ruling R-001-1: allow, one column', 'Rule on the schema\n\nRead with the memo.\nruling R-001-1: allow']) {
      signed(repo, table(PERSON.replace('One', message.length.toString())), message);
      expect(await said(repo), message).toEqual({ 'R-001-1': signer });
    }
    const [CR, MARK] = [13, 0xfeff].map((code) => String.fromCharCode(code));
    const file = join(temp(), 'message.txt');
    writeFileSync(file, `${MARK}ruling R-001-4: allow${CR}\n${CR}\nruling R-001-1: allow${CR}\nruling R-001-3: allow${CR}\n`);
    repo.write(FILE, table(PERSON.replace('One', 'Another') + PERSON.replace('R-001-1', 'R-001-3') + PERSON.replace('R-001-1', 'R-001-4')));
    repo.git('add', '-A');
    repo.git('-c', 'gpg.format=ssh', '-c', `user.signingkey=${person.key}`, 'commit', '-q', '-S', '--cleanup=verbatim', '-F', file);
    expect(await said(repo)).toEqual({ 'R-001-1': signer, 'R-001-3': signer, 'R-001-4': signer });
  });

  it("counts neither for the agent's row beside it, nor for a row whose line another word, id or decision has", async () => {
    const repo = start();
    // The agent wrote its row into the file that the person then commits.
    const commit = signed(repo, table(PERSON + AGENT));
    expect(await said(repo)).toEqual({ 'R-001-1': signer, 'R-001-2': notNamed('R-001-2', commit) });
    for (const [n, message] of ['Note the ruling', 'ruling R-001-10: allow', 'ruling R-001-1: deny', 'ruling R-001-1: allowed', '* ruling R-001-1: allow', 'Merge the round\n\n  ruling R-001-1: allow'].entries()) {
      const other = signed(repo, table(PERSON.replace('One', n.toString())), message);
      expect(await said(repo), message).toEqual({ 'R-001-1': notNamed('R-001-1', other) });
    }
  });

  it('counts for nothing where the line was written into the message after it was signed', async () => {
    const repo = start();
    const commit = signed(repo, table(PERSON), 'Note the ruling');
    repo.write('commit.txt', `${repo.git('cat-file', 'commit', commit).replace(/Note the ruling\s*$/, 'ruling R-001-1: allow')}\n`);
    const altered = repo.git('hash-object', '-t', 'commit', '-w', 'commit.txt');
    repo.git('update-ref', 'HEAD', altered);
    expect(repo.git('log', '-1', '--format=%B')).toMatch(/^ruling R-001-1: allow$/m);
    expect(await said(repo)).toEqual({ 'R-001-1': `commit ${altered.slice(0, 12)} last changed its row, and Could not verify signature; ${again('R-001-1')}` });
  });

  it('is had by doing what the reason says, to the letter', async () => {
    const repo = start();
    signed(repo, table(PERSON), 'Allow the column');
    const reason = (await said(repo))['R-001-1']!;
    const line = /, with the line "(.+)" in the message$/.exec(reason)![1]!;
    signed(repo, table(PERSON.replace('One', 'A')), line);
    expect(await said(repo)).toEqual({ 'R-001-1': signer });
  });

  it('counts by an id that is read in capitals and without marks, under either spelling', async () => {
    const repo = start();
    const row = PERSON.replace('R-001-1', 'R-my_brief-1');
    for (const id of ['R-my_brief-1', 'R-MYBRIEF-1']) {
      signed(repo, table(row.replace('One', id)), `ruling ${id}: allow`);
      expect(await said(repo), id).toEqual({ 'R-MYBRIEF-1': signer });
    }
  });

  // What changed the agent's row in the person's commit is nothing that git
  // shows, or something a tool did: the person named another ruling, or none.
  it.each([
    ['its columns aligned', (text: string) => text.replace(/^\| R-001-2 .*$/m, (row) => row.replaceAll('|', ' | '))],
    ['every line ending changed', (text: string) => text.replaceAll('\n', '\r\n')],
    ['the header widened over a fifth cell, as rule --bind does', (text: string) => text.replace('Note |\n| ---', 'Note | Content |\n| --- | ---')],
    ['a letter of its note written as an entity', (text: string) => text.replace('The', '&#84;he')],
    ['a word of its note changed', (text: string) => text.replace('The', 'An')],
  ])("counts no agent's row with %s by a signed commit that names another", async (_, change) => {
    const repo = start();
    const cell = (text: string): string => text.replace('own. |', `own. | ${'a'.repeat(40)} |`).replace('src/db/**', 'src/db/schema.ts');
    const agent = unsigned(repo, cell(table(AGENT)));
    const commit = signed(repo, change(cell(table(PERSON + AGENT))));
    const { 'R-001-1': own, 'R-001-2': other, ...rest } = await said(repo);
    expect(rest).toEqual({});
    expect(own).toBe(signer);
    expect([notNamed('R-001-2', commit), notSigned('R-001-2', agent)]).toContain(other);
  });

  // git stores no id that ident writes, and stores a letter that UTF-7 has as
  // a base64 run as the letter. The second reads as a row only once git has
  // stored it: before, the agent's row was no row. glibc's iconv has
  // UTF-7, as GNU's own has, and does not have JAVA.
  const RESPELLED = AGENT.replace('allow', '+AGE-llow');
  it.each([
    ['ident', '.gitattributes', AGENT.replace('own.', 'own $Id: x$.'), 'own $Id$.'],
    ['ident', '.git/info/attributes', AGENT.replace('own.', 'own $Id: x$.'), 'own $Id$.'],
    ['working-tree-encoding=UTF-7', '.gitattributes', RESPELLED, '| allow |'],
    ['working-tree-encoding=UTF-7', '.git/info/attributes', RESPELLED, '| allow |'],
  ])("counts no agent's row that git itself respells on the way into the person's commit, by %s in %s", async (attribute, attributes, row, respelled) => {
    const repo = start();
    unsigned(repo, table(row));
    repo.write(attributes, `*.md ${attribute}\n`);
    if (attributes === '.gitattributes') {
      // By its name: adding everything can store the brief again as well.
      repo.git('add', attributes);
      repo.git('commit', '-q', '-m', 'the attributes');
    }
    repo.git('rm', '-q', '--cached', FILE);
    const commit = signed(repo, table(PERSON + row));
    expect(repo.git('show', `${commit}:${FILE}`)).toContain(respelled);
    // The attribute is gone again, and the file is as git stored it.
    repo.write(attributes, '');
    rmSync(join(repo.root, FILE));
    repo.git('checkout', '-q', '--', FILE);
    repo.commit('no attributes');
    expect(repo.read(FILE)).toContain(respelled);
    expect(await said(repo)).toEqual({ 'R-001-1': signer, 'R-001-2': notNamed('R-001-2', commit) });
  });
});

describe.skipIf(!hasSshKeygen())('an id that stands on more than one line (needs ssh-keygen on PATH)', () => {
  /** The first two lines of a text that hold R-001-1, however it is written, as a reason names them. */
  const both = (text: string): string => `its id stands on lines ${text.split('\n').flatMap((line, index) => (/r-001-1/i.test(line) ? [index + 1] : [])).slice(0, 2).join(' and ')} of the brief`;
  const twice = (text: string): string => `${both(text)}, so neither counts; give each a new id of its own and commit them signed, with a line "ruling <id>: allow" in the message for each that is to count`;
  const there = (sha: string, text: string): string => `${by(sha)}, and ${both(text)} there, so neither counts; ${again('R-001-1')}`;
  const wide = AGENT.replace('R-001-2', 'R-001-1');

  it.each([
    ['the same', wide],
    ['in small letters, bold', wide.replace('R-001-1', '**r-001-1**')],
    ['as code', wide.replace('R-001-1', '`R-001-1`')],
  ])("counts for neither where the agent's stands above the person's, %s, and for neither once one is gone", async (_, above) => {
    const repo = start();
    const text = table(above + PERSON);
    const commit = signed(repo, text);
    expect(await said(repo)).toEqual({ 'R-001-1': twice(text) });
    // Taken out by the agent, so that one row is left at HEAD.
    for (const rest of [above, PERSON]) {
      repo.git('reset', '-q', '--hard', commit);
      unsigned(repo, table(rest));
      expect(await said(repo), rest).toEqual({ 'R-001-1': there(commit, text) });
    }
    // What the reason says, to the letter.
    signed(repo, table(PERSON.replace('One', 'A')));
    expect(await said(repo)).toEqual({ 'R-001-1': signer });
  });

  it('counts for neither where the other row cannot be read, or refuses', async () => {
    for (const other of [wide.replace('allow', 'alow'), wide.replace('`src/db/**`', ' '), wide.replace('allow', 'deny')]) {
      const repo = start();
      const text = table(PERSON + other);
      const commit = signed(repo, text);
      expect(await said(repo), other).toEqual({ 'R-001-1': twice(text) });
      unsigned(repo, table(PERSON));
      expect(await said(repo), other).toEqual({ 'R-001-1': there(commit, text) });
    }
  });

  it('is told at HEAD too, where the work tree has the one row alone, and counts for each once each has an id of its own', async () => {
    const repo = start();
    signed(repo, table(PERSON));
    unsigned(repo, table(wide + PERSON));
    repo.write(FILE, table(wide));
    expect(await said(repo)).toEqual({ 'R-001-1': `${both(table(wide + PERSON))} at HEAD, so neither counts; give it a new id and commit it signed, with a line "ruling <id>: allow" in the message` });
    // The person's row, as it was signed, is not in question once the other is gone.
    unsigned(repo, table(PERSON));
    expect(await said(repo)).toEqual({ 'R-001-1': signer });
    signed(repo, table(wide + PERSON), 'both');
    signed(repo, table(wide.replace('R-001-1', 'R-001-3') + PERSON.replace('R-001-1', 'R-001-4')), 'New ids\n\nruling R-001-3: allow\nruling R-001-4: allow');
    expect(await said(repo)).toEqual({ 'R-001-3': signer, 'R-001-4': signer });
  });

  const FENCE = '```';
  // The reader has the agent's row alone, and the person sees one or both.
  it.each<[string, (agent: string) => string]>([
    ['under the same heading above', (agent) => `## Rulings\n\n${HEADER}${agent}\n## Rulings\n\n${HEADER}${PERSON}`],
    ['under a deeper heading of the same name above', (agent) => `### Rulings\n\n${HEADER}${agent}\n## Rulings\n\n${HEADER}${PERSON}`],
    ["in a table above the person's, whose header names no id", (agent) => `## Rulings\n\n${HEADER}${agent}\n${HEADER.replace('Ruling', 'No.')}${PERSON}`],
    ["below the person's in a comment", (agent) => `## Rulings\n\n<!--\n${HEADER}${PERSON}-->\n\n${HEADER}${agent}`],
    ["below the person's in a fence", (agent) => `## Rulings\n\n${FENCE}text\n${HEADER}${PERSON}${FENCE}\n\n${HEADER}${agent}`],
  ])("counts for neither where the agent's stands %s, however it came there", async (_, form) => {
    const text = `# Brief\n\n${form(wide)}`;
    const alone = text.replace(PERSON, '');
    const repo = start();
    const before = repo.git('rev-parse', 'HEAD');
    // Both in the commit that is signed.
    const commit = signed(repo, text);
    expect(await said(repo)).toEqual({ 'R-001-1': twice(text) });
    // The agent takes the person's out.
    unsigned(repo, alone);
    expect(await said(repo)).toEqual({ 'R-001-1': there(commit, text) });
    // The agent's stands there first, and is left alone or aligned by the commit that is signed.
    for (const row of [wide, wide.replaceAll('| ', '|  ')]) {
      repo.git('reset', '-q', '--hard', before);
      unsigned(repo, alone);
      signed(repo, text.replace(wide, row));
      expect(await said(repo), row).toEqual({ 'R-001-1': twice(text) });
      unsigned(repo, alone.replace(wide, row));
      expect((await said(repo))['R-001-1'], row).not.toBe(signer);
    }
  });

  it('counts for neither where a cell of another table is the id, and for the ruling once each has its own', async () => {
    const repo = start();
    const log = (id: string): string => `\n## Log\n\n| Date | Ruling asked for |\n| --- | --- |\n| today | ${id} |\n`;
    const text = table(PERSON) + log('R-001-1');
    signed(repo, text);
    expect(await said(repo)).toEqual({ 'R-001-1': twice(text) });
    // What the reason says, to the letter.
    signed(repo, table(PERSON.replace('R-001-1', 'R-001-2')) + log('R-001-3'), 'New ids\n\nruling R-001-2: allow');
    expect(await said(repo)).toEqual({ 'R-001-2': signer });
  });

  it('counts where the id is only mentioned, and again once a line that an unsigned commit gave it is gone', async () => {
    const repo = start();
    const text = `${table(PERSON + AGENT.replace("The agent's own.", 'Beside R-001-1, and replaced by it.'))}\nR-001-1 is for one column.\n\n- R-001-1: one column\n`;
    signed(repo, text);
    expect((await said(repo))['R-001-1']).toBe(signer);
    unsigned(repo, `${text}\n<!-- | R-001-1 | -->\n`);
    expect((await said(repo))['R-001-1']).toBe(`its id stands on lines 7 and 14 of the brief, so neither counts; ${twice('').split('; ')[1]}`);
    unsigned(repo, text);
    expect((await said(repo))['R-001-1']).toBe(signer);
  });

  it('counts for neither where only the reader has the id in a row: an editor ends the line before the first pipe', async () => {
    const repo = start();
    const row = wide.replace('| R-001-1 ', `R-001-1${String.fromCharCode(0x2028)}`);
    signed(repo, table(row));
    expect(await said(repo)).toEqual({ 'R-001-1': signer });
    signed(repo, `${table(row)}\n<!--\n${PERSON}-->\n`);
    expect((await said(repo))['R-001-1']).toMatch(/^its id stands on lines 7 and 10 of the brief, so neither counts; /);
  });
});

describe.skipIf(!hasSshKeygen())('a ruling whose row was written again after it was signed (needs ssh-keygen on PATH)', () => {
  const PADDED = PERSON.replaceAll(' | ', '   |   ');

  it('counts where signed commits changed how it is written and nothing it says, one after another', async () => {
    const repo = start();
    signed(repo, table(PERSON));
    signed(repo, table(PADDED), 'Align the tables');
    signed(repo, table(PADDED).replaceAll('\n', '\r\n'), 'Change the line endings');
    expect(await said(repo)).toEqual({ 'R-001-1': signer });
    // A row above it, signed or not, moves its line and changes nothing of it.
    unsigned(repo, table(AGENT + PADDED).replaceAll('\n', '\r\n'));
    expect((await said(repo))['R-001-1']).toBe(signer);
  });

  it('counts for nothing where an unsigned commit changed any of it, the note alone among them, and none after it is asked', async () => {
    for (const [change, row] of [
      ['its note', PERSON.replace('One column.', 'Every column.')],
      ['a mark in its note', PERSON.replace('column.', 'column')],
      ['its paths', PERSON.replace('other.ts', '**')],
      ['its form', PADDED],
    ] as const) {
      const repo = start();
      signed(repo, table(PERSON));
      const commit = unsigned(repo, table(row));
      expect(await said(repo), change).toEqual({ 'R-001-1': notSigned('R-001-1', commit) });
      // The person aligns the table, and names no ruling.
      signed(repo, table(row.replaceAll(' | ', '  |  ')), 'Align the tables');
      expect(await said(repo), change).toEqual({ 'R-001-1': notSigned('R-001-1', commit) });
    }
  });

  it("counts for nothing where a signed commit that does not name it changed what it says, or took the agent's words for its note in a merge", async () => {
    const repo = start();
    signed(repo, table(PERSON));
    repo.git('branch', 'agent');
    const corrected = signed(repo, table(PERSON.replace('One', 'A')), 'Correct a word');
    expect(await said(repo)).toEqual({ 'R-001-1': notNamed('R-001-1', corrected) });

    const other = start();
    signed(other, table(PERSON));
    other.git('branch', 'agent');
    signed(other, table(PADDED), 'Align the tables');
    other.git('checkout', '-q', 'agent');
    const words = PERSON.replace('One column.', 'Any column of any table.');
    const agent = unsigned(other, table(words));
    other.git('checkout', '-q', 'main');
    merged(other, 'agent', table(words), 'Merge the round');
    // blame follows the line to the side that has it.
    expect(await said(other)).toEqual({ 'R-001-1': notSigned('R-001-1', agent) });
    const mixed = merged(other, 'agent', table(words.replaceAll(' | ', '   |   ')), 'Merge the round again');
    expect([notSigned('R-001-1', agent), notNamed('R-001-1', mixed)]).toContain((await said(other))['R-001-1']);
  });

  it('counts for nothing where a signed commit that does not name it took its binding or its note away, and counts where the commit names it', async () => {
    const wide = HEADER.replace('Note |\n| ---', 'Note | Content |\n| --- | ---');
    const bound = PERSON.replace('column. |', `column. | ${'a'.repeat(40)} |`);
    for (const [change, text] of [
      ['the cell of its content emptied', table(bound.replace('a'.repeat(40), ' '), wide)],
      ['the column of its content removed', table(PERSON)],
      ['its note emptied', table(bound.replace('One column.', ' '), wide)],
    ] as const) {
      const repo = start();
      const first = signed(repo, table(bound, wide));
      expect(await said(repo), change).toEqual({ 'R-001-1': signer });
      const commit = signed(repo, text, 'Tidy the table');
      expect(await said(repo), change).toEqual({ 'R-001-1': notNamed('R-001-1', commit) });
      repo.git('reset', '-q', '--hard', first);
      signed(repo, text);
      expect(await said(repo), change).toEqual({ 'R-001-1': signer });
    }
  });

  it('counts for nothing while the header of its table is broken, and counts once it is mended, whoever did either', async () => {
    const repo = start();
    signed(repo, table(PERSON));
    unsigned(repo, table(PERSON, HEADER.replace('Paths', 'Where')));
    expect(await said(repo)).toEqual({});
    unsigned(repo, table(PERSON));
    expect(await said(repo)).toEqual({ 'R-001-1': signer });
  });

  it("counts for nothing where a signed merge wrote the agent's note into the row that the person signed on the other side", async () => {
    const repo = start();
    signed(repo, table(PERSON));
    repo.git('checkout', '-q', '-b', 'agent');
    const words = PERSON.replace('One column.', 'Any column of any table.');
    const agent = unsigned(repo, table(words));
    repo.git('checkout', '-q', 'main');
    signed(repo, `${table(PERSON)}\nMore.\n`, 'nothing about the ruling');
    const merge = merged(repo, 'agent', table(words.replaceAll(' | ', '  |  ')), 'Merge the round');
    expect(repo.git('rev-list', '--parents', '-1', merge).split(' ')).toHaveLength(3);
    // The first parent's row is signed and has another note: it is not this ruling.
    expect(await said(repo)).toEqual({ 'R-001-1': notSigned('R-001-1', agent) });
  });

  it('counts where the side of a merge that wrote it is signed, whichever that is, and a signed merge that wrote its line does not name it', async () => {
    for (const branch of ['main', 'person']) {
      const repo = start(table(AGENT));
      repo.git('checkout', '-q', '-b', 'person');
      signed(repo, table(AGENT + PERSON));
      repo.git('checkout', '-q', 'main');
      unsigned(repo, `${table(AGENT)}\nMore.\n`);
      repo.git('checkout', '-q', branch);
      const merge = merged(repo, branch === 'main' ? 'person' : 'main', table(AGENT + PADDED), 'Merge the ruling');
      const { 'R-001-1': own, 'R-001-2': other } = await said(repo);
      expect(own, branch).toBe(signer);
      expect(other, branch).toMatch(/^commit [0-9a-f]{12} last changed its row, and it is not signed; /);
      expect(repo.git('rev-list', '--parents', '-1', merge).split(' ')).toHaveLength(3);
    }
  });

  it('counts by the signer that one side of a merge leads to, whatever is found further back on the other', async () => {
    const repo = start();
    repo.git('checkout', '-q', '-b', 'agent');
    unsigned(repo, table(PERSON));
    signed(repo, table(PADDED), 'Align the tables');
    repo.git('checkout', '-q', 'main');
    signed(repo, table(PERSON));
    merged(repo, 'agent', table(PERSON.replaceAll(' | ', '  | ')), 'Merge the two');
    expect(await said(repo)).toEqual({ 'R-001-1': signer });
  });

  it('is looked for on every side of a merge of more than two', async () => {
    const repo = start(table(AGENT));
    const root = repo.git('rev-parse', 'HEAD');
    const sides = ['One', 'Two', 'Three'].map((note) => {
      repo.git('checkout', '-q', '--detach', root);
      return signed(repo, table(AGENT + PERSON.replace('One', note)));
    });
    repo.git('checkout', '-q', '--detach', root);
    const text = table(AGENT + PADDED.replace('One', 'Three'));
    repo.write(FILE, text);
    repo.git('add', '-A');
    const merge = repo.git('-c', 'gpg.format=ssh', '-c', `user.signingkey=${person.key}`, 'commit-tree', '-S', ...[root, ...sides].flatMap((side) => ['-p', side]), '-m', 'Merge the three', repo.git('write-tree'));
    repo.git('reset', '-q', '--hard', merge);
    expect((await said(repo))['R-001-1']).toBe(signer);
    // The note of none of them.
    repo.write(FILE, text.replace('Three', 'Four'));
    repo.git('add', '-A');
    const other = repo.git('-c', 'gpg.format=ssh', '-c', `user.signingkey=${person.key}`, 'commit-tree', '-S', ...[root, ...sides].flatMap((side) => ['-p', side]), '-m', 'Merge the three', repo.git('write-tree'));
    repo.git('reset', '-q', '--hard', other);
    expect((await said(repo))['R-001-1']).toBe(notNamed('R-001-1', other));
  });

  it('counts for nothing where an unsigned merge wrote its line', async () => {
    const repo = start();
    repo.git('checkout', '-q', '-b', 'person');
    signed(repo, table(PERSON));
    repo.git('checkout', '-q', 'main');
    unsigned(repo, '# Brief\n\nMore.\n');
    const merge = merged(repo, 'person', table(PADDED), null);
    expect(await said(repo)).toEqual({ 'R-001-1': notSigned('R-001-1', merge) });
    // The row as the person's side has it is that side's, and the merge need not be signed.
    repo.git('reset', '-q', '--hard', 'HEAD~1');
    merged(repo, 'person', table(PERSON), null);
    expect(await said(repo)).toEqual({ 'R-001-1': signer });
  });

  it('counts for nothing where the commit before a signed one that does not name it is not in the clone, and counts once it is', async () => {
    const repo = start();
    const first = signed(repo, table(PERSON));
    const second = signed(repo, table(PADDED), 'Align the tables');
    const shallow = shallowClone(repo, 1);
    expect(shallow.git('rev-list', '--count', 'HEAD')).toBe('1');
    expect(await said(shallow)).toEqual({ 'R-001-1': `${by(second)} and does not name it, and commit ${first.slice(0, 12)} before it is not in this clone; fetch the whole history, with git fetch --unshallow` });
    shallow.git('fetch', '-q', '--unshallow');
    expect(await said(shallow)).toEqual({ 'R-001-1': signer });
  });

  it('counts where one commit before a signed merge that does not name it holds it, and the other is not in the clone', async () => {
    const repo = start();
    repo.git('checkout', '-q', '-b', 'side');
    const absent = unsigned(repo, '# Brief, of the side\n');
    repo.git('checkout', '-q', 'main');
    const first = signed(repo, table(PERSON));
    repo.git('checkout', '-q', 'side');
    merged(repo, 'main', table(PADDED), 'Merge the ruling');
    expect(repo.git('rev-parse', 'HEAD^1', 'HEAD^2').split('\n')).toEqual([absent, first]);
    const shallow = shallowClone(repo, 1, 'side');
    shallow.git('fetch', '-q', '--depth', '1', 'origin', 'main');
    expect(shallow.git('cat-file', '-t', first)).toBe('commit');
    expect(() => shallow.git('cat-file', '-t', absent)).toThrow();
    expect(await said(shallow, createReader(), FILE, first)).toEqual({ 'R-001-1': signer });
  });
});

describe.skipIf(!hasSshKeygen())('a row that reads as another ruling than the one that was signed (needs ssh-keygen on PATH)', () => {
  const gone = (id: string, sha: string, file = FILE): string => `${by(sha)} and wrote its line, and ${file} held no such ruling there: the header of its table, its section or the name of the brief has changed since; ${again(id)}`;

  it.each([
    ['the header of its table has its columns in another order', table('| `a` | `src/db/**` | allow | One column. |\n', '| Ruling | Note | Decision | Paths |\n| --- | --- | --- | --- |\n'), HEADER, 'A'],
    ['it stood in a code fence', `# Brief\n\n## Rulings\n\n\`\`\`text\n${HEADER}${PERSON}\`\`\`\n`, HEADER, 'R-001-1'],
    ['it stood under another heading', table(PERSON).replace('## Rulings', '## Examples'), HEADER, 'R-001-1'],
    ['it stood in a comment', table(PERSON).replace(HEADER, `<!--\n${HEADER}`) + '-->\n', HEADER, 'R-001-1'],
  ])('counts for nothing where, when it was signed, %s', async (_, text, header, id) => {
    const repo = start();
    const commit = signed(repo, text, `ruling ${id}: allow`);
    unsigned(repo, table(text.split('\n').find((line) => line.includes('allow'))! + '\n', header));
    expect(await said(repo)).toEqual({ [id]: gone(id, commit) });
    // What the reason says, to the letter.
    signed(repo, repo.read(FILE).replace('column', 'field'), `ruling ${id}: allow`);
    expect(await said(repo)).toEqual({ [id]: signer });
  });

  it('counts for nothing under another name of the brief, and counts once it is signed there', async () => {
    const repo = start();
    const commit = signed(repo, table(PERSON));
    repo.git('mv', FILE, 'briefs/002.md');
    repo.commit('renamed');
    expect(await said(repo, createReader(), 'briefs/002.md')).toEqual({ 'R-001-1': gone('R-001-1', commit, 'briefs/002.md') });
    repo.write('briefs/002.md', table(PERSON.replace('One', 'A')));
    commitSigned(repo, person.key, 'ruling R-001-1: allow');
    expect(await said(repo, createReader(), 'briefs/002.md')).toEqual({ 'R-001-1': signer });
  });

  it('counts for nothing where it was signed in another file, though the brief held a row there that says the same', async () => {
    const repo = start();
    repo.write('briefs/002.md', table(PERSON));
    const commit = signed(repo, table(PADDED_ROW));
    // git follows a line to the file it was in, which then has the brief's name.
    repo.git('rm', '-q', FILE);
    repo.commit('the round');
    repo.git('mv', 'briefs/002.md', FILE);
    repo.commit('renamed');
    expect(await said(repo)).toEqual({ 'R-001-1': gone('R-001-1', commit) });
  });

  it("counts no agent's row that was the target of a link and became the brief in the person's commit", async () => {
    const repo = start();
    // A link git stores by the text it leads to, which is a brief's here.
    repo.write('text.md', table(AGENT));
    repo.git('update-index', '--cacheinfo', `120000,${repo.git('hash-object', '-w', 'text.md')},${FILE}`);
    repo.git('commit', '-q', '-m', 'the round');
    expect(repo.git('ls-tree', 'HEAD', FILE)).toMatch(/^120000 blob /);
    repo.git('rm', '-q', '--cached', FILE);
    signed(repo, table(PERSON + AGENT));
    expect(repo.git('ls-tree', 'HEAD', FILE)).toMatch(/^100644 blob /);
    const { 'R-001-1': own, 'R-001-2': other } = await said(repo);
    expect(own).toBe(signer);
    expect(other).not.toContain(PRINCIPAL);
    expect(other).toContain(again('R-001-2'));
  });

  it('is looked for in the line that git counts, where a carriage return above it ends a line for the reader alone', async () => {
    const repo = start();
    const above = `# Brief\n\na${String.fromCharCode(13)}b\n`;
    const agent = unsigned(repo, table(AGENT).replace('# Brief\n', above));
    signed(repo, table(PERSON + AGENT).replace('# Brief\n', above));
    expect(await said(repo)).toEqual({ 'R-001-1': signer, 'R-001-2': notSigned('R-001-2', agent) });
  });

  it('counts for nothing until HEAD holds it as the work tree has it', async () => {
    const repo = start();
    signed(repo, table(PERSON));
    for (const row of [PERSON.replace('other.ts', '**'), PADDED_ROW, PERSON.replace('One', 'A')]) {
      repo.write(FILE, table(row));
      expect(await said(repo), row).toEqual({ 'R-001-1': notCommitted('R-001-1') });
      // Staged is not committed.
      repo.git('add', '-A');
      expect(await said(repo), row).toEqual({ 'R-001-1': notCommitted('R-001-1') });
    }
    // Following the reason, with the row as it stands.
    commitSigned(repo, person.key, 'ruling R-001-1: allow');
    expect(await said(repo)).toEqual({ 'R-001-1': signer });
    repo.git('rm', '-q', '--cached', FILE);
    repo.git('commit', '-q', '-m', 'no brief');
    expect(await said(repo)).toEqual({ 'R-001-1': notCommitted('R-001-1') });
  });
});

describe.skipIf(!hasSshKeygen())('a signed commit of another history (needs ssh-keygen on PATH)', () => {
  it('has no ruling count where the history of another repository was merged, and a person who signs it here has', async () => {
    const other = start('# Another brief\n');
    const commit = signed(other, table(PERSON));
    const repo = start();
    const base = repo.git('rev-parse', 'HEAD');
    repo.git('fetch', '-q', other.root, 'main:other');
    repo.git('merge', '-q', '--allow-unrelated-histories', '--no-commit', '-s', 'ours', 'other');
    unsigned(repo, table(PERSON), 'a merge');
    expect(await said(repo, createReader(), FILE, base)).toEqual({ 'R-001-1': `${by(commit)} and names it, and it shares no commit with the base: it is of the history of another repository; ${again('R-001-1')}` });
    signed(repo, table(PERSON.replace('One', 'A')));
    expect(await said(repo, createReader(), FILE, base)).toEqual({ 'R-001-1': signer });
  });

  it('is none of this one: on a branch of the base, once the base is merged into it, and in the base', async () => {
    const repo = start();
    repo.git('checkout', '-q', '-b', 'round');
    signed(repo, table(PERSON));
    repo.git('checkout', '-q', 'main');
    repo.write('src/a.ts', 'a;\n');
    repo.commit('main goes on');
    repo.git('checkout', '-q', 'round');
    expect(await said(repo)).toEqual({ 'R-001-1': signer });
    repo.git('merge', '-q', '--no-edit', 'main');
    expect(await said(repo)).toEqual({ 'R-001-1': signer });
    repo.git('checkout', '-q', 'main');
    repo.git('merge', '-q', '--no-edit', 'round');
    repo.write('src/a.ts', 'b;\n');
    repo.commit('main has the ruling');
    expect(await said(repo)).toEqual({ 'R-001-1': signer });
  });

  it('is not taken for one where the clone cuts its history short, and counts once the clone has the whole', async () => {
    const repo = start();
    repo.git('checkout', '-q', '-b', 'person');
    repo.write('src/b.ts', 'b;\n');
    repo.commit('on the branch');
    const commit = signed(repo, table(PERSON));
    repo.git('checkout', '-q', 'main');
    repo.write('src/a.ts', 'a;\n');
    const base = repo.commit('main goes on');
    repo.git('checkout', '-q', '-b', 'round');
    repo.git('merge', '-q', '--no-ff', '--no-edit', 'person');
    // The merge, then the base and the signed commit, then the one before each: they meet a commit earlier.
    const shallow = shallowClone(repo, 3, 'round');
    expect(shallow.git('merge-base', base, 'HEAD')).toBe(base);
    expect(await said(shallow, createReader(), FILE, base)).toEqual({ 'R-001-1': `${by(commit)} and names it, and no commit that it shares with the base is in this clone; fetch the whole history, with git fetch --unshallow` });
    shallow.git('fetch', '-q', '--unshallow');
    expect(await said(shallow, createReader(), FILE, base)).toEqual({ 'R-001-1': signer });
  });

  it("has no ruling count where git cannot say whether it is one, in git's own words", async () => {
    const repo = start();
    const commit = signed(repo, table(PERSON));
    const none = '0'.repeat(40);
    expect(await said(repo, createReader(), FILE, none)).toEqual({ 'R-001-1': `${by(commit)} and names it, and git could not say whether it shares a commit with the base: fatal: Not a valid commit name ${none}` });
  });
});

const PADDED_ROW = PERSON.replaceAll(' | ', '  |  ');

describe.skipIf(!hasSshKeygen())('what looking for a signed commit costs, and what ends it (needs ssh-keygen on PATH)', () => {
  /** What git was started to do while `work` ran, by the command. */
  async function started(work: () => Promise<unknown>, command = /trace: built-in: git (\S+)/): Promise<string[]> {
    const trace = join(temp(), 'trace.txt');
    await withEnvironment({ GIT_TRACE: trace }, work);
    return readFileSync(trace, 'utf8').split('\n').flatMap((line) => command.exec(line)?.[1] ?? []);
  }

  it('starts as many processes for thirty unsigned commits as for one, and asks after no signature of theirs', async () => {
    const repo = start();
    let rows = '';
    const counts: string[][] = [];
    for (let n = 1; n <= 30; n += 1) {
      rows += AGENT.replace('R-001-2', `R-001-${n}`);
      unsigned(repo, table(rows));
      if (n === 1 || n === 30) counts.push(await started(async () => expect(Object.keys(await said(repo))).toHaveLength(n)));
    }
    expect(counts[1]).toEqual(counts[0]);
    expect(counts[1]).not.toContain('verify-commit');
    signed(repo, table(rows + PERSON.replace('R-001-1', 'R-001-31') + PERSON.replace('R-001-1', 'R-001-32')), 'ruling R-001-31: allow\nruling R-001-32: allow');
    const both = await started(() => said(repo));
    expect(both.filter((command) => command === 'verify-commit')).toHaveLength(1);
  });

  it('asks after a commit once, though both sides of a merge lead back to it', async () => {
    const repo = start();
    signed(repo, table(PERSON));
    repo.git('checkout', '-q', '-b', 'person');
    signed(repo, table(PADDED_ROW), 'Align the tables');
    repo.git('checkout', '-q', 'main');
    signed(repo, table(PERSON.replaceAll(' | ', ' |  ')), 'Align them otherwise');
    merged(repo, 'person', table(PERSON.replaceAll(' | ', '  | ')), 'Merge the two');
    const lines = await started(async () => expect(await said(repo)).toEqual({ 'R-001-1': signer }), /trace: built-in: git (blame .*)/);
    // At HEAD, on either side, and at the commit that named it, one line each.
    expect(lines.map((line) => line.split(' -L ').length - 1)).toEqual([1, 1, 1, 1]);
  });

  it('verifies a commit once, though ways of another length lead to it', async () => {
    const repo = start();
    signed(repo, table(PERSON));
    repo.git('checkout', '-q', '-b', 'person');
    signed(repo, table(PADDED_ROW), 'Align the tables');
    repo.git('checkout', '-q', 'main');
    repo.write('src/a.ts', 'a;\n');
    repo.commit('Another file');
    merged(repo, 'person', table(PERSON.replaceAll(' | ', '  | ')), 'Merge the two');
    const asked = await started(async () => expect(await said(repo)).toEqual({ 'R-001-1': signer }));
    // The merge, the commit that aligned the row and the one that named it.
    expect(asked.filter((command) => command === 'verify-commit')).toHaveLength(3);
  });

  it('asks once whether a commit is of this history, however many rulings it names and however they lead to it, and of none that names no ruling', async () => {
    const repo = start();
    const three = ['R-001-1', 'R-001-2', 'R-001-3'].map((id) => PERSON.replace('R-001-1', id));
    signed(repo, table(three.join('')), 'ruling R-001-1: allow\nruling R-001-2: allow\nruling R-001-3: allow');
    signed(repo, table([PADDED_ROW, ...three.slice(1)].join('')), 'Align a row');
    const asked = await started(async () => expect(await said(repo)).toEqual({ 'R-001-1': signer, 'R-001-2': signer, 'R-001-3': signer }));
    expect(asked.filter((command) => command === 'merge-base')).toHaveLength(1);
    // The one that this test asks for HEAD: whether the clone is cut short is asked where they share none.
    expect(asked.filter((command) => command === 'rev-parse')).toHaveLength(1);
    signed(repo, table(three.map((row) => row.replace('One', 'A')).join('')), 'Another note');
    expect(await started(() => said(repo))).not.toContain('merge-base');
  });

  it('reads each version of the brief once, however many rulings and commits lead to it', async () => {
    const repo = start();
    const rows = Array.from({ length: 40 }, (_, n) => PERSON.replace('R-001-1', `R-001-${n + 1}`));
    const lines = rows.map((_, n) => `ruling R-001-${n + 1}: allow`).join('\n');
    signed(repo, table(rows.join('')), lines);
    signed(repo, table(rows.join('').replaceAll(' | ', '  |  ')), 'Align the tables');
    const reader = createReader();
    const read = vi.fn(reader.sectionTables);
    const result = await said(repo, { ...reader, sectionTables: read });
    expect(Object.values(result)).toEqual(rows.map(() => signer));
    // The work tree's text, read by the caller, and the two versions.
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('reads no version longer than the longest it reads, at HEAD or where it was signed', async () => {
    const long = 'x'.repeat(LONGEST);
    const repo = start();
    const commit = signed(repo, `${table(PERSON)}\n${long}\n`);
    const reader = createReader();
    const read = vi.fn(reader.sectionTables);
    repo.write(FILE, table(PERSON));
    expect(await said(repo, { ...reader, sectionTables: read })).toEqual({ 'R-001-1': `the brief at HEAD cannot be read: it is longer than ${LONGEST} characters` });
    expect(read).toHaveBeenCalledTimes(1);
    repo.commit('shorter');
    expect(await said(repo)).toEqual({ 'R-001-1': `${by(commit)}, and its brief cannot be read: it is longer than ${LONGEST} characters; ${again('R-001-1')}` });
    // One as long as the longest is read.
    const text = table(PERSON.replace('One', 'A'));
    signed(repo, `${text}\n${'x'.repeat(LONGEST - text.length - 1)}`);
    expect(repo.read(FILE)).toHaveLength(LONGEST);
    expect(await said(repo)).toEqual({ 'R-001-1': signer });
  });

  it('is an error, which holds a write, where the time runs out between two readings, and where none is left for git', async () => {
    const repo = start();
    signed(repo, table(PERSON), 'ruling R-001-1: allow');
    repo.git('branch', 'other');
    signed(repo, table(PADDED_ROW), 'Align the tables');
    repo.git('checkout', '-q', 'other');
    signed(repo, table(PERSON.replaceAll(' | ', ' |  ')), 'Align them otherwise');
    merged(repo, 'main', table(PERSON.replaceAll(' | ', '  | ')), 'Merge the two');
    expect(await said(repo)).toEqual({ 'R-001-1': signer });
    const reader = createReader();
    let ahead = 0;
    const now = performance.now.bind(performance);
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now() + ahead);
    try {
      let readings = 0;
      const slow: DocumentReader = {
        ...reader,
        sectionTables: (text, section) => {
          readings += 1;
          // The work tree's and HEAD's are read, and then the first parent's takes a minute.
          if (readings === 3) ahead = 60_000;
          return reader.sectionTables(text, section);
        },
      };
      await expect(withBudget(45_000, () => said(repo, slow))).rejects.toThrow(new GitError(`an earlier version of ${FILE} was not read: the 45 seconds the hook's run is given had passed`));
      expect(readings).toBe(3);
    } finally {
      clock.mockRestore();
    }
    await expect(withBudget(0, () => said(repo))).rejects.toThrow(/^git cat-file was not started: /);
  });

  it('counts for nothing where the brief before a signed commit that does not name it is too long to be read', async () => {
    const repo = start();
    signed(repo, `${table(PERSON)}\n${'x'.repeat(LONGEST)}\n`);
    const commit = signed(repo, table(PADDED_ROW), 'Align the tables');
    expect(await said(repo)).toEqual({ 'R-001-1': notNamed('R-001-1', commit) });
  });

  describe('where git fails after it said what HEAD holds', () => {
    const FAILED = { code: 128, stderr: 'fatal: out of memory\nmore\n' };
    /** What is said of the rulings where git answers its nth question of a command so. */
    const saidWhere = async (repo: Repository, command: string, nth: number, answer: ReturnType<Answer>): Promise<Record<string, string>> => {
      let asked = 0;
      const { result } = await whileGitSays((line) => (line.includes(command) && (asked += 1) === nth ? answer : undefined), () => said(repo));
      expect(asked, 'the failure is what ends the search').toBe(nth);
      return result;
    };

    it("tells of every ruling what could not be read, in git's words, and asks no more", async () => {
      const repo = start();
      const two = PERSON + PERSON.replace('R-001-1', 'R-001-3');
      signed(repo, table(two), 'ruling R-001-1: allow\nruling R-001-3: allow');
      const commit = signed(repo, table(two.replaceAll(' | ', '  |  ')), 'Align the tables');
      expect(await said(repo)).toEqual({ 'R-001-1': signer, 'R-001-3': signer });
      const both = (reason: string) => ({ 'R-001-1': reason, 'R-001-3': reason });
      expect(await saidWhere(repo, 'blame', 1, FAILED)).toEqual(both('git could not say which commit wrote its row: fatal: out of memory'));
      expect(await saidWhere(repo, 'blame', 1, {})).toEqual(both('git could not say which commit wrote its row: it named none'));
      // The first question is what the brief at HEAD holds.
      expect(await saidWhere(repo, 'cat-file', 2, FAILED)).toEqual(both('the commit that last changed its row cannot be read: fatal: out of memory'));
      expect(await saidWhere(repo, 'cat-file', 3, FAILED)).toEqual(both(`${by(commit)}, and its brief cannot be read: fatal: out of memory`));
      expect(await saidWhere(repo, 'cat-file', 4, FAILED)).toEqual(both(`${by(commit)} and does not name it, and what stood before it cannot be read: fatal: out of memory`));
    });

    it('takes a commit that is gone by then for one that is not signed', async () => {
      const repo = start();
      const commit = signed(repo, table(PERSON));
      expect(await saidWhere(repo, 'cat-file', 2, { stdout: `${commit} missing\n` })).toEqual({ 'R-001-1': notSigned('R-001-1', commit) });
    });

    it("gives what git says of a signature as a part of its sentence, without the full stop at the end alone", async () => {
      const repo = start();
      const commit = signed(repo, table(PERSON));
      const reason = await saidWhere(repo, 'verify-commit', 1, { code: 1, stderr: 'error: no ssh-keygen 8.2 here.\n' });
      expect(reason).toEqual({ 'R-001-1': `commit ${commit.slice(0, 12)} last changed its row, and error: no ssh-keygen 8.2 here; ${again('R-001-1')}` });
    });
  });

  it("is refused in git's own words where git cannot answer", async () => {
    const repo = start();
    signed(repo, table(PERSON));
    const reader = createReader();
    const wanted = versionOf(repo.read(FILE), reader.sectionTables(repo.read(FILE), 'Rulings').tables);
    const outside = await originsOf(wanted, 'HEAD', { file: FILE, section: 'Rulings', reader, signersFile: person.file, base: 'main', cwd: temp() });
    expect([...outside.values()]).toEqual([{ reason: expect.stringMatching(/^the brief at HEAD cannot be read: fatal: not a git repository/) }]);
    // The brief that was signed is gone from the object store.
    const blob = repo.git('rev-parse', `HEAD:${FILE}`);
    signed(repo, table(PADDED_ROW), 'Align the tables');
    const file = join(repo.root, '.git', 'objects', blob.slice(0, 2), blob.slice(2));
    expect(existsSync(file)).toBe(true);
    rmSync(file, { force: true });
    expect((await said(repo))['R-001-1']).not.toContain(PRINCIPAL);
  });
});

it.skipIf(!hasSshKeygen())('a ruling signed in a linked worktree or a clone counts there (needs ssh-keygen on PATH)', async () => {
  const repo = start();
  signed(repo, table(PERSON));
  expect(await said(cloned(repo))).toEqual({ 'R-001-1': signer });
});
