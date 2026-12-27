import { describe, expect, it } from 'vitest';

import { DEFAULT_CONFIG } from '../../src/config.js';
import { tools } from '../../src/server.js';
import type { Workspace } from '../../src/workspace.js';

// Declaring the tools reads no work tree: the workspace is asked for only as
// a tool is called, so one that names nothing real declares them as well.
function workspace(): Workspace {
  const siblings: Workspace['siblings'] = {
    root: '/repo',
    locate: () => ({ kind: 'absent', reason: 'not in a unit test' }),
    briefs: async () => [],
    briefsIn: async () => [],
    ask: async () => ({ absent: 'not in a unit test' }),
    keeping: () => siblings,
    configured: () => siblings,
  };
  return { root: '/repo', commonDir: '/repo/.git', config: DEFAULT_CONFIG, siblings, branch: null, cwd: '/repo' };
}

describe('the tools as declared', () => {
  it('take the brief, the base and the directory each as text', () => {
    // The tables these arguments share stand at the module's top, so a
    // mutant of one runs every test file, the quickest first: this file
    // answers for them before the integration tests start a server.
    // tests/integration/mcp.test.ts holds every schema whole.
    const shared = ['brief', 'base', 'directory'];
    const seen = new Set<string>();
    for (const tool of tools(workspace(), {})) {
      const { properties } = tool.descriptor['inputSchema'] as { properties: Record<string, { type: unknown }> };
      for (const name of shared.filter((argument) => argument in properties)) {
        seen.add(name);
        expect(properties[name]?.type, `${tool.descriptor.name}.${name}`).toBe('string');
      }
    }
    expect([...seen].sort()).toEqual(['base', 'brief', 'directory']);
  });
});
