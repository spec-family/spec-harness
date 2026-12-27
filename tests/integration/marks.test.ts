import { mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, parse } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { isRecorded, markedTop, marksFrom, recordedTrees, sameDirectory, setUpAt } from '../../src/marks.js';
import { cleanup, temp } from './helpers.js';

afterAll(cleanup);

/** A directory of the test's own, with the directories and files given: a path that ends in `/` is a directory, and a file holds its text. */
function tree(entries: Readonly<Record<string, string>> = {}): string {
  const root = realpathSync.native(temp());
  for (const [path, text] of Object.entries(entries)) {
    const full = join(root, ...path.split('/'));
    if (path.endsWith('/')) mkdirSync(full, { recursive: true });
    else {
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, text);
    }
  }
  return root;
}

const NOWHERE = join(temp(), 'nowhere');
/** The script and the home directory of a run that has nothing to do with the directories a test makes. */
const at = (directory: string, script = join(NOWHERE, 'cli.js'), home = NOWHERE): string | null => setUpAt(directory, script, home);

describe('sameDirectory', () => {
  it('knows a directory by its spelling and by the filesystem, and no two apart', () => {
    const root = tree({ 'a/': '', 'b/': '' });
    symlinkSync(join(root, 'a'), join(root, 'link'), 'junction');
    expect(sameDirectory(join(root, 'a'), join(root, 'a'))).toBe(true);
    expect(sameDirectory(join(root, 'a'), join(root, 'link'))).toBe(true);
    expect(sameDirectory(join(root, 'a'), join(root, 'b'))).toBe(false);
    // One that is not there is itself, and no other.
    expect(sameDirectory(join(root, 'gone'), join(root, 'gone'))).toBe(true);
    expect(sameDirectory(join(root, 'gone'), join(root, 'a'))).toBe(false);
  });

  it.skipIf(process.platform !== 'win32')('knows a drive by its share on this machine', () => {
    const root = tree({ 'a/': '', 'b/': '' });
    const share = `\\\\localhost\\${root.replace(':', '$')}`;
    expect(sameDirectory(share, root)).toBe(true);
    expect(sameDirectory(join(share, 'a'), join(root, 'b'))).toBe(false);
  });
});

describe('markedTop', () => {
  it('is the nearest directory with a .git of any kind, or with the configuration', () => {
    const root = tree({ '.git/': '', 'file/.git': '', 'file/a/': '', 'configured/.spec-harness.json': '{}', 'configured/a/b/': '', 'plain/a/': '', 'link/': '' });
    symlinkSync(join(root, 'gone'), join(root, 'link', '.git'), 'junction');
    expect(markedTop(join(root, 'plain', 'a'))).toBe(root);
    expect(markedTop(root)).toBe(root);
    expect(markedTop(join(root, 'file', 'a'))).toBe(join(root, 'file'));
    expect(markedTop(join(root, 'configured', 'a', 'b'))).toBe(join(root, 'configured'));
    expect(markedTop(join(root, 'link'))).toBe(join(root, 'link'));
  });

  it('is the first of every mark there is up to the top of the filesystem, each with whether the configuration alone makes it one', () => {
    const root = tree({ '.git/': '', '.spec-harness.json': '{}', 'a/.spec-harness.json': '{}', 'a/b/c/': '', 'a/b/.git': '' });
    expect([...marksFrom(join(root, 'a', 'b', 'c'))].slice(0, 3)).toEqual([
      { top: join(root, 'a', 'b'), byFileAlone: false },
      { top: join(root, 'a'), byFileAlone: true },
      { top: root, byFileAlone: false },
    ]);
  });

  it('is none where nothing up to the top of the filesystem has one', () => {
    expect(markedTop(parse(tree()).root)).toBeNull();
  });
});

describe('setUpAt', () => {
  it('is where the configuration or an install of the harness or of spec-brief stands, there or above', () => {
    const root = tree({
      'configured/.spec-harness.json': '',
      'configured/a/b/': '',
      'harness/node_modules/@spec-family/spec-harness/': '',
      'brief/node_modules/@spec-family/spec-brief/': '',
      'guard/node_modules/@spec-family/spec-guard/': '',
      'graph/node_modules/@spec-family/spec-graph/': '',
      'other/node_modules/spec-harness/': '',
    });
    expect(at(join(root, 'configured', 'a', 'b'))).toBe(join(root, 'configured'));
    expect(at(join(root, 'harness'))).toBe(join(root, 'harness'));
    expect(at(join(root, 'brief'))).toBe(join(root, 'brief'));
    for (const name of ['guard', 'graph', 'other']) expect(at(join(root, name)), name).toBeNull();
  });

  it('is where the script that runs is installed, whatever its package is called', () => {
    const root = tree({ 'node_modules/.store/harness/dist/cli.js': '', 'node_modules_old/cli.js': '', 'a/': '' });
    expect(at(join(root, 'a'), join(root, 'node_modules', '.store', 'harness', 'dist', 'cli.js'))).toBe(root);
    expect(at(join(root, 'a'), join(root, 'node_modules_old', 'cli.js'))).toBeNull();
  });

  it('is not a home directory or above it, unless the home is a repository or is where the question is asked from', () => {
    const root = tree({ '.spec-harness.json': '', 'home/a/b/': '', 'home/.spec-harness.json': '', 'homes/a/': '' });
    const home = join(root, 'home');
    expect(at(join(home, 'a', 'b'), undefined, home)).toBeNull();
    expect(at(home, undefined, home)).toBe(home);
    // The one home alone: a directory whose name starts as its own does is another.
    expect(at(join(root, 'homes', 'a'), undefined, home)).toBeNull();
    expect(at(join(root, 'homes', 'a'), undefined, join(root, 'other', 'home'))).toBeNull();
    // So is one whose name begins the home's own.
    const beside = tree({ 'ho/.spec-harness.json': '', 'ho/a/': '', 'home/': '' });
    expect(at(join(beside, 'ho', 'a'), undefined, join(beside, 'home'))).toBe(join(beside, 'ho'));
    mkdirSync(join(home, '.git'));
    expect(at(join(home, 'a', 'b'), undefined, home)).toBe(home);
    rmSync(join(home, '.spec-harness.json'));
    // Above a home that is a repository, nothing is read either.
    expect(at(join(home, 'a', 'b'), undefined, home)).toBeNull();
  });

  it('is read above a directory beside the home, and up to the top of the filesystem', () => {
    const root = tree({ 'work/.spec-harness.json': '', 'work/a/': '', 'home/': '' });
    expect(at(join(root, 'work', 'a'), undefined, join(root, 'home'))).toBe(join(root, 'work'));
    expect(at(join(root, 'home'), undefined, join(root, 'work'))).toBeNull();
  });

  it('is the main work tree a .git file on the way leads to, where the harness is set up there', () => {
    const root = tree({ 'main/.git/worktrees/one/commondir': '../..\n', 'main/node_modules/@spec-family/spec-harness/': '', 'bare/worktrees/two/commondir': '../..\n', 'three/a/': '' });
    for (const [name, git] of [
      ['one', join(root, 'main', '.git', 'worktrees', 'one')],
      ['two', join(root, 'bare', 'worktrees', 'two')],
    ] as const) {
      mkdirSync(join(root, name, 'src'), { recursive: true });
      writeFileSync(join(root, name, '.git'), `gitdir: ${git}\n`);
    }
    expect(at(join(root, 'one', 'src'))).toBe(join(root, 'main'));
    expect(at(join(root, 'one'))).toBe(join(root, 'main'));
    expect(at(join(root, 'two', 'src'))).toBeNull();
    // Where the linked one is set up itself, that is the nearer.
    writeFileSync(join(root, 'one', '.spec-harness.json'), '');
    expect(at(join(root, 'one', 'src'))).toBe(join(root, 'one'));
    writeFileSync(join(root, 'three', '.git'), 'junk');
    expect(at(join(root, 'three', 'a'))).toBeNull();
  });
});

describe('recordedTrees and isRecorded', () => {
  it('reads each linked work tree the repository keeps a record of, absolute or from its own directory', () => {
    const root = tree({ 'p/.git/worktrees/far/': '', 'p/.git/worktrees/near/': '', 'far/': '' });
    const common = join(root, 'p', '.git');
    writeFileSync(join(common, 'worktrees', 'far', 'gitdir'), `${join(root, 'far', '.git')}\n`);
    writeFileSync(join(common, 'worktrees', 'near', 'gitdir'), '../../../near/.git\n');
    expect(recordedTrees(common)).toEqual({ tops: [join(root, 'far'), join(root, 'p', 'near')], unread: false });
    mkdirSync(join(common, 'worktrees', 'lost'));
    expect(recordedTrees(common)).toEqual({ tops: [join(root, 'far'), join(root, 'p', 'near')], unread: true });
  });

  it('has none without a record, and cannot say where the records are no directory', () => {
    const root = tree({ 'none/': '', 'file/worktrees': '' });
    expect(recordedTrees(join(root, 'none'))).toEqual({ tops: [], unread: false });
    expect(recordedTrees(join(root, 'file'))).toEqual({ tops: [], unread: true });
  });

  it('knows a work tree by a record, by being the main one, and by what its own .git names', () => {
    const root = tree({ 'p/.git/worktrees/': '', 'p/clone/.git/': '', 'bare/worktrees/': '', 'junk/.git': 'junk', 'plain/': '' });
    const common = join(root, 'p', '.git');
    const none = { tops: [], unread: false };
    for (const [name, names] of [
      ['same', common],
      ['pruned', join(common, 'worktrees', 'gone')],
      ['sub', join(common, 'modules', 'sub')],
    ] as const) {
      mkdirSync(join(root, name));
      writeFileSync(join(root, name, '.git'), `gitdir: ${names}\n`);
    }
    expect(isRecorded(join(root, 'plain'), common, { tops: [join(root, 'plain')], unread: false })).toBe(true);
    expect(isRecorded(join(root, 'p'), common, none)).toBe(true);
    // The main one by another name of it, and no directory inside it.
    symlinkSync(join(root, 'p'), join(root, 'link'), 'junction');
    expect(isRecorded(join(root, 'link'), common, none)).toBe(true);
    mkdirSync(join(root, 'p', 'src'));
    expect(isRecorded(join(root, 'p', 'src'), common, none)).toBe(false);
    expect(isRecorded(join(root, 'same'), common, none)).toBe(true);
    expect(isRecorded(join(root, 'pruned'), common, none)).toBe(true);
    for (const name of ['sub', 'junk']) expect(isRecorded(join(root, name), common, none), name).toBe(false);
    expect(isRecorded(join(root, 'p', 'clone'), common, none)).toBe(false);
    // A bare repository's name says no main work tree, so a .git that names nothing may be its own.
    expect(isRecorded(join(root, 'junk'), join(root, 'bare'), none)).toBe(true);
  });

  it('takes a record it cannot read for that of a directory whose .git is a file or gone, and of no clone', () => {
    const root = tree({ 'p/.git/': '', 'p/clone/.git/': '', 'p/linked/.git': '', 'p/bare/': '' });
    const lost = { tops: [], unread: true };
    const common = join(root, 'p', '.git');
    expect(isRecorded(join(root, 'p', 'linked'), common, lost)).toBe(true);
    expect(isRecorded(join(root, 'p', 'bare'), common, lost)).toBe(true);
    expect(isRecorded(join(root, 'p', 'clone'), common, lost)).toBe(false);
  });
});
