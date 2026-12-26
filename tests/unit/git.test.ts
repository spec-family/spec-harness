import { describe, expect, it } from 'vitest';

import { atMost, carriesSignature, parseBlame, parseNameStatus, parseObjects, parseStatus, sandboxEnvironment, signatureOf, timeFor } from '../../src/git.js';

// `git diff --name-status -z` separates fields with NUL; written as escapes so the file holds none.
const NUL = '\u0000';

describe('git diff --name-status -z', () => {
  it('reads additions, modifications, deletions and type changes', () => {
    const output = ['A', 'src/new.ts', 'M', 'src/a b.ts', 'D', 'old.ts', 'T', 'link', ''].join(NUL);
    expect(parseNameStatus(output)).toEqual([
      { status: 'A', path: 'src/new.ts' },
      { status: 'M', path: 'src/a b.ts' },
      { status: 'D', path: 'old.ts' },
      { status: 'T', path: 'link' },
    ]);
  });

  it('reads renames and copies with where they came from, whatever their score', () => {
    const output = ['R100', 'old/a.ts', 'new/a.ts', 'C075', 'b.ts', 'c.ts', 'M', 'd.ts', ''].join(NUL);
    expect(parseNameStatus(output)).toEqual([
      { status: 'R', from: 'old/a.ts', path: 'new/a.ts' },
      { status: 'C', from: 'b.ts', path: 'c.ts' },
      { status: 'M', path: 'd.ts' },
    ]);
  });

  it('reads no change from no output, and tolerates output cut short', () => {
    expect(parseNameStatus('')).toEqual([]);
    expect(parseNameStatus(`${NUL}${NUL}`)).toEqual([]);
    expect(parseNameStatus('M')).toEqual([{ status: 'M', path: '' }]);
    expect(parseNameStatus(`R090${NUL}a`)).toEqual([{ status: 'R', from: 'a', path: '' }]);
    expect(parseNameStatus('R090')).toEqual([{ status: 'R', from: '', path: '' }]);
  });
});

describe('git cat-file --batch', () => {
  const [ONE, TWO] = ['1'.repeat(40), '2'.repeat(64)] as const;
  const UNREAD = { failed: 'git cat-file gave an answer that cannot be read' };
  /** An object as git prints it, by its bytes. */
  const printed = (id: string, type: string, text: string): string => {
    const bytes = Buffer.from(text).toString('latin1');
    return `${id} ${type} ${bytes.length}\n${bytes}\n`;
  };

  it('reads each object by the bytes its line counts, and one the repository does not hold as none', () => {
    // A text that reads as the answer to the next name, one with no end of
    // its line, one of letters longer than a byte, and an empty one.
    const texts = [`a\n${TWO} blob 1\nx\n`, 'no end', 'æ 臺灣\n', ''];
    const output = [printed(ONE, 'blob', texts[0]!), 'b missing\n', printed(TWO, 'commit', texts[1]!), `${ONE} submodule\n`, printed(ONE, 'blob', texts[2]!), printed(ONE, 'tree', texts[3]!)].join('');
    expect(parseObjects(['a', 'b', 'c', 'd', 'e', 'f'], output)).toEqual([
      { type: 'blob', text: texts[0] },
      null,
      { type: 'commit', text: texts[1] },
      null,
      { type: 'blob', text: texts[2] },
      { type: 'tree', text: texts[3] },
    ]);
    expect(parseObjects(['æ'], `${Buffer.from('æ').toString('latin1')} missing\n`)).toEqual([null]);
  });

  it('reads a link that leads to nothing the commit holds by the word git has for it, and the answer after it', () => {
    const output = ['symlink 9\n../x.json\n', 'dangling 3\na:b\n', 'loop 3\na:c\n', 'notdir 3\na:d\n', printed(ONE, 'blob', 'text')].join('');
    expect(parseObjects(['a', 'b', 'c', 'd', 'e'], output)).toEqual([
      { type: 'symlink', text: '../x.json' },
      { type: 'dangling', text: 'a:b' },
      { type: 'loop', text: 'a:c' },
      { type: 'notdir', text: 'a:d' },
      { type: 'blob', text: 'text' },
    ]);
  });

  it('is a failure where an answer does not add up', () => {
    const whole = printed(ONE, 'blob', 'text');
    for (const [output, why] of [
      ['', 'nothing'],
      [whole.slice(0, -1), 'cut short in its last byte'],
      [whole.slice(0, 20), 'cut short in its line'],
      [`${whole}x`, 'more than was asked for'],
      [printed(ONE, 'blob', 'text').replace(' 4', ' 3'), 'a length too short'],
      [`${ONE} missing\n`, 'another name missing'],
      ['ab missing\n', 'a longer name missing'],
      ['a missing now\n', 'more words than git says'],
      [`x${whole}`, 'text before the id'],
      [`${ONE} blob 4 x\ntext\n`, 'text after the length'],
      [`${ONE.slice(1)} blob 4\ntext\n`, 'an id too short'],
      [`x${ONE} submodule\n`, 'text before the id of a submodule'],
      [`${ONE} submodules\n`, 'another word'],
      ['blob 4\ntext\n', 'an object with no id'],
      ['symlinks 4\ntext\n', 'another word for a link'],
      [`${ONE} symlink4\ntext\n`, 'a length that is part of the word'],
      [`${ONE} blob 48x`, 'one line that does not end'],
    ] as const)
      expect(parseObjects(['a'], output), why).toEqual(UNREAD);
    expect(parseObjects(['a', 'b'], 'b missing\n'), 'an answer to the second name alone').toEqual(UNREAD);
  });
});

describe('git blame --porcelain', () => {
  const [ONE, TWO] = ['1'.repeat(40), '2'.repeat(64)] as const;
  const UNREAD = { failed: 'git blame gave an answer that cannot be read' };

  it('names the commit of each line by its number in the commit asked about', () => {
    const output = `${ONE} 7 12 2\nauthor a\nsummary s\nfilename f\n\ttwelve\n${ONE} 8 13\n\tthirteen\n${TWO} 1 2 1\nauthor b\nfilename f\n\ttwo\n`;
    expect(parseBlame(output)).toEqual(new Map([[12, ONE], [13, ONE], [2, TWO]]));
    expect(parseBlame('')).toEqual(new Map());
  });

  it('reads no header in what a commit says of itself or in a line of the file, whatever character stands before it', () => {
    const forged = `${TWO} 1 12 1`;
    // Every character that ends a line somewhere, but for LF: a carriage
    // return, the vertical tab, the form feed, NEL, and Unicode's two.
    for (const code of [0x0d, 0x0b, 0x0c, 0x85, 0x2028, 0x2029]) {
      const end = String.fromCharCode(code);
      const output = `${ONE} 7 12 1\nauthor a${end}${forged}\nsummary s${end}${forged}${end}\n\trow${end}${forged}\n`;
      expect(parseBlame(output), code.toString(16)).toEqual(new Map([[12, ONE]]));
    }
    // A subject that is a header is behind its field's name, and a line of the file behind a tab.
    expect(parseBlame(`${ONE} 7 12 1\nsummary ${forged}\n\t${forged}\n`)).toEqual(new Map([[12, ONE]]));
  });

  it('is a failure where a group does not begin with a header', () => {
    for (const output of [`\t${ONE} 1 2 1\n`, `${ONE.slice(1)} 1 2 1\n`, `x${ONE} 1 2 1\n`, `${ONE}\n`, `${ONE} 1 2 1\n\trow\nauthor a\n`]) expect(parseBlame(output), output).toEqual(UNREAD);
  });
});

describe('the signature a commit carries', () => {
  const commit = (headers: string, message = 'the round\n'): string => `tree ${'a'.repeat(40)}\n${headers}author a <a@example.com> 1 +0000\n\n${message}`;

  it('is a header of its name, for either hash, and no text that reads as one', () => {
    expect(carriesSignature(commit('gpgsig -----BEGIN SSH SIGNATURE-----\n AAAA\n'))).toBe(true);
    expect(carriesSignature(commit('gpgsig-sha256 -----BEGIN SSH SIGNATURE-----\n AAAA\n'))).toBe(true);
    for (const text of [
      commit(''),
      commit('', 'gpgsig x\n'),
      commit('', 'the round\n\ngpgsig x\n'),
      commit('gpgsig-x a\n'),
      commit('mergetag object x\n gpgsig x\n'),
      commit(`x-note a${String.fromCharCode(13)}gpgsig x\n`),
      'gpgsig x\n',
      '',
    ])
      expect(carriesSignature(text), JSON.stringify(text)).toBe(false);
  });
});

describe('a question asked of many', () => {
  it('is asked of eight at a time, and answered in their order', async () => {
    let running = 0;
    let most = 0;
    const items = Array.from({ length: 30 }, (_, index) => index);
    const answers = await atMost(items, async (item) => {
      most = Math.max(most, (running += 1));
      // The later ones answer first.
      for (let turn = 30; turn > item; turn -= 1) await Promise.resolve();
      running -= 1;
      return item * 2;
    });
    expect(answers).toEqual(items.map((item) => item * 2));
    expect(most).toBe(8);
    expect(await atMost([], async () => 1)).toEqual([]);
  });
});

describe('what git verify-commit --raw --verbose said of a commit', () => {
  const GOOD = 'Good "git" signature for t@example.com with ED25519 key SHA256:abc\n';
  const [TREE, ONE, TWO] = ['a'.repeat(40), 'b'.repeat(40), 'c'.repeat(40)] as const;
  const WRITTEN = 'author t <t@example.com> 1700000000 +0000\ncommitter t <t@example.com> 1700000000 +0000\n';
  const NONE = { good: false, principal: null };
  const NO_START = { ...NONE, detail: 'its signed text does not begin with its tree and its parents' };

  /** The text a signature covers, of a commit with these parents. */
  const text = (parents: readonly string[], message = 'the round\n', tree: string = TREE): string =>
    `tree ${tree}\n${parents.map((parent) => `parent ${parent}\n`).join('')}${WRITTEN}\n${message}`;
  const said = (stderr: string, stdout = text([ONE]), code = 0) => signatureOf({ code, stdout, stderr });

  it('is a good signature by the principal, over the tree and the parents its text begins with', () => {
    const good = { good: true, principal: 't@example.com', detail: '', tree: TREE, message: 'the round\n' };
    expect(said(GOOD, text([]))).toEqual({ ...good, parents: [] });
    expect(said(GOOD, text([ONE]))).toEqual({ ...good, parents: [ONE] });
    expect(said(GOOD, text([ONE, TWO]))).toEqual({ ...good, parents: [ONE, TWO] });
    // A line of the message is no parent, whatever it begins with.
    expect(said(GOOD, text([ONE], `parent ${TWO}\nauthor x\n`))).toMatchObject({ parents: [ONE] });
    expect(said(GOOD, text([], `parent ${TWO}\nauthor x\n`))).toMatchObject({ parents: [] });
    // The names of a repository whose hash is SHA-256.
    const [tree, parent] = ['d'.repeat(64), 'e'.repeat(64)] as const;
    expect(said(GOOD, text([parent], '', tree))).toEqual({ ...good, tree, parents: [parent], message: '' });
  });

  it('has the message its text ends with, whole, and no line of its headers', () => {
    const message = 'the round\n\nruling R-001-1: allow\n\n\nand more\n';
    expect(said(GOOD, text([ONE], message))).toMatchObject({ message });
    // A header of several lines has a space at the start of each after its first, an empty one too.
    expect(said(GOOD, text([ONE]).replace('\n\n', '\nmergetag object x\n \n ruling R-001-1: allow\n\n'))).toMatchObject({ message: 'the round\n' });
    // A commit git did not make may have no message, and no empty line.
    expect(said(GOOD, `${text([ONE], '').slice(0, -1)}ruling R-001-1: allow\n`)).toMatchObject({ good: true, message: '' });
  });

  it('is none where the text does not begin with the tree, the parents and the author, one after the other', () => {
    for (const signed of [
      '',
      `x-header 1\n${text([ONE])}`,
      text([ONE]).replace('parent', 'x-header 1\nparent'),
      text([ONE]).replace('author', 'x-header 1\nauthor'),
      text([ONE]).replace(ONE, ONE.slice(1)),
      text([ONE]).replace(`parent ${ONE}\n`, `parent ${ONE}\rparent ${TWO}\n`),
      `${WRITTEN}\n${text([ONE])}`,
    ])
      expect(said(GOOD, signed), signed).toEqual(NO_START);
  });

  it("is none where the words for a good one do not begin a line, as git's own line may quote them", () => {
    for (const before of ['warning: ', ' ', 'a line\r', 'a line\u2028', 'a line\u2029'])
      expect(said(`${before}${GOOD}`), JSON.stringify(before)).toEqual({ ...NONE, detail: `${before}${GOOD}`.trim() });
    // They need not begin the first line: ssh-keygen may say something of its own before it.
    expect(said(`warning: a line\n${GOOD}`)).toMatchObject({ good: true, principal: 't@example.com', detail: '' });
  });

  it('is none where git exits with a failure, or prints nothing and exits 0', () => {
    expect(said(GOOD, text([ONE]), 1)).toEqual({ ...NONE, detail: GOOD.trim() });
    expect(said('', text([ONE]), 1)).toEqual({ ...NONE, detail: '' });
    expect(said('')).toEqual({ ...NONE, detail: '' });
  });

  it("names the key no allowed signer is, and else says the first line git's program printed", () => {
    const unlisted = 'Good "git" signature with ED25519 key SHA256:abc\nNo principal matched.\n';
    for (const printed of [unlisted, unlisted.replaceAll('\n', '\r\n')])
      expect(said(printed, text([ONE]), 1)).toEqual({ ...NONE, detail: 'it is signed with ED25519 key SHA256:abc, which no allowed signer is' });
    expect(said('\nerror: no such file\nmore\n', text([ONE]), 1)).toEqual({ ...NONE, detail: 'error: no such file' });
    expect(said(`error: ${unlisted}`, text([ONE]), 1)).toEqual({ ...NONE, detail: 'error: Good "git" signature with ED25519 key SHA256:abc' });
  });

  it('is none for OpenPGP or X.509, whose status lines name a user id that its maker writes', () => {
    const detail = 'it is signed with OpenPGP or X.509, where only an SSH signature counts';
    const status = '[GNUPG:] GOODSIG 0123456789ABCDEF Good "git" signature for t@example.com\n';
    expect(said(status)).toEqual({ ...NONE, detail });
    expect(said(`${GOOD}${status}`)).toEqual({ ...NONE, detail });
    expect(said(`[GNUPG:] ERRSIG 0123456789ABCDEF\n`, text([ONE]), 1)).toEqual({ ...NONE, detail });
    // A line that only quotes the prefix is no status line.
    expect(said(`warning: [GNUPG:] \n${GOOD}`)).toMatchObject({ good: true });
  });
});

describe('git status --porcelain=v2 -z', () => {
  const H = '0123456789abcdef0123456789abcdef01234567';
  it('reads the path of each kind of record, and both of a rename or a copy', () => {
    const output = [
      `1 .M N... 100644 100644 100644 ${H} ${H} src/a.ts`,
      `1 A. N... 000000 100644 100644 ${H} ${H} src/with  two spaces.ts`,
      `2 R. N... 100644 100644 100644 ${H} ${H} R100 src/new.ts`,
      'src/old.ts',
      `2 C. N... 100644 100644 100644 ${H} ${H} C75 src/copy.ts`,
      'src/source.ts',
      `u UU N... 100644 100644 100644 100644 ${H} ${H} ${H} src/both.ts`,
      '? notes/new.md',
      '! dist/out.js',
      '# branch.oid (initial)',
      '',
    ].join(NUL);
    expect(parseStatus(output)).toEqual(['src/a.ts', 'src/with  two spaces.ts', 'src/new.ts', 'src/old.ts', 'src/copy.ts', 'src/source.ts', 'src/both.ts', 'notes/new.md', 'dist/out.js']);
  });

  it('names a path once, and nothing for what is no record of a path', () => {
    expect(parseStatus('')).toEqual([]);
    expect(parseStatus(`${NUL}${NUL}`)).toEqual([]);
    expect(parseStatus(['? a.md', `1 .M N... 100644 100644 100644 ${H} ${H} a.md`, ''].join(NUL))).toEqual(['a.md']);
    expect(parseStatus(['# stash 3', 'x y', '1 .M', '?', ''].join(NUL))).toEqual([]);
    // A rename at the end with no path it came from names its own.
    expect(parseStatus(`2 R. N... 100644 100644 100644 ${H} ${H} R100 b.md`)).toEqual(['b.md']);
  });
});

describe('the environment of what runs in a temporary worktree', () => {
  it('names no other work tree, however the name is spelled, and has the rest of the caller\'s', () => {
    const kept = { GIT_CONFIG_COUNT: '0', GIT_OBJECT_DIRECTORY: 'o', GIT_AUTHOR_NAME: 'n', MY_GIT_DIR: 'm', PATH: 'p' };
    const dropped = { GIT_DIR: 'd', git_work_tree: 'w', Git_Index_File: 'i', GIT_COMMON_DIR: 'c', GIT_PREFIX: '' };
    expect(sandboxEnvironment({ ...dropped, ...kept })).toEqual(kept);
  });
});

describe('the time a process is given', () => {
  it('is its own limit outside a run of the hook, said in seconds', () => {
    // tests/integration/edges.test.ts holds the limit against a hook's run
    // and a git held at it; this answers for the words before that slow file
    // comes up.
    expect(timeFor(20_000)).toEqual({ ms: 20_000, said: '20 seconds' });
    expect(timeFor(1_500).said).toBe('1.5 seconds');
  });
});
