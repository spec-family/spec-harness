/**
 * A directory that the system has under two names, neither a link to the
 * other, as one that is mounted twice (src/marks.ts). A test cannot mount
 * one, so a link stands in for the second name, and its spelling is given
 * as the real one.
 */

import { mkdirSync, statSync, symlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { afterAll, expect, it, vi } from 'vitest';

import { realSpelling } from '../../src/fs.js';
import { sameDirectory } from '../../src/marks.js';
import { cleanup, temp } from './helpers.js';

vi.mock('../../src/fs.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/fs.js')>();
  return { ...actual, realSpelling: (path: string) => (path.endsWith('mounted') ? resolve(path) : actual.realSpelling(path)) };
});

afterAll(cleanup);

it('is one directory, and no other is it', () => {
  const root = temp();
  const [one, other, mounted] = ['one', 'other', 'mounted'].map((name) => join(root, name)) as [string, string, string];
  mkdirSync(one);
  mkdirSync(other);
  symlinkSync(one, mounted, 'junction');
  expect(realSpelling(mounted)).not.toBe(realSpelling(one));
  expect(sameDirectory(mounted, one)).toBe(true);
  expect(sameDirectory(one, mounted)).toBe(true);
  expect(sameDirectory(mounted, other)).toBe(false);
});

it.skipIf(process.platform !== 'linux')('is not one of another filesystem that has its number', () => {
  expect(statSync('/proc').ino).toBe(statSync('/sys').ino);
  expect(sameDirectory('/proc', '/sys')).toBe(false);
});
