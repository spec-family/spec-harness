/**
 * The process that decides for an agent's hook, which bin/spec-harness.js
 * starts, holds to a limit and answers for where it gives no answer
 * (src/limit.ts). It is told of on its fourth descriptor, so it is no command
 * of its own: without one it ends in an error.
 */

import { writeSync } from 'node:fs';

const tell = (line) => writeSync(3, line);

const { decide, failure } = await import('../dist/limit.js');

// An error nothing awaits, as a stream's or a timer's, is an end without an
// answer, and bin/spec-harness.js answers with what it says.
process.on('uncaughtException', (error) => {
  tell(failure(error));
  process.exit(2);
});

process.exitCode = await decide(process.argv.slice(2), { stdout: process.stdout, stderr: process.stderr, cwd: process.cwd(), env: process.env }, tell);
