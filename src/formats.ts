/**
 * Findings in the formats a forge reads beside a change: GitLab Code Quality,
 * SARIF 2.1.0 and GitHub workflow commands (spec-core ADR-0005).
 *
 * The shapes are the family's, written by spec-core's `report` since
 * 2026-12-06: spec-brief's severities and its hint in the text, spec-guard's
 * fingerprint of a finding's identity. Pure: the command prints what these
 * return.
 */

import { createHash } from 'node:crypto';

import { RULES } from './audit.js';
import type { Finding } from './types.js';
import { findingText, type FingerprintEncoding, fingerprintKeys, githubCommand, gitlabIssues, gitlabSeverity, sarifLog } from './vendor/spec-core/report/index.js';

/** The formats that place findings, which `audit` and `premises` print. */
export type FindingFormat = 'gitlab' | 'sarif' | 'github';

export const FINDING_FORMATS: readonly FindingFormat[] = ['gitlab', 'sarif', 'github'];

export interface FormatOptions {
  /** Where a finding with no file of its own is placed: the brief the command is about. */
  readonly file: string;
  /** This tool's version, which SARIF names. */
  readonly version: string;
  /** What the run measured, which SARIF carries as a note beside its results. */
  readonly summary?: string | undefined;
}

interface Placed {
  readonly finding: Finding;
  readonly file: string;
  readonly line: number;
}

/** Each finding with its place: a finding about a whole brief is placed on the brief's first line. */
function place(findings: readonly Finding[], fallback: string): Placed[] {
  return findings.map((finding) => ({ finding, file: finding.file ?? fallback, line: Math.max(finding.line ?? 1, 1) }));
}

/**
 * A finding's fingerprint, the SHA-256 of its identity - its rule, its file
 * and its subject - and never of its message, hint or line: GitLab tells a
 * new finding from one it has seen by it, so a reworded message or a line
 * added above must not read as one problem fixed and another found. Two
 * findings with one identity are told apart by the order they come in, the
 * parts joined by U+0000 as spec-guard joins them (spec-core's `nul`).
 */
// spec-core writes every encoding but "json" as "nul", so the mutant that
// empties this name writes the same keys: equivalent.
const ENCODING: FingerprintEncoding = 'nul';

function sha256(key: string): string {
  return createHash('sha256').update(key).digest('hex');
}

function identity({ finding, file }: Placed): string[] {
  return [finding.rule, file, finding.subject ?? ''];
}

/**
 * The message and the next action, which every format carries (spec-core
 * ADR-0005). A message a sibling ended with a full stop keeps one.
 */
function text(finding: Finding): string {
  return findingText(finding.message, finding.hint);
}

/** GitLab Code Quality: a JSON array of issues, which a merge request shows beside the lines they are on. */
export function formatGitlab(findings: readonly Finding[], options: FormatOptions): string {
  const issues = gitlabIssues(
    place(findings, options.file).map((placed) => ({
      rule: placed.finding.rule,
      severity: gitlabSeverity(placed.finding.severity),
      text: text(placed.finding),
      file: placed.file,
      line: placed.line,
      identity: identity(placed),
    })),
    sha256,
    ENCODING,
  );
  return `${JSON.stringify(issues, null, 2)}\n`;
}

/** How SARIF describes a rule: the audit's own words, or the archive rule spec-brief gave. */
function describeRule(id: string): string {
  if (id.startsWith('archive/')) return `A reason spec-brief's archive gives: ${id.slice('archive/'.length)}.`;
  // Its own rules only: a finding a caller made may name any rule, and every
  // object answers to `constructor`, which is no sentence.
  return Object.hasOwn(RULES, id) ? (RULES[id] as string) : id;
}

/**
 * SARIF 2.1.0, for code scanning. What the run measured is a note in the
 * invocation, SARIF's place for what happened in a run that is not a finding,
 * so a page with no result still says what was checked.
 */
export function formatSarif(findings: readonly Finding[], options: FormatOptions): string {
  const placed = place(findings, options.file);
  const keys = fingerprintKeys(placed.map(identity), ENCODING);
  const log = sarifLog({
    name: 'spec-harness',
    version: options.version,
    informationUri: 'https://github.com/spec-family/spec-harness',
    rules: [...new Set(findings.map((finding) => finding.rule))].sort().map((id) => ({ id, text: describeRule(id) })),
    results: placed.map(({ finding, file, line }, index) => ({
      rule: finding.rule,
      level: finding.severity,
      text: text(finding),
      file,
      region: { line },
      fingerprints: { specHarnessFinding: sha256(keys[index]!) },
    })),
    sourceRoot: true,
    notes: options.summary === undefined ? [] : [options.summary],
  });
  return `${JSON.stringify(log, null, 2)}\n`;
}

/** GitHub Actions workflow commands, one line each, which a job's log turns into annotations on the diff. */
export function formatGithub(findings: readonly Finding[], options: FormatOptions): string {
  return place(findings, options.file)
    .map(({ finding, file, line }) => githubCommand({ level: finding.severity, file, line, title: `spec-harness ${finding.rule}`, text: text(finding) }))
    .join('');
}

export function formatFindings(format: FindingFormat, findings: readonly Finding[], options: FormatOptions): string {
  switch (format) {
    case 'gitlab':
      return formatGitlab(findings, options);
    case 'sarif':
      return formatSarif(findings, options);
    case 'github':
      return formatGithub(findings, options);
  }
}
