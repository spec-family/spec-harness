/**
 * A git that answers what a test has it say. Git fails where a test cannot
 * lead it on every system, as where it is stopped or runs out of memory
 * between two questions, and what the harness says of the second is a
 * decision all the same. A line the test has no answer to runs the real git.
 *
 * A test file mocks `node:child_process` with {@link withStandIn}, since only
 * the file itself can; the tests' own git is started another way, and is
 * always the real one.
 */

import type * as childProcess from 'node:child_process';

/** What git ends with: exit 0 and nothing said, but for what is given. */
export interface Said {
  readonly code?: number;
  readonly stdout?: string;
  readonly stderr?: string;
}

/** What git says to a line of arguments, given what it reads on its stdin; `undefined` has the real git asked. */
export type Answer = (line: string, input: string) => Said | undefined;

let answer: Answer | null = null;
const lines: string[] = [];

/** What `work` comes to while git answers so, and the lines git was asked. */
export async function whileGitSays<T>(says: Answer, work: () => Promise<T>): Promise<{ readonly result: T; readonly asked: readonly string[] }> {
  answer = says;
  lines.length = 0;
  try {
    return { result: await work(), asked: [...lines] };
  } finally {
    answer = null;
  }
}

type Done = (error: Error | null, stdout: string, stderr: string) => void;

/** `node:child_process`, with an `execFile` that asks the test first for what git says. */
export function withStandIn(actual: typeof childProcess): typeof childProcess {
  const started = actual.execFile as unknown as (file: string, args: readonly string[], options: object, done: Done) => childProcess.ChildProcess;
  const execFile = (file: string, args: readonly string[], options: object, done: Done): unknown => {
    const says = answer;
    if (says === null || file !== 'git') return started(file, args, options, done);
    const line = args.join(' ');
    lines.push(line);
    const run = (input: string | null): void => {
      const said = says(line, input ?? '');
      if (said === undefined) {
        const child = started(file, args, options, done);
        if (input !== null) child.stdin!.end(input);
        return;
      }
      const { code = 0, stdout = '', stderr = '' } = said;
      done(code === 0 ? null : Object.assign(new Error(`git ended with ${code}`), { code }), stdout, stderr);
    };
    // The one command that is given something to read answers once it has it.
    if (args.includes('cat-file')) return { stdin: { on: () => undefined, end: run } };
    process.nextTick(run, null);
    return { stdin: null };
  };
  return { ...actual, execFile } as unknown as typeof childProcess;
}
