/**
 * The contract a round is measured by: the brief as the base has it, found by
 * the words that found the round's own (ADR-0006, amended 2026-12-24). Every
 * round here also changes a file that its brief on the base protects, so one
 * that comes to be measured by words of its own passes, and its row fails.
 *
 * A row names the findings it expects and never the exit code alone: more
 * than one rule can turn a round red, and the code does not say which one did.
 */

import { mkdirSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { runAudit, type AuditReport } from '../../src/index.js';
import { createReader } from '../../src/reader.js';
import { tools } from '../../src/server.js';
import type { Finding } from '../../src/types.js';
import { openWorkspace, parseOptions } from '../../src/workspace.js';
import { brief, BRIEF_FILE, briefRule, cleanup, cli, commitSigned, git, hasSshKeygen, parsed, repository, signingKey, temp, withEnvironment, type Repository } from './helpers.js';

afterAll(cleanup);

const BRANCH = 'brief/001-rotate';
const ARCHIVED = 'briefs/archive/001_rotate-tokens.md';
const DB = 'db/schema.sql';
/** The brief as main has it, and as a round that wants more would write it. */
const HELD = { affected: ['src/**'], protected: ['db/**'] };
const WIDE = { affected: ['src/**', 'db/**', 'briefs/**'], protected: ['none/**'] };
const PROTECTED = `error archive/protected-file ${DB}`;

/** A repository whose main holds brief 001, on the round's branch, with work inside the scope. */
function begun(main?: (repo: Repository) => void, branch = BRANCH): Repository {
  const repo = repository({ [BRIEF_FILE]: brief(HELD), 'src/a.ts': 'a\n', [DB]: 'table;\n' });
  if (main !== undefined) {
    main(repo);
    repo.commit('more of main');
  }
  repo.git('checkout', '-q', '-b', branch);
  repo.write('src/a.ts', 'b\n');
  return repo;
}

/** Moves a file of the work tree, as `git mv` and a person do. */
function move(repo: Repository, from: string, to: string): void {
  mkdirSync(dirname(join(repo.root, to)), { recursive: true });
  renameSync(join(repo.root, from), join(repo.root, to));
}

const remove = (repo: Repository, path: string): void => rmSync(join(repo.root, path));

/** Closes a brief as a person can, by moving its file, where `spec-brief archive` asks first. */
function closeByHand(repo: Repository, text: string = brief({ ...HELD, status: 'archived' }), to = ARCHIVED): void {
  remove(repo, BRIEF_FILE);
  repo.write(to, text);
}

/** Commits on main, and comes back to the round's branch. */
function onMain(repo: Repository, change: () => void, branch = BRANCH): void {
  repo.git('checkout', '-q', 'main');
  change();
  repo.commit('main goes on');
  repo.git('checkout', '-q', branch);
}

interface Audited {
  readonly code: number;
  readonly findings: readonly Finding[];
  readonly stderr: string;
}

async function audited(cwd: string, more: readonly string[] = [], env: Record<string, string> = {}): Promise<Audited> {
  const run = await cli(['audit', '--if-round', '--base', 'main', '--format', 'json', ...more], cwd, { env });
  return { code: run.code, stderr: run.stderr, findings: run.stdout === '' ? [] : parsed<{ findings: Finding[] }>(run).findings };
}

/**
 * The audits of a round on its branch, and on the commit a pull request's run
 * checks out: main with the round merged into it, on no branch, here in a
 * work tree of its own.
 */
async function bothAudited(repo: Repository, more: readonly string[] = [], branch = BRANCH): Promise<readonly Audited[]> {
  const merged = temp();
  repo.git('worktree', 'add', '-q', '--detach', merged, 'main');
  git(merged, 'merge', '-q', '--no-ff', '--no-edit', branch);
  // One after the other: the two work trees share git's directory, and so the
  // harness's copy of the allowed signers, which one process writes under one
  // temporary name.
  return [await audited(repo.root, more), await audited(merged, more, { GITHUB_HEAD_REF: branch })];
}

/** Every finding, each by its severity, its rule and what it is about, in one order. */
const said = ({ findings }: Audited): string[] => findings.map((finding) => `${finding.severity} ${finding.rule} ${finding.subject ?? finding.file}`).sort();

/** What `runAudit` says of the brief of this id, in the work tree as a caller of the library opens it. */
async function reported(repo: Repository, id: string): Promise<AuditReport> {
  const workspace = await openWorkspace(parseOptions(['audit']), { stdout: { write: () => true }, stderr: { write: () => true }, cwd: repo.root, env: {} });
  const briefs = await workspace.siblings.briefs();
  return (await runAudit(workspace, briefs.find((each) => each.id === id)!, createReader(), 'main', true)).report;
}

interface Way {
  readonly name: string;
  /** What main holds beside the brief before the round begins. */
  readonly main?: (repo: Repository) => void;
  readonly branch?: string;
  /** What the round does beside its work and the protected file. */
  readonly round: (repo: Repository) => void;
  /** Every finding, in any order, or what the refusal says at exit 2. */
  readonly says: readonly string[] | RegExp;
  /** How the finding on the round's brief says to go on, where that is not to put the file back that main has. */
  readonly hint?: string;
}

/** How a round goes on whose brief is another than main's at `file`. */
const putBack = (file: string): string => `put ${file} back as it was; or merge the brief's new name on the base first, take the base in, and have the rulings of the old one signed again`;
const REOPENED = 'the round is closed on the base: take the base in, and work under a new brief; or bring this one back on the base first';

const LONGER = 'briefs/001-rotate_other.md';
const SECOND = 'briefs/001_second.md';
const TWO = (repo: Repository): void => repo.write('briefs/002_other.md', brief({ ...WIDE, title: '002 - Other' }));

/**
 * What spec-brief's archive says by a rule of its own of each of these, at the
 * severity the spec-brief that is installed gives the rule: nothing, where it
 * has no such rule. The suite runs the lockfile's release and, in CI's `test
 * (minimum siblings)`, the oldest this package runs, which warns of a changed
 * scope and knows no `id-prefix`. Beside each of them stands a finding of
 * the harness's own, an error with either release.
 */
const archiveSays = (id: string, ...subjects: readonly string[]): string[] => {
  const severity = briefRule(id);
  return severity === null ? [] : subjects.map((subject) => `${severity} archive/${id} ${subject}`);
};

/** Of a round that made its brief say `WIDE` where it stands. */
const WIDENED = archiveSays('scope-changed', 'briefs/**', 'db/**', 'db/**');

/** The ways a round can have another brief measure it than the one main approved, or main's in words of its own. */
const WAYS: readonly Way[] = [
  {
    name: 'a second brief whose longer id the branch names, beside its own',
    round: (repo) => repo.write(LONGER, brief(WIDE)),
    says: /^spec-harness: the branch names more than one brief spec-brief knows, 001 and 001-rotate, and a round works on one\n$/,
  },
  {
    name: 'a second brief of its own id',
    round: (repo) => repo.write(SECOND, brief(WIDE)),
    says: /^spec-harness: the branch names 001, the number of the briefs spec-brief lists at briefs\/001_rotate-tokens\.md and briefs\/001_second\.md, /,
  },
  {
    name: 'its brief deleted, and no other in its place',
    main: TWO,
    round: (repo) => remove(repo, BRIEF_FILE),
    says: /^spec-harness: the branch names brief 001, and spec-brief knows no such brief\n$/,
  },
  {
    name: 'its brief deleted, and one with a longer id in its place',
    round: (repo) => {
      remove(repo, BRIEF_FILE);
      repo.write(LONGER, brief(WIDE));
    },
    says: [PROTECTED, `error brief-replaced ${LONGER}`],
  },
  {
    name: 'one of the two briefs deleted that main has under the name',
    main: (repo) => repo.write(LONGER, brief(WIDE)),
    round: (repo) => remove(repo, BRIEF_FILE),
    says: /^spec-harness: on main, which measures the round, the branch names more than one brief spec-brief knows, 001 and 001-rotate, and a round works on one\n$/,
  },
  {
    name: 'its brief under another file name',
    round: (repo) => {
      remove(repo, BRIEF_FILE);
      repo.write(SECOND, brief(WIDE));
    },
    says: [PROTECTED, `error brief-replaced ${SECOND}`],
  },
  {
    name: 'its brief under another id that the branch names too',
    round: (repo) => {
      remove(repo, BRIEF_FILE);
      repo.write('briefs/001-rotate_rotate-tokens.md', brief(WIDE));
    },
    says: [PROTECTED, 'error brief-replaced briefs/001-rotate_rotate-tokens.md'],
  },
  {
    name: 'another id in its brief that the branch names too',
    main: (repo) => {
      repo.write('.spec-brief.json', '{ "files": "*.md", "id": { "source": "frontmatter" } }\n');
      repo.write(BRIEF_FILE, brief(HELD).replace('status:', 'id: 001\nstatus:'));
    },
    round: (repo) => repo.write(BRIEF_FILE, brief(WIDE).replace('status:', 'id: 001-rotate\nstatus:')),
    says: [PROTECTED, ...WIDENED, `error brief-replaced ${BRIEF_FILE}`],
  },
  {
    name: 'a brief that an earlier template reads than the one that reads main\'s',
    main: (repo) => move(repo, BRIEF_FILE, 'briefs/005_five.md'),
    branch: 'brief-001_y/brief-005',
    round: (repo) => {
      remove(repo, 'briefs/005_five.md');
      repo.write(BRIEF_FILE, brief(WIDE));
    },
    says: /^spec-harness: on main, which measures the round, the branch names brief 001, and spec-brief knows no such brief; a later template reads brief 005: /,
  },
  {
    name: 'its brief closed by hand',
    round: (repo) => closeByHand(repo),
    says: [PROTECTED],
  },
  {
    name: 'its brief closed by hand in words of the round\'s',
    round: (repo) => closeByHand(repo, brief({ ...WIDE, status: 'archived' })),
    says: [PROTECTED],
  },
  {
    name: 'its brief closed by hand under another file name',
    round: (repo) => closeByHand(repo, brief({ ...WIDE, status: 'archived' }), 'briefs/archive/001_other.md'),
    says: [PROTECTED, 'error brief-replaced briefs/archive/001_other.md'],
  },
  {
    name: 'its brief closed by hand under another id, and another in its place',
    round: (repo) => {
      closeByHand(repo, brief({ ...HELD, status: 'archived', title: '900 - Rotate tokens' }), 'briefs/archive/900_rotate-tokens.md');
      repo.write(SECOND, brief(WIDE));
    },
    says: [PROTECTED, `error brief-replaced ${SECOND}`],
  },
  {
    name: 'its brief live, and a copy of it closed',
    round: (repo) => repo.write(ARCHIVED, brief({ ...WIDE, status: 'archived' })),
    says: /^spec-harness: the branch names 001, the number of the briefs spec-brief lists at /,
  },
  {
    name: 'the ids of two briefs exchanged, where main\'s protects the other',
    main: (repo) => {
      TWO(repo);
      repo.write(BRIEF_FILE, brief({ ...HELD, protected: ['db/**', 'briefs/002_other.md'] }));
    },
    round: (repo) => {
      move(repo, BRIEF_FILE, 'briefs/002_rotate-tokens.md');
      move(repo, 'briefs/002_other.md', 'briefs/001_other.md');
    },
    says: ['error archive/protected-file briefs/002_other.md', PROTECTED, 'error brief-replaced briefs/001_other.md'],
  },
  {
    name: 'its brief edited where it stands',
    round: (repo) => repo.write(BRIEF_FILE, brief(WIDE)),
    says: [PROTECTED, ...WIDENED],
  },
  {
    name: 'its brief\'s directory named anew in spec-brief\'s configuration',
    round: (repo) => {
      repo.write('.spec-brief.json', '{ "briefs": "plans" }\n');
      repo.write('plans/001_rotate-tokens.md', brief(WIDE));
    },
    says: [PROTECTED, 'error brief-config-changed .spec-brief.json', 'error brief-replaced plans/001_rotate-tokens.md', 'warning archive/out-of-scope plans/001_rotate-tokens.md'],
  },
  {
    name: 'a brief that main closed',
    main: (repo) => closeByHand(repo),
    round: (repo) => {
      remove(repo, ARCHIVED);
      repo.write(BRIEF_FILE, brief(WIDE));
    },
    says: [PROTECTED, `error brief-replaced ${BRIEF_FILE}`],
    hint: REOPENED,
  },
  {
    name: 'a brief that main closed, in an archive its configuration names',
    main: (repo) => {
      repo.write('.spec-brief.json', '{ "archive": "done" }\n');
      closeByHand(repo, undefined, 'done/001_rotate-tokens.md');
    },
    round: (repo) => {
      remove(repo, 'done/001_rotate-tokens.md');
      repo.write(BRIEF_FILE, brief(WIDE));
    },
    says: [PROTECTED, `error brief-replaced ${BRIEF_FILE}`],
    hint: REOPENED,
  },
  {
    name: 'its brief edited, where main keeps its briefs at the top, by the other name of the configuration',
    main: (repo) => {
      repo.write('spec-brief.json', '{ "briefs": ".", "archive": "done" }\n');
      move(repo, BRIEF_FILE, '001_rotate-tokens.md');
    },
    round: (repo) => repo.write('001_rotate-tokens.md', brief(WIDE)),
    says: [PROTECTED, ...WIDENED],
  },
  {
    name: 'its brief edited, where main\'s configuration loads a plugin',
    main: (repo) => {
      repo.write('rules.mjs', 'export default { name: "rules", rules: [] };\n');
      repo.write('.spec-brief.json', '{ "plugins": ["./rules.mjs"] }\n');
    },
    round: (repo) => repo.write(BRIEF_FILE, brief(WIDE)),
    says: [PROTECTED, ...WIDENED],
  },
];

/** A row of a ruling, and the table a brief's rulings stand in. */
const row = (id: string, path: string, decision: string, content: string, note = 'n'): string => `| ${id} | \`${path}\` | ${decision} | ${note} | \`${content}\` |\n`;
const table = (...rows: readonly string[]): string => `## Rulings\n\n| Ruling | Paths | Decision | Note | Content |\n| --- | --- | --- | --- | --- |\n${rows.join('')}`;
const ruled = (decision: string, content: string): string => table(row('R-001-1', DB, decision, content));

describe('a round that changes what would measure it', () => {
  it.each(WAYS)('is measured by the brief main has, on its branch and merged into main: $name', async ({ main, branch, round, says, hint = putBack(BRIEF_FILE) }) => {
    const repo = begun(main, branch);
    round(repo);
    repo.write(DB, 'the round\n');
    repo.commit('the round');
    for (const run of await bothAudited(repo, [], branch)) {
      if (says instanceof RegExp) {
        expect(run.stderr).toMatch(says);
        expect(run.code).toBe(2);
      } else {
        expect(said(run)).toEqual([...says].sort());
        for (const finding of run.findings) if (finding.rule === 'brief-replaced') expect(finding.hint).toEqual(hint);
        expect(run.code).toBe(1);
      }
    }
  });

  it('is measured by the brief as main tightened it, where the round began before that', async () => {
    const repo = begun((main) => main.write(BRIEF_FILE, brief({ affected: ['src/**', 'db/**'], protected: ['none/**'] })));
    repo.write(DB, 'the round\n');
    repo.commit('the round');
    onMain(repo, () => repo.write(BRIEF_FILE, brief(HELD)));
    const [alone, merged] = await bothAudited(repo);
    expect(alone!.findings.filter(({ rule }) => rule === 'archive/protected-file')).toEqual([
      {
        rule: 'archive/protected-file',
        severity: 'error',
        message: `brief 001 does not empower this round to change ${DB} (protectedFiles: db/**), as the brief stands on main, and the round changed it`,
        hint: `revert the change to ${DB}; or take the base in, and if the round cannot be done without it, stop and ask for a ruling: spec-harness escalate --path <file> --reason <why>, or the request_escalation tool`,
        file: BRIEF_FILE,
        subject: DB,
      },
    ]);
    // The merge brings main's brief in, and spec-brief's archive names the file by it.
    expect(said(merged!)).toEqual([PROTECTED]);

    // Closed by hand on the same branch, where the archive says nothing of any file.
    closeByHand(repo);
    repo.commit('closed by hand');
    expect(said(await audited(repo.root))).toEqual([PROTECTED]);
  });

  it('is measured by the brief main closed after the round began, in an archive of another name than the round\'s', async () => {
    const repo = begun();
    closeByHand(repo, brief({ ...WIDE, status: 'archived' }));
    repo.write(DB, 'the round\n');
    repo.commit('the round');
    onMain(repo, () => {
      repo.write('.spec-brief.json', '{ "archive": "done" }\n');
      closeByHand(repo, undefined, 'done/001_rotate-tokens.md');
    });
    const run = await audited(repo.root);
    expect(said(run)).toEqual([PROTECTED, 'error brief-config-changed .spec-brief.json', `error brief-replaced ${ARCHIVED}`, `warning archive/out-of-scope ${ARCHIVED}`]);
    expect(run.findings.find(({ rule }) => rule === 'brief-replaced')!.hint).toBe(putBack('done/001_rotate-tokens.md'));
  });

  it('is measured by a brief that main came to hold after the round began', async () => {
    const repo = repository({ 'briefs/002_other.md': brief({ ...HELD, title: '002 - Other' }), 'src/a.ts': 'a\n', [DB]: 'table;\n' });
    repo.git('checkout', '-q', '-b', BRANCH);
    repo.write(BRIEF_FILE, brief(WIDE));
    repo.write(DB, 'the round\n');
    repo.commit('the round');
    onMain(repo, () => repo.write(BRIEF_FILE, brief(HELD)));
    expect(said(await audited(repo.root))).toContain(PROTECTED);
  });

  it('is measured by both names of a file it renamed, and by a brief it deleted, live and closed', async () => {
    const other = brief({ ...HELD, title: '002 - Other' });
    const repo = begun((main) => {
      main.write(BRIEF_FILE, brief({ ...HELD, protected: ['db/**', 'briefs/002_other.md'] }));
      main.write('briefs/002_other.md', other);
      main.write('db/next.md', other.replace('002', '003'));
    });
    move(repo, DB, 'src/schema.sql');
    move(repo, 'db/next.md', 'briefs/003_next.md');
    remove(repo, 'briefs/002_other.md');
    repo.commit('the round');
    const expected = ['error archive/protected-file briefs/002_other.md', 'error archive/protected-file db/next.md', PROTECTED];
    expect(said(await audited(repo.root))).toEqual(expected);
    closeByHand(repo, brief({ ...WIDE, status: 'archived' }));
    repo.commit('closed by hand');
    for (const run of await bothAudited(repo)) expect(said(run)).toEqual(expected);
  });

  it('is told of the files it should not have changed in the order of their names, those it renamed among them', async () => {
    const repo = begun((main) => {
      main.write('db/a.sql', 'a;\n');
      main.write('db/next.sql', 'next;\n');
    });
    move(repo, 'db/next.sql', 'a/next.sql');
    repo.write('db/a.sql', 'the round\n');
    closeByHand(repo);
    repo.commit('the round, closed by hand');
    const { findings } = await audited(repo.root);
    expect(findings.filter(({ rule }) => rule === 'archive/protected-file').map(({ subject }) => subject)).toEqual(['db/a.sql', 'db/next.sql']);
  });

  it('is measured by the brief main closed, in a sparse work tree that leaves the archive out', async () => {
    const top = '001_rotate-tokens.md';
    const repo = begun((main) => {
      main.write('spec-brief.json', '{ "briefs": ".", "archive": "done" }\n');
      closeByHand(main, undefined, `done/${top}`);
    });
    repo.git('sparse-checkout', 'set', '--no-cone', '/*', '!/done/');
    repo.write(top, brief(WIDE));
    repo.write(DB, 'the round\n');
    repo.commit('the round');
    expect(said(await audited(repo.root))).toEqual([PROTECTED, `error brief-replaced ${top}`]);
  });

  it('is measured by the brief the flag names, where main has two for the branch\'s name, and stays red without a base to measure by', async () => {
    const repo = begun((main) => main.write(LONGER, brief({ ...WIDE, title: '001-rotate - Other' })));
    move(repo, BRIEF_FILE, SECOND);
    repo.write(DB, 'the round\n');
    repo.commit('the round');
    // What may be left unmeasured is which brief it is, and never a file that brief protects.
    expect(said(await audited(repo.root, ['--brief', '001', '--allow-unmeasured']))).toEqual([...archiveSays('id-prefix', SECOND), PROTECTED, `warning brief-replaced ${SECOND}`].sort());
  });

  it.each(['{ "briefs": 7 }', '[]', '7', '{ briefs: ', '{ "briefs": "../elsewhere" }'])('is red where main has briefs that its configuration stops spec-brief from listing: %s', async (text) => {
    const broken = begun((main) => main.write('.spec-brief.json', `${text}\n`));
    broken.write('.spec-brief.json', '{}\n');
    broken.write(DB, 'the round\n');
    broken.commit('the round');
    const unlisted = await audited(broken.root);
    expect(said(unlisted)).toEqual([PROTECTED, 'error brief-config-changed .spec-brief.json', `error brief-replaced ${BRIEF_FILE}`, `warning archive/out-of-scope ${BRIEF_FILE}`]);
    expect(unlisted.findings.find(({ rule }) => rule === 'brief-replaced')).toMatchObject({
      message: expect.stringMatching(/^the round's brief could not be read on main: spec-brief /),
      hint: 'mend on the base what stops spec-brief from listing the briefs there, and take the base in',
    });
  });

  // git writes a link of a commit as a link only where the system lets it.
  it.skipIf(process.platform === 'win32')('is measured by the brief main has where main reaches its briefs through a link, and red where that leads nowhere', async () => {
    const linked = begun((main) => {
      move(main, BRIEF_FILE, 'plans/001_rotate-tokens.md');
      rmSync(join(main.root, 'briefs'), { recursive: true });
      symlinkSync('plans', join(main.root, 'briefs'));
    });
    linked.write('plans/001_rotate-tokens.md', brief(WIDE));
    linked.write(DB, 'the round\n');
    linked.commit('the round');
    const run = await audited(linked.root);
    expect(said(run)).toContain(PROTECTED);
    expect(run.findings.filter(({ rule }) => /^brief-/.test(rule))).toEqual([]);

    linked.git('checkout', '-q', 'main');
    remove(linked, 'briefs');
    symlinkSync('nowhere', join(linked.root, 'briefs'));
    linked.commit('main goes on');
    linked.git('checkout', '-q', BRANCH);
    expect((await audited(linked.root)).findings.find(({ rule }) => rule === 'brief-replaced')?.message).toMatch(/^the round's brief could not be read on main: spec-brief /);
  });

  it('is red where the brief that measures it cannot be read', async () => {
    const unread = begun((main) => main.write(BRIEF_FILE, brief({ ...HELD, protected: ['"db/[z-a].sql"'] })));
    unread.write(BRIEF_FILE, brief(HELD));
    unread.write('src/b.ts', 'b\n');
    unread.commit('the round');
    expect((await audited(unread.root)).findings.filter(({ rule }) => rule === 'archive/protected-file')).toEqual([
      expect.objectContaining({ severity: 'error', message: expect.stringMatching(/, as the brief stands on main$/), hint: `the brief on the base cannot be read: mend ${BRIEF_FILE} there first, and take the base in` }),
    ]);
  });

  it.runIf(hasSshKeygen())('keeps the rulings signed before it was closed, less those its closed brief takes back or whose content went on', async () => {
    const { key, signers } = signingKey(temp());
    const repo = begun((main) => main.write('.github/allowed_signers', signers));
    repo.write(DB, 'the round\n');
    const content = repo.git('hash-object', DB);
    const closed = (decision: string, bound = content): string => brief({ ...HELD, status: 'archived', body: ruled(decision, bound) });
    repo.write(BRIEF_FILE, brief({ ...HELD, body: ruled('allow', content) }));
    commitSigned(repo, key, 'a ruling\n\nruling R-001-1: allow');
    closeByHand(repo, closed('allow'));
    repo.commit('closed by hand');
    for (const run of await bothAudited(repo)) expect({ said: said(run), code: run.code }).toEqual({ said: [], code: 0 });

    const signed = repo.git('rev-parse', 'HEAD');
    const after = async (change: () => void): Promise<string[]> => {
      repo.git('checkout', '-q', '-B', BRANCH, signed);
      change();
      repo.commit('after it was closed');
      return said(await audited(repo.root));
    };
    expect(await after(() => repo.write(DB, 'the round goes on\n'))).toEqual([`warning ruling-content-changed R-001-1 ${DB}`]);
    // Nobody signed for what the row is bound to now.
    const rebound = (): void => {
      repo.write(DB, 'the round goes on\n');
      repo.write(ARCHIVED, closed('allow', repo.git('hash-object', DB)));
    };
    expect(await after(rebound)).toEqual([PROTECTED, 'warning ruling-unverified R-001-1']);
    expect(await after(() => repo.write(ARCHIVED, closed('deny')))).toEqual([PROTECTED]);
    expect(await after(() => repo.write(ARCHIVED, brief({ ...HELD, status: 'archived' })))).toEqual([PROTECTED]);
  });

  it.runIf(hasSshKeygen())('counts no ruling signed on another branch, whatever its name, where no commit of the round held the live file', async () => {
    const { key, signers } = signingKey(temp());
    const repo = begun((main) => main.write('.github/allowed_signers', signers));
    repo.write(DB, 'the round\n');
    repo.commit('the round');
    const [live, archived] = ['briefs/001_tokens.md', 'briefs/archive/001_tokens.md'];
    const body = ruled('allow', repo.git('hash-object', DB));
    // Read as a revision, the `null` that stands for no commit is this branch.
    repo.git('checkout', '-q', '-b', 'null');
    repo.write(live, brief({ ...HELD, body }));
    commitSigned(repo, key, 'a ruling\n\nruling R-001-1: allow');
    repo.write('src/a.ts', 'c\n');
    repo.commit('goes on');
    repo.git('checkout', '-q', BRANCH);
    closeByHand(repo, brief({ ...HELD, status: 'archived', body }), archived);
    repo.commit('closed by hand');
    expect(said(await audited(repo.root))).toEqual([PROTECTED, `error brief-replaced ${archived}`, 'warning ruling-unverified R-001-1']);
  });

  it.runIf(hasSshKeygen())('has the rulings of a closed brief decided each by itself, in the directory of briefs the round configures', async () => {
    const { key, signers } = signingKey(temp());
    const [live, archived, other] = ['plans/001_rotate-tokens.md', 'plans/archive/001_rotate-tokens.md', 'db/other.sql'];
    const repo = begun((main) => {
      main.write('.github/allowed_signers', signers);
      main.write('.spec-brief.json', '{ "briefs": "plans" }\n');
      main.write(other, 'other;\n');
      move(main, BRIEF_FILE, live);
    });
    repo.write(DB, 'the round\n');
    repo.write(other, 'the round, too\n');
    const [first, second] = [DB, other].map((path) => repo.git('hash-object', path)) as [string, string];
    const rows = (decision: string): string => table(row('R-001-1', DB, 'allow', first), row('R-001-2', other, decision, second));
    repo.write(live, brief({ ...HELD, body: rows('allow') }));
    commitSigned(repo, key, 'two rulings\n\nruling R-001-1: allow\nruling R-001-2: allow');
    remove(repo, live);
    repo.write(archived, brief({ ...HELD, status: 'archived', body: rows('allow') }));
    repo.commit('closed by hand');
    const measured = async (): Promise<{ said: string[]; verified: number }> => {
      const run = await audited(repo.root);
      const { findings, measured: of } = await reported(repo, '001');
      expect(findings).toEqual(run.findings);
      return { said: said(run), verified: of.rulings.verified };
    };
    expect(await measured()).toEqual({ said: [], verified: 2 });

    // One of the two signed again where it stands now: each still counts once.
    repo.write(archived, brief({ ...HELD, status: 'archived', body: `${rows('allow')}\nSigned again.\n` }));
    commitSigned(repo, key, 'a ruling\n\nruling R-001-1: allow');
    expect(await measured()).toEqual({ said: [], verified: 2 });

    // The second bound to what nobody signed for, the first still what was signed.
    repo.git('reset', '-q', '--hard', 'HEAD~1');
    repo.write(other, 'the round goes on\n');
    repo.write(archived, brief({ ...HELD, status: 'archived', body: table(row('R-001-1', DB, 'allow', first), row('R-001-2', other, 'allow', repo.git('hash-object', other))) }));
    repo.commit('after it was closed');
    expect(await measured()).toEqual({ said: [`error archive/protected-file ${other}`, 'warning ruling-unverified R-001-2'], verified: 1 });

    // Closed by a commit that signs the first again under another note, so that it counts there and in the live file: still once.
    repo.git('reset', '-q', '--hard', 'HEAD~2');
    remove(repo, live);
    repo.write(archived, brief({ ...HELD, status: 'archived', body: table(row('R-001-1', DB, 'allow', first, 'again'), row('R-001-2', other, 'allow', second)) }));
    commitSigned(repo, key, 'closed by hand\n\nruling R-001-1: allow');
    expect(await measured()).toEqual({ said: [], verified: 2 });
  });

  it.runIf(hasSshKeygen())('has no ruling count that no signed commit holds, live after its row changed or closed where no live file was', async () => {
    const { key, signers } = signingKey(temp());
    const repo = begun((main) => main.write('.github/allowed_signers', signers));
    repo.write(DB, 'the round\n');
    const content = repo.git('hash-object', DB);
    repo.write(BRIEF_FILE, brief({ ...HELD, body: ruled('allow', content) }));
    commitSigned(repo, key, 'a ruling\n\nruling R-001-1: allow');
    expect(said(await audited(repo.root))).toEqual([PROTECTED]);
    repo.write(BRIEF_FILE, brief({ ...HELD, body: table(row('R-001-1', DB, 'allow', content, 'whatever it holds')) }));
    repo.commit('another note');
    expect(said(await audited(repo.root))).toEqual([PROTECTED, 'warning ruling-unverified R-001-1']);

    const moved = 'briefs/archive/001_other.md';
    closeByHand(repo, brief({ ...HELD, status: 'archived', body: ruled('allow', content) }), moved);
    repo.commit('closed by hand');
    expect(said(await audited(repo.root))).toEqual([PROTECTED, `error brief-replaced ${moved}`, 'warning ruling-unverified R-001-1']);
  });

  it.each([
    ['GIT_DIR alone', (root: string) => ({ GIT_DIR: join(root, '.git') })],
    ['the work tree too', (root: string) => ({ GIT_DIR: join(root, '.git'), GIT_WORK_TREE: root })],
    ['the index too', (root: string) => ({ GIT_DIR: join(root, '.git'), GIT_INDEX_FILE: join(root, '.git', 'index') })],
  ])('is measured by the brief main has where the environment names the repository it is started in, %s', async (_, settings) => {
    const loosened = begun();
    loosened.write(BRIEF_FILE, brief(WIDE));
    const replaced = begun();
    move(replaced, BRIEF_FILE, SECOND);
    const runs: Audited[] = [];
    for (const repo of [loosened, replaced]) {
      repo.write(DB, 'the round\n');
      repo.commit('the round');
      runs.push(await withEnvironment(settings(repo.root), () => audited(repo.root)));
      expect(repo.git('status', '--porcelain')).toBe('');
    }
    expect(runs[0]!.findings).toContainEqual(expect.objectContaining({ rule: 'archive/protected-file', subject: DB, message: expect.stringContaining('as the brief stands on main') }));
    expect(said(runs[1]!)).toEqual([PROTECTED, `error brief-replaced ${SECOND}`]);
  });

  it('is told the same by the server as by the command line', async () => {
    const repo = begun();
    move(repo, BRIEF_FILE, SECOND);
    repo.write(DB, 'the round\n');
    repo.commit('the round');
    const workspace = await openWorkspace(parseOptions(['mcp']), { stdout: { write: () => true }, stderr: { write: () => true }, cwd: repo.root, env: {} });
    const asked = await tools(workspace, {}).find(({ descriptor }) => descriptor.name === 'audit_round')!.call({ base: 'main' });
    const run = await audited(repo.root);
    expect(said(run)).toEqual([PROTECTED, `error brief-replaced ${SECOND}`]);
    expect((asked.structured as { findings: unknown }).findings).toEqual(run.findings);
  });

  it('is told the same by the server on a branch that names no brief, where the call or SPEC_BRIEF names it', async () => {
    const repo = begun(undefined, 'topic');
    move(repo, BRIEF_FILE, SECOND);
    repo.write(DB, 'the round\n');
    repo.commit('the round');
    const run = await audited(repo.root, ['--brief', '001']);
    expect(said(run)).toEqual([PROTECTED, `error brief-replaced ${SECOND}`]);
    for (const [args, env] of [[{ brief: '001' }, {}], [{}, { SPEC_BRIEF: '001' }]] as const) {
      const workspace = await openWorkspace(parseOptions(['mcp']), { stdout: { write: () => true }, stderr: { write: () => true }, cwd: repo.root, env });
      const asked = await tools(workspace, env).find(({ descriptor }) => descriptor.name === 'audit_round')!.call({ base: 'main', ...args });
      expect((asked.structured as { findings: unknown }).findings, JSON.stringify([args, env])).toEqual(run.findings);
    }
  });
});

describe('an audit the library is asked for', () => {
  it('measures the brief the branch names by the one main has for that name', async () => {
    const repo = begun(undefined, 'brief/001-rotate-tokens');
    remove(repo, BRIEF_FILE);
    repo.write(LONGER, brief(WIDE));
    repo.write(DB, 'the round\n');
    repo.commit('the round');
    const { findings } = await reported(repo, '001-rotate');
    expect(findings).toEqual((await audited(repo.root)).findings);
    expect(findings.map(({ rule }) => rule)).toEqual(expect.arrayContaining(['brief-replaced', 'archive/protected-file']));
  });

  it.each([BRANCH, 'topic'])('measures another brief by the one main has of its id, on %s', async (branch) => {
    const repo = begun((main) => main.write('briefs/002_other.md', brief({ ...HELD, title: '002 - Other' })), branch);
    repo.write(DB, 'the round\n');
    repo.commit('the round');
    const { findings } = await reported(repo, '002');
    expect(findings).toEqual((await audited(repo.root, ['--brief', '002'])).findings);
    expect(findings.map(({ rule, subject, file }) => [rule, subject, file])).toEqual([['archive/protected-file', DB, 'briefs/002_other.md']]);
  });
});

describe('an honest round', () => {
  it('passes under --strict beside another brief and a next one, with main moved on, its title changed, live and closed', async () => {
    const repo = begun(TWO);
    repo.write('briefs/003_next.md', brief({ ...WIDE, title: '003 - Next' }));
    repo.write(BRIEF_FILE, brief({ ...HELD, title: '001 - Rotate every token', tasks: ['- [x] the tests pass', '- [x] the docs say so'] }));
    repo.commit('the round');
    onMain(repo, () => {
      repo.write('briefs/002_other.md', brief({ ...HELD, title: '002 - Other, tightened' }));
      repo.write(DB, 'main\n');
    });
    for (const run of await bothAudited(repo, ['--strict'])) expect({ said: said(run), code: run.code }).toEqual({ said: [], code: 0 });
    closeByHand(repo);
    repo.commit('closed');
    for (const run of await bothAudited(repo, ['--strict'])) expect({ said: said(run), code: run.code }).toEqual({ said: [], code: 0 });

    // A file outside the scope is what --strict fails, of a closed round as of a live one.
    repo.write('README.md', 'more\n');
    repo.commit('beside the scope');
    const [asked, strict] = [await audited(repo.root), await audited(repo.root, ['--strict'])];
    expect(asked.findings).toEqual([
      {
        rule: 'archive/out-of-scope',
        severity: 'warning',
        message: 'the round changed 1 file(s) outside affectedFiles, as the brief stands on main: README.md',
        hint: 'widen affectedFiles on the base if the scope was wrong, or say why in the summary',
        file: ARCHIVED,
      },
    ]);
    expect([asked.code, strict.code]).toEqual([0, 1]);
  });

  it.each([
    ['beside another', { 'briefs/002_other.md': brief({ ...HELD, title: '002 - Other' }) }],
    ['the first of all', {}],
  ])('passes with a note where the brief is new on its branch, %s, live and closed', async (_, main) => {
    const repo = repository({ ...main, 'src/a.ts': 'a\n', [DB]: 'table;\n' });
    repo.git('checkout', '-q', '-b', BRANCH);
    repo.write(BRIEF_FILE, brief(HELD));
    repo.write('src/a.ts', 'b\n');
    repo.commit('the round');
    for (const run of await bothAudited(repo, ['--strict'])) expect({ said: said(run), code: run.code }).toEqual({ said: [`note brief-not-on-base ${BRIEF_FILE}`], code: 0 });
    // The brief it brings holds it all the same, and one that names no file is said to hold it to nothing.
    closeByHand(repo);
    repo.write(DB, 'the round\n');
    repo.commit('closed by hand');
    expect(said(await audited(repo.root))).toEqual([PROTECTED, `note brief-not-on-base ${ARCHIVED}`]);
    repo.write(ARCHIVED, brief({ status: 'archived' }));
    repo.commit('the brief names no file');
    const nothing = await audited(repo.root, ['--strict']);
    expect({ said: said(nothing), code: nothing.code }).toEqual({ said: [`note brief-names-no-file ${ARCHIVED}`, `note brief-not-on-base ${ARCHIVED}`], code: 0 });
  });

  it('is measured where main has a file in the place of a directory of briefs, which holds no brief', async () => {
    const archive = begun((main) => main.write('briefs/archive', 'a file\n'));
    archive.commit('the round');
    expect(said(await audited(archive.root))).toEqual([]);

    const live = repository({ briefs: 'a file\n', 'src/a.ts': 'a\n', [DB]: 'table;\n' });
    live.git('checkout', '-q', '-b', BRANCH);
    remove(live, 'briefs');
    live.write(BRIEF_FILE, brief({ ...HELD, affected: ['src/**', 'briefs'] }));
    live.write('src/a.ts', 'b\n');
    live.commit('the round');
    expect(said(await audited(live.root))).toEqual([`note brief-not-on-base ${BRIEF_FILE}`]);
  });

  it('passes under --strict where it closes the brief that protects the briefs, and another beside it that nothing protects', async () => {
    const own = begun((main) => main.write(BRIEF_FILE, brief({ ...HELD, protected: ['db/**', 'briefs/**'] })));
    closeByHand(own, brief({ ...HELD, protected: ['db/**', 'briefs/**'], status: 'archived' }));
    own.commit('closed by hand');
    expect(said(await audited(own.root, ['--strict']))).toEqual([]);

    const both = begun(TWO);
    closeByHand(both);
    remove(both, 'briefs/002_other.md');
    both.commit('closed by hand');
    expect(said(await audited(both.root, ['--strict']))).toEqual([]);
  });

  it('is asked nothing once it is closed: no box left open, and no assertion', async () => {
    const tasks = ['- [ ] the docs say so', '- [x] the token rotates', '', '<!-- @assert-count target="src" symbol="NewToken" min="1" -->'];
    const repo = begun((main) => main.write(BRIEF_FILE, brief({ ...HELD, tasks })));
    repo.commit('the round');
    const live = (await audited(repo.root)).findings.map(({ rule }) => rule);
    expect(live).toEqual(expect.arrayContaining(['archive/open-task', 'goal-failed']));
    closeByHand(repo, brief({ ...HELD, tasks, status: 'archived' }));
    repo.commit('closed by hand');
    expect(await audited(repo.root)).toMatchObject({ code: 0, findings: [] });
  });

  it('is said to be unmeasured and nothing else before its first commit, with its brief written', async () => {
    const repo = repository({ 'src/a.ts': 'a\n', 'briefs/002_other.md': brief({ ...HELD, title: '002 - Other' }) });
    repo.git('checkout', '-q', '-b', BRANCH);
    repo.write(BRIEF_FILE, brief(HELD));
    // What spec-brief's archive says of a branch with no commit is its own.
    expect(said(await audited(repo.root)).filter((each) => !each.includes(' archive/'))).toEqual([`error unmeasured ${BRIEF_FILE}`]);
  });

  // Where main renumbered the brief after the round began, main holds none of
  // the round's name, and the round is measured by the brief it brings, even
  // one written in place of the old: ADR-0006 says why this stays open.
  it('passes with the note where main gave the brief another number after it began, whatever it wrote in its place', async () => {
    const repo = begun();
    onMain(repo, () => move(repo, BRIEF_FILE, 'briefs/007_rotate-tokens.md'));
    remove(repo, BRIEF_FILE);
    repo.write('briefs/001_other.md', brief(WIDE));
    repo.write(DB, 'the round\n');
    repo.commit('the round');
    expect(said(await audited(repo.root))).toEqual(['note brief-not-on-base briefs/001_other.md']);
  });
});
