/**
 * Whose hook a line is where what reads a line whole does not load, as in a
 * broken install (src/limit.ts). The refusal is given in the agent's own
 * form, so the agent has to be known all the same: a hook that ends with an
 * error of its own holds no write of an agent that reads the refusal alone.
 */

import { expect, it, vi } from 'vitest';

import { hookOwner } from '../../src/limit.js';

vi.mock('../../src/workspace.js', () => {
  throw new Error('this module does not load');
});

it.each(['claude', 'codex', 'copilot', 'cursor', 'devin', 'gemini'] as const)('the line init writes for %s is known as its hook though the reader of lines does not load', async (agent) => {
  expect(await hookOwner(['hook', agent])).toBe(agent);
  // Any other line needs the reader, which here is not there.
  await expect(hookOwner(['--brief', '001', 'hook', agent])).rejects.toThrow();
});
