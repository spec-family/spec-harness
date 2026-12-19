import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { ATTRIBUTE_RE, DIRECTIVE_RE, DIRECTIVE_SHAPE_RE } from '../src/reader.js';

/**
 * The harness finds the `@assert` openings of a brief with copies of
 * spec-guard's own patterns, so that it counts the openings spec-guard reads.
 * It runs spec-guard through its command line alone (ADR-0002), and spec-guard
 * exports none of them, so this reads them from the text of the spec-guard
 * installed beside the suite: the version package.json asks for, and in CI's
 * run at the minimums, the oldest the harness runs.
 */

const PARSER = join(fileURLToPath(new URL('..', import.meta.url)), 'node_modules', '@spec-family', 'spec-guard', 'dist', 'parser.js');

function installed(name: string): { source: string; flags: string } {
  const written = new RegExp(String.raw`^const ${name} =\s*/(.+)/([a-z]*);$`, 'm').exec(readFileSync(PARSER, 'utf8'));
  expect(written, `${name} in ${PARSER}`).not.toBeNull();
  const pattern = new RegExp(written![1]!, written![2]);
  return { source: pattern.source, flags: pattern.flags };
}

describe("spec-guard's patterns", () => {
  it('are the ones the harness copied, each with its flags', () => {
    const copies = { DIRECTIVE_RE, DIRECTIVE_SHAPE_RE, ATTRIBUTE_RE };
    for (const [name, copy] of Object.entries(copies)) expect({ source: copy.source, flags: copy.flags }, name).toEqual(installed(name));
  });
});
