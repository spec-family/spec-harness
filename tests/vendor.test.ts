import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * The vendored spec-core modules are copies, byte for byte, of what spec-core
 * measured (ADR-0010). A file edited here, or one added beside them, is code
 * nobody measured under spec-core's name.
 */

const VENDOR = fileURLToPath(new URL('../src/vendor/spec-core/', import.meta.url));

interface Manifest {
  readonly source: string;
  readonly commit: string | null;
  readonly modules: Readonly<Record<string, { readonly files: Readonly<Record<string, string>> }>>;
}

const manifest = JSON.parse(readFileSync(join(VENDOR, 'VENDOR.json'), 'utf8')) as Manifest;

function listed(module: string): string[] {
  return Object.keys(manifest.modules[module]?.files ?? {}).sort();
}

/** Every file under a directory, as paths relative to it with `/`. */
function filesUnder(directory: string, prefix = ''): string[] {
  return readdirSync(directory).flatMap((name) =>
    statSync(join(directory, name)).isDirectory() ? filesUnder(join(directory, name), `${prefix}${name}/`) : [`${prefix}${name}`],
  );
}

describe('the vendored spec-core', () => {
  it('names where it came from and lists modules', () => {
    expect(manifest.source).toBe('https://github.com/spec-family/spec-core');
    expect(Object.keys(manifest.modules).length).toBeGreaterThan(0);
  });

  it('has every file at the hash the manifest records', () => {
    const mismatched: string[] = [];
    for (const [module, { files }] of Object.entries(manifest.modules)) {
      for (const [file, recorded] of Object.entries(files)) {
        expect(recorded, `${module}/${file}`).toMatch(/^sha256-[0-9a-f]{64}$/);
        const actual = `sha256-${createHash('sha256').update(readFileSync(join(VENDOR, module, file))).digest('hex')}`;
        if (actual !== recorded) mismatched.push(`${module}/${file}`);
      }
    }
    expect(mismatched).toEqual([]);
  });

  it('holds no file in a vendored module that the manifest does not list', () => {
    for (const module of Object.keys(manifest.modules)) {
      expect(filesUnder(join(VENDOR, module)).sort(), module).toEqual(listed(module));
    }
  });

  it('holds no module the manifest does not list, beside its README, the manifest and the licence', () => {
    const entries = readdirSync(VENDOR).sort();
    const directories = entries.filter((name) => statSync(join(VENDOR, name)).isDirectory());
    expect(directories).toEqual(Object.keys(manifest.modules).sort());
    expect(entries.filter((name) => !directories.includes(name))).toEqual(['LICENSE', 'README.md', 'VENDOR.json']);
  });
});

/**
 * The mutation gate's scripts are spec-core's too, copied apart from the
 * sources (spec-core's ADR-0010): a re-vendor of one does not move the other,
 * and nothing of them is built into the package. The workflow that runs them
 * is spec-core's at the same commit, which tests/mutation-gate.test.ts holds.
 */
describe("the vendored mutation gate's scripts", () => {
  const SCRIPTS = fileURLToPath(new URL('../scripts/vendor/spec-core/', import.meta.url));
  const scripts = JSON.parse(readFileSync(join(SCRIPTS, 'VENDOR.json'), 'utf8')) as Manifest;
  const hash = (file: string): string => `sha256-${createHash('sha256').update(readFileSync(file)).digest('hex')}`;

  it('name the commit they were copied from, and hold the one module', () => {
    expect(scripts.source).toBe('https://github.com/spec-family/spec-core');
    expect(scripts.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(Object.keys(scripts.modules)).toEqual(['mutation']);
    expect(readdirSync(SCRIPTS).sort()).toEqual(['LICENSE', 'README.md', 'VENDOR.json', 'mutation']);
  });

  it('are each the file that was copied, and no other', () => {
    const files = scripts.modules['mutation']?.files ?? {};
    expect(Object.keys(files).length).toBeGreaterThan(0);
    expect(Object.entries(files).filter(([name, recorded]) => hash(join(SCRIPTS, 'mutation', name)) !== recorded).map(([name]) => name)).toEqual([]);
    expect(filesUnder(join(SCRIPTS, 'mutation')).sort()).toEqual(Object.keys(files).sort());
  });

  it('are not shipped, and not mutated here', async () => {
    const pkg = JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8')) as { files: string[] };
    expect(pkg.files.filter((entry) => entry.replace(/^\//, '').startsWith('scripts'))).toEqual([]);
    const { default: stryker } = (await import(new URL('../stryker.config.mjs', import.meta.url).href)) as { default: { mutate: string[] } };
    expect(stryker.mutate.every((pattern) => pattern.startsWith('src/') || pattern.startsWith('!src/'))).toBe(true);
  });
});
