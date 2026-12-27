/** How spec-brief is asked for the briefs of a work tree and of a temporary one, and what is said where it lists none (src/siblings.ts). */

import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { parseConfig } from '../../src/config.js';
import { withBudget } from '../../src/git.js';
import { createSiblings, SiblingError, type Siblings } from '../../src/siblings.js';
import { cleanup, temp, write } from './helpers.js';

afterAll(cleanup);

/** A work tree whose spec-brief lists nothing, and says on stderr whether it was kept from a configuration above. */
function asking(files: Readonly<Record<string, string>> = {}): { readonly root: string; readonly siblings: Siblings } {
  const root = temp();
  const script = join(temp(), 'spec-brief.mjs');
  write(join(script, '..'), 'spec-brief.mjs', "console.error(process.argv.includes('--no-config') ? 'asked for no configuration' : 'asked for its own');\nprocess.exit(2);\n");
  for (const [name, text] of Object.entries(files)) write(root, name, text);
  return { root, siblings: createSiblings(root, parseConfig({ tools: { 'spec-brief': ['node', script] } })) };
}

const FAILED = 'spec-brief could not list the briefs: ';

describe('spec-brief', () => {
  it.each(['.spec-brief.json', 'spec-brief.json'])('reads the configuration at the top of the work tree, by the name %s', async (name) => {
    await expect(asking({ [name]: '{}' }).siblings.briefs()).rejects.toThrow(new SiblingError(`${FAILED}asked for its own`));
  });

  it('reads none where the top has none, and one above is named, which is not read', async () => {
    const above = temp();
    const { siblings } = asking();
    await expect(siblings.briefs()).rejects.toThrow(new SiblingError(`${FAILED}asked for no configuration`));
    write(above, 'spec-brief.json', '{}');
    write(above, 'tree/a.txt', 'a\n');
    const script = join(temp(), 'spec-brief.mjs');
    write(join(script, '..'), 'spec-brief.mjs', "console.error('no brief');\nprocess.exit(2);\n");
    const below = createSiblings(join(above, 'tree'), parseConfig({ tools: { 'spec-brief': ['node', script] } }));
    await expect(below.briefs()).rejects.toThrow(new SiblingError(`${FAILED}no brief; ${join(above, 'spec-brief.json')} is above the work tree and is not read: move it to the top of the work tree`));
  });

  it('is told of in its own words alone where it cannot list those of a temporary work tree, and by its name where no time is left to ask it', async () => {
    const { siblings } = asking();
    const directory = temp();
    await expect(siblings.briefsIn(directory)).rejects.toThrow(new SiblingError(`${FAILED}asked for no configuration`));
    write(directory, '.spec-brief.json', '{}');
    await expect(siblings.briefsIn(directory)).rejects.toThrow(new SiblingError(`${FAILED}asked for its own`));
    await expect(withBudget(0, () => siblings.briefsIn(directory))).rejects.toThrow(/^spec-brief was not started: /);
  });
});
