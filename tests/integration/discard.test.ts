import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { discard } from '../../src/sandbox.js';

// The codes the next deletions fail with, one each, before the deletion is
// the real one. Windows answers three of them for a directory still held,
// which no Linux runner meets, so each is asked here on every platform.
const failing = vi.hoisted(() => ({ codes: [] as string[] }));

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  const rm: typeof fs.rmSync = (path, options) => {
    const code = failing.codes.shift();
    if (code !== undefined) throw Object.assign(new Error(`${code}: the directory is held`), { code });
    fs.rmSync(path, options);
  };
  return { ...fs, rmSync: rm };
});

const made: string[] = [];

function worktree(): string {
  const directory = mkdtempSync(join(tmpdir(), 'spec-harness-discard-'));
  mkdirSync(join(directory, 'src'));
  writeFileSync(join(directory, 'src', 'a.ts'), 'export {};\n');
  made.push(directory);
  return directory;
}

afterEach(() => {
  failing.codes = [];
  for (const directory of made.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("a worktree's directory discarded", () => {
  it.each(['EBUSY', 'EPERM', 'ENOTEMPTY', 'EACCES'])('is deleted once a hold that answered %s lets go', (code) => {
    const directory = worktree();
    failing.codes = [code];

    expect(discard(directory)).toBeNull();
    expect(existsSync(directory)).toBe(false);
  });

  it('is answered at once where no wait would clear the error: a path no directory can have', () => {
    // A NUL byte is refused before any system call, on every platform.
    const path = `${worktree()}${String.fromCharCode(0)}`;
    const started = performance.now();

    expect((discard(path) as NodeJS.ErrnoException | null)?.code).toBe('ERR_INVALID_ARG_VALUE');
    // Retried, it would be answered after the sandbox's three seconds.
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});
