/**
 * The release's CI: main's run of `ci.yml` for the commit a tag publishes,
 * read and not run again (ADR-0011, amended 2026-12-06), and the
 * concurrency that leaves every commit on main a run to read.
 *
 * This file reads the workflows and runs the job's step in bash, so it is
 * not in the unit suite. It reaches nothing under src/.
 */

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { PREFIX } from './temporary.js';
import { stepsOf, under, written } from './workflows.js';

const ROOT = join(import.meta.dirname, '..');
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8');

describe("the release's CI", () => {
  const release = under(written(read('.github/workflows/release.yml')), 'jobs');
  const ci = written(read('.github/workflows/ci.yml'));

  it("is main's run of the commit it publishes, read and not run again", () => {
    const job = under(release, 'ci');
    expect(job.filter((line) => line.startsWith('uses:'))).toEqual([]);
    expect(under(job, 'permissions')).toEqual(['actions: read']);
    const [step] = stepsOf(job);
    expect(step?.some((line) => line.includes('actions/workflows/ci.yml/runs?head_sha=$GITHUB_SHA'))).toBe(true);
    // Main's push run of the commit, and no other: not a run by hand, not the newest.
    expect(step?.some((line) => line.includes(`select(.event == "push" and .head_branch == "main")`))).toBe(true);
    expect(step?.join(' ')).not.toContain('workflow_dispatch');
    // It checks nothing out.
    expect(job.join('\n')).not.toContain('actions/checkout');
    expect(under(release, 'pack')[0]).toBe('needs: [ci, sweep]');
  });

  // The step is run where the workflow runs it, on Linux and in its bash,
  // with jq; elsewhere bash is another bash, or there is none.
  it.runIf(process.platform === 'linux')('waits ten minutes for a run that is not there yet, and fails at once on one that ended otherwise', () => {
    const step = stepsOf(under(release, 'ci'))[0] ?? [];
    const script = step
      .slice(step.indexOf('run: |') + 1)
      .map((line) => line.slice(2))
      .join('\n');
    expect(script).toContain('gh api ');
    const run = (status: string, conclusion: string | null): string => JSON.stringify({ event: 'push', head_branch: 'main', status, conclusion, html_url: `u-${conclusion ?? status}` });
    /** The step, with gh answering each call with the next of `answers` (the last again past the end), and sleep saying how long. */
    const outcome = (answers: string[]): { status: number | null; slept: number[]; said: string } => {
      const dir = mkdtempSync(join(tmpdir(), PREFIX));
      try {
        answers.forEach((answer, i) => writeFileSync(join(dir, String(i)), answer));
        const driver = [
          `gh() { n=$(cat "$DIR/n" 2>/dev/null || echo 0); echo $((n + 1)) > "$DIR/n"; if [ "$n" -ge ${answers.length} ]; then n=${answers.length - 1}; fi; cat "$DIR/$n"; }`,
          'sleep() { echo "slept $1"; }',
          'export GITHUB_STEP_SUMMARY="$DIR/summary" GITHUB_SHA=abc GITHUB_REPOSITORY=o/r',
          'set -e',
          script,
        ].join('\n');
        const bash = spawnSync('bash', ['-c', driver], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '', DIR: dir } });
        const slept = (bash.stdout ?? '').split('\n').flatMap((line) => (/^slept (\d+)$/.exec(line) === null ? [] : [Number(line.slice(6))]));
        return { status: bash.status, slept, said: bash.stdout ?? '' };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };
    // Not listed yet, then running, then passed.
    const late = outcome(['[]', '[]', `[${run('in_progress', null)}]`, `[${run('completed', 'success')}]`]);
    expect([late.status, late.slept]).toEqual([0, [30, 30, 60]]);
    // Never there: twenty waits of thirty seconds, then the failure that says so.
    const never = outcome(['[]']);
    expect(never.status).toBe(1);
    expect(never.slept).toEqual(Array.from({ length: 20 }, () => 30));
    expect(never.said).toContain('there is no push run of it on main, ten minutes on');
    // Cancelled or failed: at once, and the run named.
    for (const ended of ['cancelled', 'failure']) {
      const at = outcome([`[${run('completed', ended)}]`]);
      expect([at.status, at.slept], ended).toEqual([1, []]);
      expect(at.said, ended).toContain(`push ${ended} u-${ended}`);
    }
  });

  it('has a run of every commit on main to read: no push there ends the run of the one before, and nothing calls CI', () => {
    expect(under(ci, 'on')).toEqual(['push:', '  branches: [main]', 'pull_request:', 'workflow_dispatch:']);
    expect(under(ci, 'concurrency')).toEqual(['group: ci-${{ github.event.pull_request.number || github.sha }}', "cancel-in-progress: ${{ github.event_name == 'pull_request' }}"]);
    // A pull request still runs three of the twelve legs, and a push to main all twelve.
    expect(under(under(ci, 'jobs'), 'test').join('\n')).toContain("exclude: ${{ fromJSON(github.event_name == 'pull_request' && ");
  });
});
