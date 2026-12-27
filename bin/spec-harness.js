#!/usr/bin/env node
/**
 * Thin launcher. All logic lives in dist/, so the published binary stays a
 * short shim that is trivially auditable: dist/cli.js is the command line, and
 * dist/limit.js has it decide for an agent's hook in a process of its own,
 * bin/decide.js, which this one holds to a limit.
 */

import { fileURLToPath } from 'node:url';

// main answers the errors it awaits with exit 2. What nothing awaits - a
// stream's error, a timer's, a promise nobody holds - Node ends with exit 1,
// which a script reads as a refusal or a finding: the same answer for those.
//
// A reader that closed stdout, as `| head` does, is no defect, and it arrives
// here, as the stream's error: one line, with no stack to send a person
// looking for a bug. The code alone names it, since stdout and stderr are the
// only pipes the harness writes to, and a line about a closed stderr reaches
// nobody.
process.on('uncaughtException', (error) => {
  const said = error?.code === 'EPIPE' ? 'stdout was closed before all of the output was written' : `unexpected error: ${error?.stack ?? error}`;
  process.stderr.write(`spec-harness: ${said}\n`);
  process.exit(2);
});

// A module of the build that is not there, whichever asked for it.
const missing = (error) => {
  if (error?.code === 'ERR_MODULE_NOT_FOUND' && String(error.message).includes('dist')) {
    process.stderr.write('spec-harness: build output is missing; run "npm run build" first, or install the published package.\n');
    process.exit(2);
  }
  throw error;
};
const load = (module) => import(new URL(`../dist/${module}`, import.meta.url).href).catch(missing);

const argv = process.argv.slice(2);
const { hookOwner, underLimit } = await load('limit.js');
const owner = await hookOwner(argv).catch(missing);
process.exitCode = owner === null ? await (await load('cli.js')).main(argv) : await underLimit(owner, argv, fileURLToPath(new URL('decide.js', import.meta.url)), process);
