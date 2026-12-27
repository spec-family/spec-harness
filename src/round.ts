/**
 * A round, measured: the operations the command line and the MCP server
 * share. Each gathers what a pure module needs - from git, the disk and the
 * siblings - and hands it over; the decisions are made in `context.ts`,
 * `audit.ts`, `guard.ts` and `rulings.ts`.
 *
 * The hook loads this module before every write it decides, so what only
 * an audit, a verified ruling or `doctor` runs is imported where it runs:
 * the audit's judgement, which brings the Markdown scanner with it, the
 * hash a copy of the signers is named by, and what asks Claude Code its
 * release.
 */

import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { readdir, readFile, rm } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Foreign } from './answers.js';
import type { AssertionOutcome, AuditInput, AuditReport, BoundContent, ConfigChange, NotRunAssertion, UnreadableAssertion, UnrecordedAssertions } from './audit.js';
import { findActive, SiblingOutputError } from './briefs.js';
import { CONFIG_FILE, configFromText, DEFAULT_CONFIG, measuringConfig, type HarnessConfig } from './config.js';
import { sameId } from './branch.js';
import {
  arrayMatcher,
  enabledPlugin,
  exportedFile,
  handedLines,
  hooksDisabled,
  HOSTED_REGISTRY,
  isStarted,
  loadsEarlierPlugin,
  loadsPlugin,
  MARKETPLACE_REGISTRY,
  matchingUnder,
  patternReader,
  pluginMarketplace,
  onCiRunner,
  PLUGIN_SCRIPT,
  PROJECT_DIR,
  pluginPresence,
  projectScripts,
  type PluginScript,
  PROJECT_SETTINGS,
  readsOnFailure,
  registersServer,
  reportHooks,
  reportsTurns,
  SPEC_BRIEF_CONFIGS,
  startsSessions,
  serverEntry,
  specBriefRefusal,
  unguardedTools,
  wiringState,
  COPILOT_HOOKS_FILE,
  type BaseSource,
  type ClaudeCodeWiring,
  type ClaudeSettings,
  type PatternReader,
  type PluginsRoot,
  type PluginState,
} from './configure.js';
import { readRules, renderContext, type CitedDocument, type ContextPacket, type Rules } from './context.js';
import type { DocumentReader } from './document.js';
import { isDirectory, isFile, localSpelling, reachedBy, readJsonObject, readText, repositoryPath, stateDirectory, writeAtomic } from './fs.js';
import { blobAt, changes, commonDirectory, holdsPath, isShallow, mergeBase, refsNamed, remoteDefault, revision, show, storedBlob } from './git.js';
import { decide, decideWritten, heldForShare, type Decision, type VerifiedRuling } from './guard.js';
import type { OpenRound } from './measure.js';
import { diffManifest, ecosystemOf, readManifestNames, type DependencyChange, type InstallScriptChange } from './manifests.js';
import {
  addRulingRow,
  cell,
  idsOf,
  idsOn,
  isPattern,
  nextId,
  LONGEST,
  readId,
  mayAllow,
  readRulings,
  signersAtBoth,
  renderMemo,
  renderRow,
  type EscalationOption,
  type EscalationRequest,
  type RulingRow,
} from './rulings.js';
import type { BriefRow, Finding } from './types.js';
import { compileGlob, type LiteralReading } from './vendor/spec-core/pattern/index.js';
import { dirname, isRelativeReference, resolveInside, splitReference } from './vendor/spec-core/path/index.js';
import { SiblingError } from './siblings.js';
import { claudeHookLine, elsewhereHookLine, emptyValue, heldHookLine, holderHookLine, isBlank, outsideHookLine, unnamedHookLine, type HookLine } from './usage.js';
import { checkClaudeCode, type ClaudeCodeCheck } from './versions.js';
import { activeBrief, describeActive, guardedTree, namedId, openWorkspace, parseOptions, UnnamedTree, UsageError, type CliIO, type Options, type Workspace } from './workspace.js';

/* -------------------------------------------------------------------- base */

/**
 * Where the harness's own configuration, the base and the allowed-signers
 * file it names, was read for a round: from the commit `--base` names,
 * from the remote's default branch, or, with neither, from the merge base
 * of HEAD and the base the work tree names. The first two are refs the
 * round cannot move from its own branch; the third is a commit before the
 * round's own where the round's history begins at the base, and the
 * round's own commit where it began the base itself (ADR-0006).
 */
export type Anchor = 'flag' | 'remote' | 'merge-base';

/** A base whose commit was read, and what it holds that measures the round. */
export type ResolvedBase = Extract<Base, { readonly kind: 'resolved' }>;

export type Base =
  | {
      readonly kind: 'resolved';
      readonly ref: string;
      readonly source: BaseSource;
      readonly sha: string;
      readonly mergeBase: string;
      readonly head: string;
      readonly anchor: Anchor;
      /** The allowed-signers file, as the configuration the round is measured by names it. */
      readonly signers: string;
      /** The brief's section that holds the rulings, as that configuration names it. */
      readonly section: string;
      /** What the work tree's configuration says other than that one. */
      readonly changes: readonly ConfigChange[];
      /** The configuration the round is measured by (config.ts, measuringConfig). */
      readonly config: HarnessConfig;
    }
  // A base that is not resolved has no anchor, no section and no changes,
  // said in the type so that they are read without a test of the kind
  // first: such a test reads the same either way, and its mutants with it.
  // It has the configuration where the commit that holds it was read and the
  // round's changes could not be, as in a history of its own.
  // `twice` says that the base's name is that of more than one commit, or of
  // a ref that leads to none, which ends an audit whatever it may leave
  // unmeasured: it is no base that CI did not fetch, and a round can push a
  // tag.
  | { readonly kind: 'unresolved'; readonly reason: string; readonly twice?: true | undefined; readonly config?: HarnessConfig; readonly anchor?: never; readonly section?: never; readonly changes?: never };

/** What the work tree's configuration says of the section the rulings stand in, where the base's says another. */
export const movedSection = (base: Base): ConfigChange | undefined => base.changes?.find((change) => change.key === 'rulings.section');

/** Why a base names no commit to measure from; `twice` where that is a name git reads as another ref than one it is the name of, or a ref's that leads to no commit. */
interface Unread {
  readonly reason: string;
  readonly twice?: true;
}

/**
 * Why a name does not say which commit is meant, or `null`: a ref of that
 * very name leads to another commit than the one git read it as. git reads a
 * tag before a branch, and a branch before a remote's (gitrevisions(7)), and
 * whoever may push a tag chooses what it is called; on a file system that
 * ignores case it also reads a ref whose name differs in case. A tag can lead
 * to a file's content or a directory, and then git reads no commit (`sha`
 * is `null`), though a branch has the name too. Where no ref has it, the
 * base was not fetched, which is for the caller to say.
 */
async function readAsAnother(ref: string, sha: string | null, configured: boolean, root: string): Promise<Unread | null> {
  const [tag, theirs] = [`refs/tags/${ref}`, `refs/remotes/origin/${ref}`];
  // mutation-equivalent next-line ArrayDeclaration `[]` -> `["Stryker was here"]`: no ref has a space in its name
  const refs = await refsNamed([ref, `refs/${ref}`, tag, `refs/heads/${ref}`, `refs/remotes/${ref}`, `refs/remotes/${ref}/HEAD`, ...(configured ? [theirs] : [])], root);
  // A name in full is read before every other.
  const whole = refs.filter(({ full }) => full === ref || full === `refs/${ref}`);
  // A branch here can be behind the remote's of its name, and is the one that
  // a configuration names; a tag beside the remote's is not.
  const tagged = refs.some(({ full }) => full === tag);
  const named = whole.length > 0 ? whole : refs.filter(({ full }) => full !== theirs || tagged);
  if (named.every((each) => each.sha === sha)) return null;
  const others = named.map(({ full, sha: at }) => `${full}, ${at.slice(0, 12)}`).join(', and of ');
  if (sha === null) return { reason: `git reads "${ref}" as no commit, and it is the name of ${others}: write in full a ref that leads to a commit`, twice: true };
  return { reason: `git reads "${ref}" as ${sha.slice(0, 12)}, and it is the name of ${others}: write in full the ref that is meant`, twice: true };
}

/** A commit a ref names, as typed; or a branch a configuration names, as the remote's where it names no commit here. */
async function commitOf(ref: string, configured: boolean, root: string): Promise<{ readonly ref: string; readonly sha: string } | Unread> {
  const named = await revision(ref, root);
  const another = await readAsAnother(ref, named, configured, root);
  if (another !== null) return another;
  if (named !== null) return { ref, sha: named };
  // A configured base is a branch's name, and a CI checkout fetches the
  // branch as the remote's alone, origin/main with no main: where the name
  // reads as no commit here, the remote's branch of that name is the base,
  // spelled as git reads it whatever a branch or a tag is called (git.ts,
  // remoteDefault). A base given on the command line is read as typed.
  if (!configured) return { reason: `"${ref}" names no commit` };
  const remote = `remotes/origin/${ref}`;
  const sha = await revision(remote, root);
  return sha === null ? { reason: `"${ref}" names no commit, and neither does ${remote}` } : { ref: remote, sha };
}

/**
 * The harness's configuration as a commit holds it: the defaults where it
 * holds no `.spec-harness.json`, and a refusal in words where what it holds
 * does not load.
 */
async function configAt(sha: string, root: string): Promise<HarnessConfig | { readonly reason: string }> {
  const text = await show(sha, CONFIG_FILE, root);
  if (text === null) return DEFAULT_CONFIG;
  try {
    return configFromText(text);
  } catch (error) {
    // configFromText throws nothing but its own refusal.
    return { reason: (error as Error).message };
  }
}

/** The keys of an object the type names whole. */
const keysOf = <T extends object>(value: T): (keyof T)[] => Object.keys(value) as (keyof T)[];

/**
 * What the round is measured from, and the configuration it is measured
 * by. The work tree's `.spec-harness.json` is the round's to edit, so it
 * does not choose the base, the allowed signers that vouch for the round
 * or the section its rulings stand in (ADR-0006): those are read from the
 * configuration on the commit `--base` names, on the remote's default
 * branch, or at the merge base of HEAD with the base the work tree names,
 * and so is every other key a verdict of the audit reads (config.ts,
 * measuringConfig); and where the work tree says otherwise, that is a
 * change the audit reports.
 */
export async function resolveBase(workspace: Workspace, flag: string | undefined): Promise<Base> {
  const { root } = workspace;
  const unresolved = (reason: string, twice?: true): Base => ({ kind: 'unresolved', reason, twice });
  const named = flag ?? workspace.config.base;
  // None of the three waits on another, so git is asked for them at once,
  // and what fails is said in the order it was before: a base that names
  // no commit before a HEAD that names none.
  const [remote, head, first] = await Promise.all([
    flag === undefined ? remoteDefault(root) : null,
    revision('HEAD', root),
    named === null ? null : commitOf(named, flag === undefined, root),
  ]);
  const noHead = 'HEAD names no commit: nothing is committed on this branch yet';
  let anchor: Anchor;
  let at: string;
  let found: { readonly ref: string; readonly sha: string } | Unread;
  let source: BaseSource;
  let measured: HarnessConfig | { readonly reason: string };
  /** The merge base found on the way, where it is the base's. */
  let common: string | null = null;
  /** The commit the work tree's base names, as it would have been read: `null` where it names none. */
  let own: string | null;
  if (flag !== undefined || remote !== null) {
    anchor = flag === undefined ? 'remote' : 'flag';
    const anchored = flag === undefined ? await commitOf(remote!, false, root) : first!;
    if ('reason' in anchored) return unresolved(anchored.reason, anchored.twice);
    if (head === null) return unresolved(noHead);
    at = flag ?? remote!;
    measured = await configAt(anchored.sha, root);
    if ('reason' in measured) return unresolved(`${CONFIG_FILE} on ${at} does not load, and the round is measured by it: ${measured.reason}`);
    // The commit --base names is the base; on the remote's default branch,
    // the base is what the configuration there names, or that branch.
    const configured = flag === undefined ? measured.base : null;
    source = flag !== undefined ? 'flag' : configured !== null ? 'config' : 'remote';
    found = configured === null ? anchored : await commitOf(configured, true, root);
    // Without --base the first wave read the work tree's base, where it
    // names one.
    own = workspace.config.base === null ? anchored.sha : 'sha' in first! ? first!.sha : null;
  } else {
    if (first === null) return unresolved('no base is named and the remote has no default branch; pass --base <ref> or set "base"');
    if ('reason' in first) return unresolved(first.reason, first.twice);
    if (head === null) return unresolved(noHead);
    anchor = 'merge-base';
    source = 'config';
    const before = await mergeBase(first.sha, head, root);
    if (before === null) return unresolved(`"${first.ref}" and HEAD share no history`);
    at = `the merge base with ${first.ref}, ${before.slice(0, 12)}`;
    measured = await configAt(before, root);
    if ('reason' in measured) return unresolved(`${CONFIG_FILE} at ${at} does not load, and the round is measured by it: ${measured.reason}`);
    // A merge base with no base configured, as before the harness was set
    // up, says nothing of one, and the work tree's stands.
    const stands = measured.base === null || measured.base === named;
    found = stands ? first : await commitOf(measured.base!, true, root);
    if (stands) common = before;
    own = first.sha;
  }
  const config = measuringConfig(workspace.config, measured);
  if ('reason' in found) return { ...unresolved(found.reason, found.twice), config };
  common ??= await mergeBase(found.sha, head, root);
  if (common === null) return { ...unresolved(`"${found.ref}" and HEAD share no history`), config };
  const changes: ConfigChange[] = [];
  // The work tree's base is a change where it names another commit than the
  // base, or none: "main" beside a remote whose default branch is
  // origin/main names what the base is, in other words. Under --base it is
  // not read, and `own` is the commit --base names, so it changes nothing.
  if (own !== found.sha) {
    changes.push({ key: 'base', workTree: workspace.config.base ?? "the remote's default branch", measured: found.ref, at });
  }
  const signers = measured.rulings.allowedSigners;
  if (workspace.config.rulings.allowedSigners !== signers) changes.push({ key: 'rulings.allowedSigners', workTree: workspace.config.rulings.allowedSigners, measured: signers, at });
  // The section is part of what a person signed: a row signed under another
  // heading, as an example or a ruling taken back, was signed as no ruling.
  const section = measured.rulings.section;
  if (workspace.config.rulings.section !== section) changes.push({ key: 'rulings.section', workTree: workspace.config.rulings.section, measured: section, at });
  // Every other key is compared whole, the work tree's own among them, which
  // measuringConfig leaves as they are.
  for (const key of keysOf(config)) {
    if (key === 'base' || key === 'rulings') continue;
    const [workTree, theirs] = [JSON.stringify(workspace.config[key]), JSON.stringify(config[key])];
    if (workTree !== theirs) changes.push({ key, workTree, measured: theirs, at });
  }
  return { kind: 'resolved', ref: found.ref, source, sha: found.sha, mergeBase: common, head, anchor, signers, section, changes, config };
}

/* ----------------------------------------------------------------- rulings */

export interface RulingCheck {
  readonly rows: readonly RulingRow[];
  readonly verified: readonly VerifiedRuling[];
  readonly unverified: readonly { readonly id: string; readonly reason: string }[];
  readonly problems: readonly Finding[];
  /** Of the unverified, those whose id names another brief, which no signature makes count, with the line of each. */
  readonly foreign: Allowing['foreign'];
}

/** A brief whose rulings are read: its file, and its id, `null` where spec-brief can read none. */
export type RuledBrief = Pick<BriefRow, 'file'> & { readonly id: string | null };

/** The rows that allow something, apart by what their id says before git is asked of any. */
interface Allowing {
  /** Those whose id may be this brief's, which a signed commit can verify. */
  readonly own: readonly RulingRow[];
  /** Those whose id names another brief: no signature makes one count. */
  readonly foreign: readonly { readonly id: string; readonly line: number; readonly reason: string }[];
}

/**
 * Asked of the brief on disk alone: a row counts only where HEAD and the
 * signed commit hold it with the id it has here.
 */
function allowing(rows: readonly RulingRow[], brief: RuledBrief, text: string): Allowing {
  const allows = rows.filter((row) => row.decision === 'allow');
  const isOwn = idsOf(brief.id);
  const own = allows.filter((row) => isOwn(row.id));
  if (own.length === allows.length) return { own, foreign: [] };
  // One free id is named for all of them: a person gives it to the first,
  // and the reason of the next names another.
  const reason =
    brief.id === null
      ? 'its id names a brief, and this one has no id to compare it with; give the brief one'
      : `its id names another brief than this one, ${brief.id}; to have it count, a person gives it an id of this brief that no other row has, such as ${nextId('R', brief.id, [...idsOn(text)].map(([id]) => id))}, and commits it signed, with a line "ruling <id>: allow" in the message`;
  return { own, foreign: allows.filter((row) => !isOwn(row.id)).map(({ id, line }) => ({ id, line, reason })) };
}

/**
 * The brief's rulings, and which of them count: those that a commit signed
 * by a principal the base branch's allowed-signers file lists holds and
 * names in its message, under an id that names no other brief (ADR-0006).
 */
export async function checkRulings(workspace: Workspace, brief: RuledBrief, text: string, reader: DocumentReader, base: Base): Promise<RulingCheck> {
  // With no base there is no other name for the section than the work
  // tree's, and no row that allows something counts.
  const section = base.section ?? workspace.config.rulings.section;
  const { tables } = reader.sectionTables(text, section);
  const { rulings: rows, problems } = readRulings(tables, text);
  const findings: Finding[] = problems.map((problem) => ({
    rule: 'ruling-unreadable',
    severity: 'warning',
    message: problem.message,
    hint: 'a ruling row is | id | `paths` | allow or deny | note |, and a fifth cell, where it is bound, holds a git object id for each path',
    file: brief.file,
    line: problem.line,
  }));
  const { own, foreign } = allowing(rows, brief, text);
  const refused = foreign.map(({ id, reason }) => ({ id, reason }));
  const none = (reason: string): RulingCheck => ({ rows, verified: [], unverified: [...refused, ...own.map(({ id }) => ({ id, reason }))], problems: findings, foreign });
  // Nothing below verifies a row that allows nothing: where none allows,
  // git is asked nothing of the base and no copy of the signers is kept.
  if (own.length === 0) return { rows, verified: [], unverified: refused, problems: findings, foreign };
  if (base.kind === 'unresolved') return none(`no base to read the allowed signers from: ${base.reason}`);
  if (text.length > LONGEST) return none(`${brief.file} is longer than ${LONGEST} characters, and no ruling of so long a brief is looked for; shorten it`);
  // A signer counts where it is on the base and was there as the round
  // began: one the base's tip has and the merge base had not was added
  // while the round ran, and where the round chose its base, the tip is
  // the round's own (ADR-0006).
  // Where the round began at the base's tip the two are one file, read once.
  const tip = show(base.sha, base.signers, workspace.root);
  const [atTip, atStart] = await Promise.all([tip, base.mergeBase === base.sha ? tip : show(base.mergeBase, base.signers, workspace.root)]);
  if (atTip === null || atStart === null) {
    const missing = atTip === null ? base.ref : `the merge base with ${base.ref}, ${base.mergeBase.slice(0, 12)},`;
    return none(`${missing} has no ${base.signers}, so no signature can count`);
  }
  const signers = signersAtBoth(atTip, atStart);
  // Only verify-commit below reads this copy, kept under git's directory
  // with the harness's other state. It is named by the whole digest, read as hex
  // from its bytes: a digest asked for in no encoding, which a mutant of
  // `digest('hex')` asked for, named the file by bytes a path refuses when
  // one of them is NUL, so a sweep counted that mutant killed in some runs
  // and survived in others, by the bytes of the run's temporary paths. A
  // buffer refuses to be read in no encoding, every time, and the whole
  // digest has no cut that a mutant can leave out unseen.
  const directory = await stateDirectory(workspace.commonDir, 'signers');
  const { createHash } = await import('node:crypto');
  const file = join(directory, createHash('sha256').update(signers).digest().toString('hex'));
  await writeAtomic(file, signers);
  const [{ versionOf }, { originsOf }] = await Promise.all([import('./held.js'), import('./origin.js')]);
  const wanted = new Set(own.map((row) => row.id));
  const origins = await originsOf(versionOf(text, tables, (row) => wanted.has(row.id)), base.head, { file: brief.file, section, reader, signersFile: file, base: base.sha, cwd: workspace.root });
  const verified: VerifiedRuling[] = [];
  const unverified = [...refused];
  for (const { id, paths } of own) {
    const origin = origins.get(id)!;
    if ('signer' in origin) verified.push({ id, paths, signer: origin.signer });
    else unverified.push({ id, reason: origin.reason });
  }
  return { rows, verified, unverified, problems: findings, foreign };
}

/* ------------------------------------------------------------------- guard */

export async function briefText(workspace: Workspace, brief: BriefRow): Promise<string> {
  const text = await readText(join(workspace.root, brief.file));
  if (text === null) throw new UsageError(`${brief.file} cannot be read`);
  return text;
}

/**
 * Decides paths against the brief, with the rulings verified against the
 * base `baseFlag` names, or the configured one. The reader may be given as
 * what makes one: it is asked for where a ruling is read, and a caller that
 * decides every write need not load a scanner for those that read none.
 */
export async function checkPaths(
  workspace: Workspace,
  brief: BriefRow | null,
  noBrief: string | undefined,
  given: readonly string[],
  cwd: string,
  reader: DocumentReader | (() => Promise<DocumentReader>),
  baseFlag: string | undefined,
): Promise<Decision[]> {
  // Each path as it reads and as the system writes it, which a link can make
  // two files: the last a path reaches is the one it is written to, or the
  // one it reads as where that is all it reaches (ADR-0005).
  // A share on this machine is read as the drive it names, and one that
  // names no drive is held: it can be the repository by another name.
  const resolved = given.map((path) => {
    const local = localSpelling(path, workspace.platform);
    const read = local === null ? null : { path: repositoryPath(local, workspace.root, cwd), written: repositoryPath(reachedBy(local, cwd).at(-1)!, workspace.root, cwd) };
    return { given: path, read };
  });
  const decideAll = (rulings: readonly VerifiedRuling[]): Decision[] =>
    resolved.map(({ given: g, read }) => {
      if (read === null) return heldForShare(g);
      const input = { path: read.path, given: g, brief, noBrief, rulings, outOfScope: workspace.config.outOfScope, protectHarness: workspace.config.protectHarness, signers: workspace.config.rulings.allowedSigners };
      return decideWritten(decide(input), { ...input, path: read.written });
    });
  const first = decideAll([]);
  // Rulings cost the reader of a brief, and the processes of git that find
  // who signed them, so they are read only when a write reaches a protected
  // file. Read anyway, they decide the same, since a ruling allows only a
  // protected path: what reading them changes is that the brief and the
  // reader are read for a write no brief protects. With no brief nothing is
  // protected, so the null check is there for the type.
  if (brief === null || !first.some((decision) => decision.reason === 'protected')) return first;
  const text = await briefText(workspace, brief);
  // No ruling of such a brief counts (`LONGEST`, rulings.ts), so none is
  // looked for.
  if (text.length > LONGEST) return first;
  const documents = typeof reader === 'function' ? await reader() : reader;
  // The base is where the allowed signers are read, and only a row that
  // allows something is checked against them: where none does, git is asked
  // nothing of the base, three processes of a refusal, and what was decided
  // without a ruling stands. The base names the section as well, so before
  // it is read a row outside the section the work tree names is one that may
  // allow: a ruling that `rule` wrote under the base's counts here too.
  const { rulings } = readRulings(documents.sectionTables(text, workspace.config.rulings.section).tables);
  const read = allowing(rulings, brief, text);
  const asked = read.own.length > 0 || mayAllow(text, new Set(rulings.map((row) => row.line)));
  const { verified, foreign } = asked ? await checkRulings(workspace, brief, text, documents, await resolveBase(workspace, baseFlag)) : { verified: [], foreign: read.foreign };
  const decided = decideAll(verified);
  const [other] = foreign;
  if (other === undefined) return decided;
  // A person who ruled finds the write held all the same, and reads why
  // here first. The row is named by its line, and whether its paths take in
  // this one is not asked.
  return decided.map((decision) => (decision.reason === 'protected' ? { ...decision, message: `${decision.message}; the ruling on line ${other.line} of ${brief.file} allows nothing: ${other.reason}` } : decision));
}

/* ----------------------------------------------------------------- context */

/**
 * The paths spec-guard is asked about for a scope: where its patterns can
 * match. A name with no glob syntax that exists is asked about as itself,
 * since spec-guard reads from the disk whether a path is a file or a
 * directory. One the round has yet to create may become either, and
 * spec-guard would read it as a file, leaving out the rules over a
 * directory of that name; it is asked about through the directory that will
 * hold it, the root for a name at the top, which covers both.
 */
function scopeBases(root: string, patterns: readonly string[]): string[] {
  // Read as a directory, a name's base is the name itself; read any other
  // way, it is the directory holding it, so which other reading a missing
  // name gets changes nothing. The glob is compiled for its bases and never
  // matched: a file read as a directory narrows the question and nothing
  // else.
  const literal = (path: string): LiteralReading => (existsSync(join(root, path)) ? 'directory' : 'either');
  const bases = new Set<string>();
  for (const pattern of patterns) {
    try {
      // Case is read only in matching, which this compile never does: its
      // bases are the same either way, so `caseSensitive: false` is equivalent.
      for (const base of compileGlob(pattern, { dialect: 'path', caseSensitive: true, literal }).bases) {
        // A rooted alternative's base, `/docs` or `/`, is outside the
        // repository: it puts no path in the scope, and spec-guard refuses
        // the whole question for it, with the rules for every other base.
        // The packet names the pattern.
        if (base.startsWith('/')) continue;
        bases.add(base === '' ? '.' : base);
      }
    } catch {
      // The packet names a pattern the guard cannot read, with spec-core's
      // reason, and says so when it is every pattern; the rules for the rest
      // still count.
    }
  }
  return [...bases].sort();
}

async function rulesFor(workspace: Workspace, brief: BriefRow): Promise<Rules> {
  const paths = scopeBases(workspace.root, brief.affectedFiles);
  if (paths.length === 0) return [];
  try {
    const answer = await workspace.siblings.ask('guard query', ['query', ...paths, '--json']);
    return 'absent' in answer ? { unavailable: answer.absent } : readRules(answer);
  } catch (error) {
    // spec-guard printed no JSON, or a document of another shape: what it
    // said instead, or what was wrong, is the reason, and the rest of the
    // packet stands without the rules.
    if (error instanceof SiblingError || error instanceof SiblingOutputError) return { unavailable: error.message };
    throw error;
  }
}

async function citedDocuments(workspace: Workspace, brief: BriefRow, text: string, reader: DocumentReader): Promise<CitedDocument[]> {
  const seen = new Set<string>();
  const out: CitedDocument[] = [];
  for (const citation of reader.citations(text)) {
    if (!isRelativeReference(citation.target)) continue;
    let target = splitReference(citation.target).path;
    try {
      target = decodeURIComponent(target);
    } catch {
      // A destination that is not valid percent-encoding is read as written.
    }
    const path = resolveInside(dirname(brief.file), target);
    if (path === null || path === brief.file || seen.has(path)) continue;
    seen.add(path);
    const document = /\.(?:md|markdown|mdx|txt)$/i.test(path);
    // A link to code or a directory that exists is not a document to include,
    // and must not be reported as a link that resolves to nothing.
    if (!document && existsSync(join(workspace.root, path))) continue;
    const content = document ? await readText(join(workspace.root, path)) : null;
    // A document that cannot be read is listed by its path alone, so its
    // title and status are never read, and an empty object is equivalent.
    const meta = content === null ? { title: null, status: null } : reader.titleAndStatus(content);
    out.push({ path, ...meta, text: content });
  }
  return out;
}

export async function buildContext(
  workspace: Workspace,
  brief: BriefRow,
  briefs: readonly BriefRow[],
  reader: DocumentReader,
  baseFlag: string | undefined,
): Promise<ContextPacket> {
  const text = await briefText(workspace, brief);
  const base = await resolveBase(workspace, baseFlag);
  const [rules, cited, rulings] = await Promise.all([
    rulesFor(workspace, brief),
    citedDocuments(workspace, brief, text, reader),
    checkRulings(workspace, brief, text, reader, base),
  ]);
  return renderContext({
    brief,
    briefText: text,
    dependencies: brief.dependsOn.map(
      (id) =>
        // spec-brief reports a dependency as its front matter spells it, `7` for brief 007.
        // The context reads a dependency's id, title, status and phase, and
        // the brief copied here is live.
        briefs.find((candidate) => sameId(candidate.id, id)) ?? { ...brief, id, title: '(no such brief)', status: 'unknown' },
    ),
    cited,
    rules,
    rulings: rulings.verified,
    unverified: rulings.unverified,
    branch: workspace.branch,
    base: base.kind === 'resolved' ? base.ref : null,
    budget: workspace.config.context.budget,
  });
}

/* ------------------------------------------------------------------- audit */

async function dependencyChanges(workspace: Workspace, base: Base): Promise<AuditInput['dependencies'] & { readonly installScripts: readonly InstallScriptChange[] }> {
  // A name that cannot be read is reported with or without a base: it would
  // leave its manifests out of every audit measured from one.
  const names = readManifestNames(workspace.config.dependencies.manifests);
  if (base.kind === 'unresolved') return { changes: [], installScripts: [], unread: [], unreadNames: names.unread, rootedNames: names.rooted };
  const isManifest = names.match;
  const out: DependencyChange[] = [];
  const installScripts: InstallScriptChange[] = [];
  const unread: string[] = [];
  for (const change of await changes(base.mergeBase, base.head, workspace.root)) {
    if (!isManifest(change.path) && !(change.from !== undefined && isManifest(change.from))) continue;
    const ecosystem = ecosystemOf(change.path);
    if (ecosystem === null) {
      unread.push(change.path);
      continue;
    }
    // git shows nothing where a file is not: an added manifest has no before,
    // and a deleted one no after.
    const before = await show(base.mergeBase, change.from ?? change.path, workspace.root);
    const after = await show(base.head, change.path, workspace.root);
    const diff = diffManifest(change.path, ecosystem, before, after);
    if ('error' in diff) {
      unread.push(change.path);
      continue;
    }
    out.push(...diff.changes);
    installScripts.push(...diff.installScripts);
  }
  return { changes: out, installScripts, unread, unreadNames: names.unread, rootedNames: names.rooted };
}

/** A file's real path, links and the filesystem's case resolved, or `null` when there is no such file. */
function realFile(path: string): string | null {
  try {
    return realpathSync.native(path);
  } catch {
    return null;
  }
}

/**
 * Whether a path spec-brief's `plugins` names, read from the root, is this
 * package's plugin: the file its `./spec-brief-plugin` export names, as the
 * project installed the package, or as this copy of it ships. spec-brief
 * loads a plugin by a path as well as by its name, and a path to the plugin
 * read as another plugin would say the archive cannot accept a ruling it can.
 */
export function pluginFile(root: string): (path: string) => boolean {
  const installed = join(root, 'node_modules', '@spec-family', 'spec-harness');
  const candidates: string[] = [fileURLToPath(new URL('../dist/plugin.js', import.meta.url))];
  try {
    // A manifest with no exports throws on the key, and one with none for
    // the plugin in `join`, which takes no `null`: the catch reads either as
    // no installed copy. Written so, neither leaves a test a mutant can turn
    // without changing what the catch reads, where an optional chain and a
    // test of `null` did, and the bytes are read as text by `String`, where
    // an encoding named one more. Only a file is read: what stands there and
    // is none is no installed copy, as a manifest with no exports is
    // (ADR-0002).
    const file = join(installed, 'package.json');
    const manifest: { exports: Record<string, unknown> } = isFile(file) ? JSON.parse(String(readFileSync(file))) : {};
    candidates.push(join(installed, exportedFile(manifest.exports['./spec-brief-plugin'])!));
  } catch {
    // Not installed at the root, or its manifest cannot be read: this copy's file is the one to compare.
  }
  // A candidate that names no file is `null` here, and so is a path that
  // names none, which is never the plugin.
  const files = new Set(candidates.map(realFile));
  return (path) => {
    const file = realFile(resolve(root, path));
    return file !== null && files.has(file);
  };
}

/** Whether spec-brief loads this package's plugin, as its configuration at the root says. */
export async function specBriefPlugin(root: string): Promise<PluginState> {
  const file = SPEC_BRIEF_CONFIGS.find((name) => existsSync(join(root, name)));
  if (file === undefined) return { kind: 'unconfigured' };
  const config = await readJsonObject(join(root, file));
  // The file was found a moment ago, so null is one removed in between, and
  // reads as the unreadable one it has become.
  if (config === null || config === 'unreadable') return { kind: 'unreadable', file };
  // One spec-brief refuses loads no plugin, whatever it names, so doctor
  // sends the person to the value it refuses and never says it loaded.
  const refused = specBriefRefusal(config);
  if (refused !== null) return { kind: 'refused', file, ...refused };
  // One that names the plugin by its name now loads it, whatever else it
  // names; one that names it by an earlier release's name alone is said so.
  return { kind: loadsPlugin(config, pluginFile(root)) ? 'loaded' : loadsEarlierPlugin(config) ? 'earlier' : 'not-loaded', file };
}

/** Claude Code's configuration directory, where it is known: `CLAUDE_CONFIG_DIR`, otherwise `.claude` under the home directory it uses. */
function claudeConfigDirectory(env: CliIO['env'], platform: NodeJS.Platform): string | undefined {
  const home = (platform === 'win32' ? env['USERPROFILE'] : env['HOME']) || undefined;
  return env['CLAUDE_CONFIG_DIR'] || (home === undefined ? undefined : join(home, '.claude'));
}

/**
 * The directories Claude Code keeps plugins in, by its documentation
 * (https://code.claude.com/docs/en/env-vars, read 2026-10-12): the plugins
 * root, which is `CLAUDE_CODE_PLUGIN_CACHE_DIR` when that is set and
 * `plugins` in the configuration directory otherwise, and after it each
 * seed directory `CLAUDE_CODE_PLUGIN_SEED_DIR` names, separated by `;` on
 * Windows and `:` elsewhere. A seed has the layout of the root, by its page
 * on plugins for an organization
 * (https://code.claude.com/docs/en/plugins/org, Seed containers and CI,
 * read the same day). Read from the environment this runs in, as the
 * settings files are.
 */
export function pluginDirectories(env: CliIO['env'], platform: NodeJS.Platform = process.platform): string[] {
  const configDir = claudeConfigDirectory(env, platform);
  const plugins = env['CLAUDE_CODE_PLUGIN_CACHE_DIR'] || (configDir === undefined ? undefined : join(configDir, 'plugins'));
  const seeds = (env['CLAUDE_CODE_PLUGIN_SEED_DIR'] ?? '').split(platform === 'win32' ? ';' : ':').filter((seed) => seed !== '');
  return [...(plugins === undefined ? [] : [plugins]), ...seeds];
}

/**
 * What one of those directories holds of this package's plugin as
 * `marketplace` lists it: whether its cache has a version of it, one
 * directory each under the marketplace's and the plugin's names, that no
 * `.orphaned_at` marks as left behind by an update or an uninstall; the
 * record of marketplaces fetched; and whether a record of marketplaces
 * hosted on claude.ai stands beside it (the plugin loading reference, Find
 * plugins on disk, ADR-0012). Nothing else there is read.
 */
async function pluginsRoot(directory: string, marketplace: string): Promise<PluginsRoot & { readonly versions: readonly string[] }> {
  const versions = await cachedVersions(join(directory, 'cache', marketplace, 'spec-harness'));
  return { directory, cached: versions.length > 0, versions, registry: await readJsonObject(join(directory, MARKETPLACE_REGISTRY)), hosted: existsSync(join(directory, HOSTED_REGISTRY)) };
}

/** The directories of a cache's versions of the plugin, under `plugin`, that no `.orphaned_at` marks as left behind. */
async function cachedVersions(plugin: string): Promise<string[]> {
  try {
    const entries = await readdir(plugin, { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory() && !existsSync(join(plugin, entry.name, '.orphaned_at'))).map((entry) => join(plugin, entry.name));
  } catch {
    // No directory for the plugin in this cache: it holds no version of it.
    return [];
  }
}

/**
 * What the plugin's hooks and server run from the project, read from each
 * version a cache holds, `hooks/hooks.json` and `.mcp.json`, the files
 * Claude Code loads them from; each is there where it is a file in one of
 * `places`, where `${CLAUDE_PROJECT_DIR}` can point. Where no version is
 * there to read, or none names a script, the plugin is the one a
 * relative path loads, or cannot be told to be here, and the script is the
 * one every release under `@spec-family` runs.
 */
async function pluginScripts(versions: readonly string[], places: readonly string[]): Promise<PluginScript[]> {
  const there = (script: string): boolean => places.some((place) => isFile(script.split(PROJECT_DIR).join(place)));
  const read: PluginScript[] = [];
  for (const version of versions) {
    for (const file of [join(version, 'hooks', 'hooks.json'), join(version, '.mcp.json')]) {
      for (const script of projectScripts(await readJsonObject(file))) read.push({ script, file, there: there(script) });
    }
  }
  return read.length > 0 ? read : [{ script: PLUGIN_SCRIPT, file: null, there: there(PLUGIN_SCRIPT) }];
}

/**
 * Claude Code's settings files that can turn a plugin on or hold a hook,
 * lowest precedence first: the user's, the project's, and the person's own
 * for the project. The user's is in `CLAUDE_CONFIG_DIR` when that is set,
 * otherwise in `.claude` under the home directory Claude Code uses,
 * `USERPROFILE` on Windows and `HOME` elsewhere; with neither it is not read.
 * Managed settings and `--settings` are not files a project can see.
 */
export function claudeSettingsFiles(root: string, env: CliIO['env'], platform: NodeJS.Platform = process.platform): { file: string; path: string }[] {
  const configDir = claudeConfigDirectory(env, platform);
  const user = configDir === undefined ? null : join(configDir, 'settings.json');
  return [
    ...(user === null ? [] : [{ file: user, path: user }]),
    { file: PROJECT_SETTINGS, path: join(root, '.claude', 'settings.json') },
    { file: '.claude/settings.local.json', path: join(root, '.claude', 'settings.local.json') },
  ];
}

/** The settings files Claude Code reads here, as read; one that is missing or cannot be read as JSON holds nothing. */
export async function claudeSettings(root: string, env: CliIO['env']): Promise<ClaudeSettings[]> {
  return Promise.all(claudeSettingsFiles(root, env).map(async ({ file, path }) => ({ file, settings: await readJsonObject(path) })));
}

/**
 * Whether the plugin, init's entries, both or neither wire Claude Code to the
 * harness here, and what the hook does with each line the settings hold for
 * it.
 *
 * A line is the hook's by the hook's own reading of it, whatever else stands
 * on it, and read as a session started at `root` hands it over: the project
 * is `root`, an empty `--root` is the directory the hook is started in, and
 * a relative one is read from there. A brief on it is asked of spec-brief, as
 * the hook asks. The plugin's own hooks are not read: they are files of a
 * release, in a directory Claude Code keeps, and every release wrote the
 * hook alone on their line, under the matcher init writes (ADR-0012). What
 * is read of that directory is whether the plugin is in it at all.
 *
 * `init` reads the wiring through this too, so that it and `doctor` say
 * the same of every tree, and hands it the reader it reads the matchers of
 * the same files with, so that the two read each pattern once between them.
 *
 * A matcher that lists names with a comma is read as the Claude Code on
 * `PATH` reads it, which turns on its release (configure.ts). `doctor`
 * reports the release, and asks it wherever something wires the guard,
 * since one too old for the hooks lets every write through: the lines are
 * first read as a release that cannot be told reads them, under which a
 * line that may be started counts as wiring. `init` has no other use for
 * the release, so it says that it does not report it, and it is asked only
 * where a line turns on it: where what is read of the lines differs between
 * a release that cannot be told and the newest.
 *
 * `doctor` also looks for the script each line runs in `places`, each
 * directory `${CLAUDE_PROJECT_DIR}` can name as a session starts, and says
 * a line whose script is in none as a guard that is off (reportHooks).
 * `init` gives none: it writes the line that names the project's install,
 * which may come after it.
 *
 * `tools` are those `writingTools` names, of which `unguarded` holds the
 * ones no line of the guard is started for (unguardedTools): `doctor` gives
 * them, and says each it holds.
 */
export async function claudeCodeWiring(
  root: string,
  io: CliIO,
  pattern: PatternReader = patternReader(),
  reported = true,
  places: readonly string[] | null = null,
  tools: readonly string[] = [],
): Promise<ClaudeCodeWiring> {
  const sources = await claudeSettings(root, io.env);
  // Each line is read once, before any is reported: what the brief on one
  // names is spec-brief's to say, and the report itself asks nothing.
  const read = new Map<string, HookLine | null>();
  for (const words of handedLines(sources, root)) read.set(JSON.stringify(words), await hookLineHere(words, root, io));
  const plugin = enabledPlugin(sources);
  // An id that names no marketplace has no directory to look in, and is said
  // as one that cannot be told whatever is on disk: pluginPresence answers
  // for it before it reads a directory, so what stands here for none is
  // equivalent to its mutant.
  const marketplace = plugin === null ? null : pluginMarketplace(plugin.id);
  const roots = marketplace === null ? [] : await Promise.all(pluginDirectories(io.env).map((directory) => pluginsRoot(directory, marketplace)));
  const presence = plugin === null ? null : pluginPresence(plugin, sources, roots, onCiRunner(io.env));
  const versions = roots.flatMap((root) => root.versions);
  // A plugin that is not on this machine, or on a runner where no session
  // runs, starts nothing: what it would run is read only where it may.
  const scripts = places === null || presence === null || presence.state === 'absent' || presence.state === 'unchecked' ? null : await pluginScripts(versions, places);
  const mcp = await readJsonObject(join(root, '.mcp.json'));
  const server = registersServer(mcp);
  const entry = serverEntry(mcp);
  // A line under SessionStart is the hook's by the hook's own reading of it, as any line is.
  // A root on it that is no directory is a line of the hook that is off, and
  // one all the same, so the mutant of the test for a directory is
  // equivalent.
  const isHook = (words: readonly string[]): boolean => claudeHookLine(words, parseOptions, root, (path) => isDirectory(resolve(root, path))) !== null;
  const sessionStart = sources.some(({ settings }) => startsSessions(settings, isHook));
  const turnEnd = sources.some(({ settings }) => reportsTurns(settings, isHook));
  // init writes its hooks into the project's file alone, and none where an array unloads it.
  const unloaded = arrayMatcher(sources.find(({ file }) => file === PROJECT_SETTINGS)!.settings);
  // Copilot's own guard, which init's line in Claude Code's settings has it pass over to.
  const copilotHere = isFile(join(root, ...COPILOT_HOOKS_FILE.split('/')));
  const scriptPlaces = places === null ? null : { projects: places, isFile };
  const unguarded = unguardedTools(sources, root, (words) => read.get(JSON.stringify(words))!, tools, scriptPlaces);
  const under = (release: ClaudeCodeCheck | null): ClaudeCodeWiring => {
    const lines = reportHooks(sources, root, (words) => read.get(JSON.stringify(words))!, pattern, matchingUnder(release), readsOnFailure(release), scriptPlaces, copilotHere);
    // A line Claude Code starts for no write, before one or after, is in no
    // one's way: it is said, and the file is not counted for it.
    const hooks = sources.map(({ file }) => file).filter((file) => lines.some((line) => line.file === file && (isStarted(line.before) || isStarted(line.after))));
    // In the order a document has them, which a script may compare by the byte.
    return { plugin, presence, pluginVersions: versions.map((version) => basename(version)), pluginScripts: scripts, hooksOff: hooksDisabled(sources), hooks, lines, server, serverEntry: entry, sessionStart, turnEnd, release, unloaded, unguarded };
  };
  const untold = under(null);
  const asked = reported ? wiringState(untold) !== 'none' : JSON.stringify(untold.lines) !== JSON.stringify(reportHooks(sources, root, (words) => read.get(JSON.stringify(words))!, pattern, undefined, undefined, undefined, copilotHere));
  // Read again under the release, where it was asked: what is read without
  // one is what is read under one that cannot be told. What asks it is
  // loaded here, where it is asked: the hook loads these operations for
  // every write, and asks no release.
  return under(asked ? checkClaudeCode(await (await import('./host.js')).claudeVersion(io.env)) : null);
}

/** What was thrown where git names no such work tree, as an answer; any other fault is thrown on. */
function unnamed(error: unknown): UnnamedTree {
  if (error instanceof UnnamedTree) return error;
  throw error;
}

/**
 * What the hook does with the words a session started at `root` hands it:
 * its own reading of the line (usage.ts), and what follows from where its
 * root is, where the line guards. The hook opens the work tree its root is
 * in. Where the root is a directory in none, and nothing says the harness is
 * set up there, it reads a session outside a work tree, checks no write and
 * says nothing: the line is one under which the guard is off. Where the
 * harness is set up there, it holds every write (ADR-0005). git is asked
 * here as the hook asks it.
 * Where the root is in another work tree than the project's, the hook
 * decides by that work tree's briefs, and a file outside it is none of its
 * repository's: so a work tree that does not hold the project leaves every
 * write to a file of the project unchecked, and one that holds it checks
 * them, by its own briefs. Where the line names a brief, the hook asks
 * spec-brief in the work tree it opened which brief the name is, and holds
 * every write under a name that is none (ADR-0004). So this asks the same,
 * of the same work tree, and a line that holds every write is said as that
 * wherever its root is.
 */
async function hookLineHere(words: readonly string[], root: string, io: CliIO): Promise<HookLine | null> {
  const line = claudeHookLine(words, parseOptions, root, (path) => isDirectory(resolve(root, path)));
  // Only a line that guards gives a root to open or names a brief, so the
  // check of its state is the compiler's, and its mutant is equivalent.
  if (line === null || line.state !== 'guards') return line;
  let told: HookLine = line;
  // With no root on its line the hook opens the project, which is the work
  // tree this runs in: git is asked only about a root the line gives.
  if (line.root !== undefined) {
    const guarded = await guardedTree(resolve(root, line.root)).catch(unnamed);
    if (guarded instanceof UnnamedTree) return unnamedHookLine(line.root, guarded.message);
    if (guarded === null) return outsideHookLine(line.root);
    const top = guarded.root;
    // The project's top as the root's work tree names it: nothing where the
    // two are one work tree, which is every root in the project, and
    // `null` where the project is not in it.
    const path = repositoryPath(root, top, root);
    if (path !== '') {
      // One repository's work trees share a git directory, and no two
      // repositories do.
      const [theirs, ours] = await Promise.all([commonDirectory(top), commonDirectory(root)]);
      const tree = { top, ours: theirs === ours };
      told = path === null ? elsewhereHookLine(line.root, tree) : holderHookLine(line, tree, path);
    }
  }
  if (line.brief === undefined) return told;
  const workspace = await openWorkspace({ root: line.root === undefined ? root : resolve(root, line.root) }, io);
  const { id, problem } = await diagnoseBrief(workspace, { brief: line.brief }, io.env);
  if (problem !== null) return heldHookLine(problem);
  // A spec-brief that cannot be run is no problem of a name given as a
  // flag, and the hook holds every write all the same: it asks spec-brief
  // about the brief its line names before each one.
  const sibling = workspace.siblings.locate('spec-brief');
  return sibling.kind === 'found' ? told : heldHookLine(couldNotSay(id, sibling.reason));
}

/**
 * The brief a round works on, as doctor reports it: its id, and what is
 * wrong with the name when no round can work under it. Every other command
 * stops there. A diagnosis says it, being what a person runs when the guard
 * holds a write they expected it to pass.
 *
 * The id is the one the name gives: the flag's or `SPEC_BRIEF`'s as
 * written, and of the branch's ids the one that names the brief found, so
 * `brief/rotate-tokens` is said as rotate-tokens and not as rotate, its
 * shortest. Where spec-brief does not answer, it is the shortest, which the
 * branch named before 0.28.0.
 *
 * `branch` is whether the name no round can work under is the branch's: a
 * brief it names that spec-brief does not know, or has archived, or more
 * than one brief it knows. The hook
 * reads the same branch and holds every write under such a name, which is a
 * setup that holds every write, as a hook's line naming such a brief is
 * (ADR-0004). A name the flag gives is the question doctor was asked, and
 * holds no write of anyone's.
 *
 * `holds` is whether the branch names a brief and spec-brief cannot answer
 * for it: not installed, too old, or failing as it is asked. The hook asks
 * spec-brief before every write under the name, and holds each write it
 * cannot ask about, so that too is a setup that holds every write.
 *
 * `archived` is the brief the branch names where spec-brief has archived
 * it, which doctor reads further in git: the branch that archived it waits
 * to merge, and fails nothing (ADR-0004). It reads nothing else, and the
 * problem is the one every write is held with, as before.
 */
export async function diagnoseBrief(
  workspace: Workspace,
  options: Pick<Options, 'brief'>,
  env: CliIO['env'],
): Promise<{ readonly id: string | null; readonly problem: string | null; readonly branch: boolean; readonly holds: boolean; readonly archived: BriefRow | null }> {
  // doctor fails a --brief given nothing whatever this says of the branch
  // and of what is held, and reads nothing else of them for it, so the
  // mutants of the two are equivalent.
  if (options.brief !== undefined && isBlank(options.brief)) return { id: null, problem: emptyValue('--brief', 'brief', options.brief), branch: false, holds: false, archived: null };
  const id = namedId(workspace, options, env);
  // Neither the flag nor SPEC_BRIEF names it, so the name is the branch's,
  // where something names one. A flag given only blanks was answered above.
  const byBranch = id !== null && options.brief === undefined && isBlank(env['SPEC_BRIEF'] ?? '');
  const sibling = workspace.siblings.locate('spec-brief');
  if (sibling.kind !== 'found') {
    // Under the flag or SPEC_BRIEF, a spec-brief that cannot be run is a row
    // of the report, with the reason. Under the branch it is the reason
    // the hook holds every write, and said as one it could not ask. There
    // `holds` fails doctor whatever `branch` says, and nothing else reads
    // `branch`, so its `false` is equivalent to its mutant.
    return byBranch ? { id, problem: couldNotSay(id, sibling.reason), branch: false, holds: true, archived: null } : { id, problem: null, branch: false, holds: false, archived: null };
  }
  try {
    // Where nothing names a brief, spec-brief is not asked (ADR-0004), and
    // there is no problem to state.
    const active = await activeBrief(workspace, options, env);
    const branch = (active.kind === 'unknown' || active.kind === 'archived' || active.kind === 'ambiguous') && active.source === 'branch';
    const archived = active.kind === 'archived' && active.source === 'branch' ? active.brief : null;
    // A brief the branch named, live or archived, is said as the branch
    // spells it.
    const named = 'spelled' in active ? active.spelled : id;
    return { id: named, problem: describeActive(active).problem, branch, holds: false, archived };
  } catch (error) {
    // Asking spec-brief throws nothing but this, so the check is equivalent
    // to its mutant; it keeps any other error the stack it needs.
    if (!(error instanceof SiblingError)) throw error;
    return { id, problem: couldNotSay(id, error.message), branch: false, holds: byBranch, archived: null };
  }
}

/**
 * What a branch that names a brief spec-brief has archived is, as git tells
 * it: the branch that archived the brief, whose round waits to merge, where
 * the brief's archived file is in HEAD and not at the merge base of the base
 * and HEAD; a branch whose brief was archived before it, where the file is
 * at the merge base already; and cannot tell wherever git does not say,
 * which fails doctor as such a branch did (ADR-0004).
 */
export type ClosedRound =
  | { readonly state: 'waiting-to-merge' | 'archived-before'; readonly brief: BriefRow; readonly ref: string; readonly mergeBase: string }
  | { readonly state: 'unknown'; readonly brief: BriefRow; readonly reason: string };

export async function closedRound(workspace: Workspace, base: Base, brief: BriefRow): Promise<ClosedRound> {
  if (base.kind === 'unresolved') {
    return { state: 'unknown', brief, reason: `the base cannot be resolved (${base.reason}): fetch it under that name, with its history, as git fetch origin main:main fetches main` };
  }
  const [shallow, atBase, atHead] = await Promise.all([isShallow(workspace.root), holdsPath(base.mergeBase, brief.file, workspace.root), holdsPath(base.head, brief.file, workspace.root)]);
  // A merge base read in a history cut short can be older than the one the
  // whole history has, and a file absent from it present at the true one.
  if (shallow !== false) {
    return { state: 'unknown', brief, reason: 'the history is shallow, or git cannot say that it is not, and a merge base found in it may be older than the one the whole history has: fetch the whole history' };
  }
  if (atBase === null || atHead === null) return { state: 'unknown', brief, reason: `git could not list ${brief.file} at the merge base with ${base.ref}, or at HEAD` };
  if (atBase) return { state: 'archived-before', brief, ref: base.ref, mergeBase: base.mergeBase };
  // Absent from HEAD as well, the archive is not committed, or the file is
  // not the one git names: neither is the archive this branch committed.
  if (!atHead) return { state: 'unknown', brief, reason: `${brief.file} is not committed at HEAD; commit the archive` };
  return { state: 'waiting-to-merge', brief, ref: base.ref, mergeBase: base.mergeBase };
}

/** The note on doctor's `brief` line for a branch that names a brief spec-brief has archived. */
export function describeClosedRound(closed: ClosedRound): string {
  const { id, file } = closed.brief;
  switch (closed.state) {
    case 'waiting-to-merge':
      return `brief ${id} was archived on this branch, which waits to merge: ${file} is in HEAD and not at the merge base with ${closed.ref}, ${closed.mergeBase.slice(0, 12)}, so this fails nothing; the hook holds every write on the branch all the same`;
    case 'archived-before':
      return `brief ${id} was archived before this branch: ${file} is at the merge base with ${closed.ref}, ${closed.mergeBase.slice(0, 12)}, so the branch is a closed round's, used again, and every write on it is held`;
    case 'unknown':
      return `whether brief ${id} was archived on this branch, which waits to merge, cannot be told: ${closed.reason}`;
  }
}

/** What is said of a brief spec-brief could not be asked about, and why. */
function couldNotSay(id: string | null, why: string): string {
  return `spec-brief could not say whether it knows brief ${id}: ${why}`;
}

async function archiveReasons(workspace: Workspace, brief: BriefRow, base: Base): Promise<Foreign['brief archive'] | { unavailable: string }> {
  const args = ['archive', brief.id, '--dry-run', '--format', 'json', '--no-color'];
  // By its commit, as every later question is: what the name reads as was
  // settled when the base was resolved.
  if (base.kind === 'resolved') args.push('--base', base.sha);
  const answer = await workspace.siblings.ask('brief archive', args);
  // The audit listed the briefs through spec-brief before it asks this, so
  // an absent one stopped it there; the check is for the type.
  if ('absent' in answer) return { unavailable: answer.absent };
  if (answer.code === 2) return { unavailable: 'spec-brief could not plan the archive' };
  const plan = answer.read();
  // spec-brief exits 1 exactly where a reason blocks the archive (cli.ts,
  // 0.2.0 to 0.17.0): an exit that says otherwise is a run that cannot be
  // trusted, not a plan to read either way.
  const exits = plan.blocking.length > 0 ? 1 : 0;
  if (answer.code !== exits) {
    throw new SiblingOutputError(`spec-brief archive exited ${answer.code} with ${plan.blocking.length} reason(s) blocking the archive, where spec-brief exits ${exits}`);
  }
  return plan;
}

interface BriefAssertions {
  readonly outcomes: AssertionOutcome[];
  readonly unreadable: UnreadableAssertion[];
  readonly notRun: NotRunAssertion[];
  readonly unrecorded: UnrecordedAssertions | undefined;
}

/**
 * The brief's assertions as spec-guard ran them; those it could not read and
 * those it did not run, which are no results, and which the gate finds by the
 * run's version; and the `@assert` comments it recorded nothing for.
 */
async function briefAssertions(workspace: Workspace, brief: BriefRow, text: string, reader: DocumentReader): Promise<BriefAssertions | { unavailable: string }> {
  const { unrecordedAssertions } = await import('./audit.js');
  const answer = await workspace.siblings.ask('guard run', [brief.file, '--ignore-status', '--json']);
  if ('absent' in answer) return { unavailable: answer.absent };
  if (answer.code === 2) return { unavailable: 'spec-guard could not run the brief\'s assertions' };
  const report = answer.read();
  const own = (spec: { readonly file: string } | undefined): boolean => spec === undefined || spec.file.replace(/\\/g, '/') === brief.file;
  const outcomes = report.results
    .filter((result) => own(result.spec))
    .map((result) => {
      const line = result.spec?.line ?? 0;
      return { ok: result.ok, description: result.description, message: result.message, line, section: reader.sectionAt(text, line), enclosing: reader.sectionsAt(text, line) };
    });
  const unreadable = report.errors.filter((error) => own(error.spec)).map((error) => ({ message: error.message, line: error.spec?.line ?? 0, raw: error.raw }));
  const notRun = report.notRun.filter((entry) => own(entry.spec)).map((entry) => ({ line: entry.spec.line, subject: entry.subject, reason: entry.reason }));
  const unrecorded = unrecordedAssertions(text, reader.assertOpenings(text), brief.file, report, () => true);
  return { outcomes, unreadable, notRun, unrecorded };
}

/**
 * Where a base read at the merge base was read from, said where a run
 * that requires the round measured, as runs do but under
 * `--allow-unmeasured`, fails for it: the round can make that
 * commit its own by beginning the base it names.
 */
const UNANCHORED = "the work tree's .spec-harness.json and the merge base of HEAD with the base it names";

export interface AuditResult {
  readonly brief: BriefRow;
  readonly base: Base;
  readonly report: AuditReport;
  readonly dependencies: readonly DependencyChange[];
  /** The entries of an install-script policy the round added, removed or turned. */
  readonly installScripts: readonly InstallScriptChange[];
}

/**
 * Each path a verified ruling is bound to, with the blob the person ruled on
 * and the one HEAD holds there, `null` where it holds no file: what the
 * audit compares (ADR-0006, amended 2026-12-06). A ruling that does not
 * verify allows nothing, and is not read.
 */
async function boundContent(rulings: RulingCheck, root: string): Promise<BoundContent[]> {
  const verified = new Set(rulings.verified.map((ruling) => ruling.id));
  const pairs = rulings.rows.filter((row) => verified.has(row.id)).flatMap((row) => (row.content ?? []).map((ruled, index) => ({ id: row.id, path: row.paths[index]!, ruled })));
  return Promise.all(pairs.map(async (pair) => ({ ...pair, now: await blobAt('HEAD', pair.path, root) })));
}

/**
 * The audit of a brief in a work tree as it was opened, for a caller of the
 * library: the round is opened as the command line opens one. The brief on
 * the base is the one the branch names there, where the branch names the
 * brief given; and otherwise the one with that brief's id.
 */
export async function runAudit(workspace: Workspace, brief: BriefRow, reader: DocumentReader, baseFlag: string | undefined, requireMeasured: boolean): Promise<AuditResult> {
  const { openRound } = await import('./measure.js');
  const round = await openRound(workspace, baseFlag, {});
  const briefs = await round.workspace.siblings.briefs();
  const active = findActive(briefs, round.named);
  const named = 'brief' in active && active.brief.file === brief.file ? round.named : { argument: brief.id };
  return auditRound({ ...round, named }, brief, briefs, reader, requireMeasured);
}

/** What spec-brief's archive and spec-guard say of a brief the round archived itself: nothing, since neither has anything left to ask of one. */
const CLOSED = {
  archive: { blocking: [], warnings: [] },
  assertions: { outcomes: [], unreadable: [], notRun: [], unrecorded: undefined },
} satisfies { readonly archive: Foreign['brief archive']; readonly assertions: BriefAssertions };

/**
 * Measures a round, live or archived on its own branch. What the round
 * changed is decided in either by the brief on the base: that a round's
 * archive was asked is said nowhere the round cannot write.
 */
export async function auditRound(round: OpenRound, brief: BriefRow, briefs: readonly BriefRow[], reader: DocumentReader, requireMeasured: boolean): Promise<AuditResult> {
  const { workspace, base } = round;
  const { audit, tally } = await import('./audit.js');
  const { briefConfigChange, contractOf, rulingsOf } = await import('./measure.js');
  const text = await briefText(workspace, brief);
  const live = brief.phase === 'live';
  const unmeasured =
    base.kind === 'unresolved' ? base.reason : base.mergeBase === base.head ? `${base.ref} and HEAD are the same commit: there is nothing to measure` : null;
  const [dependencies, archive, assertions, rulings, plugin, shallow, briefConfig, contract] = await Promise.all([
    dependencyChanges(workspace, base),
    live ? archiveReasons(workspace, brief, base) : CLOSED.archive,
    live ? briefAssertions(workspace, brief, text, reader) : CLOSED.assertions,
    rulingsOf(workspace, brief, text, reader, base),
    specBriefPlugin(workspace.root),
    isShallow(workspace.root),
    base.kind === 'resolved' ? briefConfigChange(workspace.root, base) : null,
    // mutation-equivalent next-line ConditionalExpression `base.kind === 'resolved'` -> `true`: a base that is not resolved gives `unmeasured` its reason, so the other test answers for it
    base.kind === 'resolved' && unmeasured === null ? contractOf(workspace, base, round.named, brief, briefs) : null,
  ]);
  // The outcomes and the assertions spec-guard could not read, did not run
  // or recorded nothing for, under one test: a run it could not make has
  // none of them. Two tests of the same thing left the second, whose list
  // the audit reads as empty when absent, a mutant no test could tell.
  const [outcomes, unreadable, notRun, unrecorded] =
    'unavailable' in assertions ? [assertions, [], [], undefined] : [assertions.outcomes, assertions.unreadable, assertions.notRun, assertions.unrecorded];
  const report = audit({
    brief,
    unmeasured,
    configChanges: base.changes,
    briefConfig,
    contract,
    requireMeasured: requireMeasured ? { unanchored: base.anchor === 'merge-base' ? UNANCHORED : null } : undefined,
    dependencies,
    archive,
    assertions: outcomes,
    unreadableAssertions: unreadable,
    notRunAssertions: notRun,
    unrecordedAssertions: unrecorded,
    premiseSections: workspace.config.assertions.premises,
    unverifiedRulings: rulings.unverified,
    verifiedRulings: rulings.verified,
    boundContent: await boundContent(rulings, workspace.root),
    pluginLoaded: plugin.kind === 'loaded',
    pluginNamedEarlier: plugin.kind === 'earlier',
    // Only a merge base is read from the history, and a base not resolved has none.
    shallow: base.kind === 'resolved' && shallow === true,
  });
  const findings = [...rulings.problems, ...report.findings];
  return {
    brief,
    base,
    dependencies: dependencies.changes,
    installScripts: dependencies.installScripts,
    report: { findings, counts: tally(findings), measured: report.measured },
  };
}

/* -------------------------------------------------------------- escalation */

async function escalationDirectory(workspace: Workspace): Promise<string> {
  return stateDirectory(workspace.commonDir, 'escalations');
}

export async function listEscalations(workspace: Workspace): Promise<EscalationRequest[]> {
  const directory = await escalationDirectory(workspace);
  const out: EscalationRequest[] = [];
  for (const name of (await readdir(directory)).filter((n) => n.endsWith('.json')).sort()) {
    // What is no file is no request, and is passed over as one that cannot be read is.
    if (!isFile(join(directory, name))) continue;
    try {
      // Read as text by `String`, where an encoding named it in a word a
      // mutant could empty and JSON.parse read the Buffer as text all the same.
      const request: EscalationRequest = JSON.parse(String(await readFile(join(directory, name))));
      out.push(request);
    } catch {
      // A request that cannot be read is skipped; listing it would list nothing true.
    }
  }
  return out;
}

export async function raiseEscalation(
  workspace: Workspace,
  brief: BriefRow,
  request: { paths: readonly string[]; reason: string; options: readonly EscalationOption[]; recommendation: string | null },
): Promise<{ request: EscalationRequest; memo: string }> {
  const existing = await listEscalations(workspace);
  const id = nextId('E', brief.id, existing.map((e) => e.id));
  const full: EscalationRequest = {
    id,
    brief: brief.id,
    briefFile: brief.file,
    paths: request.paths,
    reason: request.reason,
    options: request.options,
    recommendation: request.recommendation,
    created: new Date().toISOString(),
    branch: workspace.branch,
    head: await revision('HEAD', workspace.root),
  };
  await writeAtomic(join(await escalationDirectory(workspace), `${id}.json`), `${JSON.stringify(full, null, 2)}\n`);
  return { request: full, memo: renderMemo(full) };
}

/**
 * The blob git would store for each of a ruling's paths, as the work tree
 * holds it: what `rule --bind` binds the ruling to. A pattern, and a path
 * git cannot read as a file, cannot be bound (ADR-0006, amended
 * 2026-12-06).
 */
async function contentOf(paths: readonly string[], root: string): Promise<string[]> {
  const pattern = paths.find(isPattern);
  if (pattern !== undefined) throw new UsageError(`rule --bind binds files alone, and ${pattern} is a pattern`);
  return Promise.all(
    paths.map(async (path) => {
      const blob = isFile(join(root, path)) ? await storedBlob(path, root) : null;
      if (blob === null) throw new UsageError(`rule --bind cannot bind ${path}: the work tree holds no file there that git can read`);
      return blob;
    }),
  );
}

/** What `rule` wrote, and what a person has to know of it before signing. */
export interface RecordedRuling {
  readonly id: string;
  readonly file: string;
  readonly row: string;
  readonly content: readonly string[] | null;
  /** The section the row stands in, as the base names it, where the work tree's configuration names another; `null` otherwise. */
  readonly moved: ConfigChange | null;
  /** The other rulings of the brief that HEAD does not hold, which the commit that signs this one signs as well. */
  readonly others: readonly string[];
}

/**
 * Writes a person's ruling into the brief and retires the request. Never
 * commits: the signature is the person's.
 *
 * The row goes under the section that counting reads, the base's, since one
 * under the heading a round has given the section would count for nothing
 * however it is signed. Git is asked for all of it before the row is
 * written, so a ruling that is written is a ruling that is told.
 */
export async function recordRuling(
  workspace: Workspace,
  escalationId: string,
  decision: 'allow' | 'deny',
  note: string,
  reader: DocumentReader,
  bind: boolean,
): Promise<RecordedRuling> {
  const request = (await listEscalations(workspace)).find((candidate) => candidate.id === escalationId.toUpperCase() || candidate.id === escalationId);
  if (request === undefined) throw new UsageError(`no escalation "${escalationId}" is waiting; spec-harness escalate --list shows those that are`);
  const path = join(workspace.root, request.briefFile);
  const text = await readText(path);
  if (text === null) throw new UsageError(`${request.briefFile} cannot be read`);
  const own = workspace.config.rulings.section;
  const [base, before] = await Promise.all([resolveBase(workspace, undefined), show('HEAD', request.briefFile, workspace.root)]);
  const { section = own } = base;
  const where = reader.sectionTables(text, section);
  const id = nextId('R', request.brief, [...readRulings(where.tables).ids, ...[...idsOn(text)].map(([found]) => found)]);
  const content = bind ? await contentOf(request.paths, workspace.root) : null;
  const row = renderRow(id, request.paths, decision, note, content);
  const ruled = addRulingRow(text, section, row, where, bind);
  // A binding that is written and not read is a ruling for any content, so
  // the row is read back before it is written.
  if (content !== null) {
    const read = readRulings(reader.sectionTables(ruled, section).tables).rulings.find((ruling) => ruling.id === readId(id));
    if (JSON.stringify([read?.paths, read?.decision, read?.content]) !== JSON.stringify([request.paths.map(cell), decision, content])) {
      throw new UsageError(`rule --bind cannot bind ruling ${id}: the last table under "${section}" in ${request.briefFile} would not hold it with its content; give that table the header | Ruling | Paths | Decision | Note | Content | and rule again`);
    }
  }
  await writeAtomic(path, ruled);
  // Forced: the request is found by the id it holds, and a file of that
  // name may not be there, as where it was kept under another name or
  // another process retired it in between.
  await rm(join(await escalationDirectory(workspace), `${request.id}.json`), { force: true });
  return { id, file: request.briefFile, row, content, moved: movedSection(base) ?? null, others: notAtHead(text, before, [own, section], reader) };
}

/**
 * The rulings a brief holds and its version at HEAD does not: git commits a
 * file whole, so the commit that signs the one `rule` adds signs them as
 * well. A row HEAD holds with the same parts is no new ruling, whatever its
 * spaces. Both sections are read, the one `rule` writes to and the one the
 * work tree's configuration names, where a round that renames the first has
 * its rows.
 */
function notAtHead(now: string, before: string | null, sections: readonly string[], reader: DocumentReader): string[] {
  const read = (text: string | null, name: string): { readonly id: string; readonly said: string }[] =>
    // mutation-equivalent next-line StringLiteral `''` -> `"Stryker was here!"`: a text of prose alone holds no rulings either
    readRulings(reader.sectionTables(text ?? '', name).tables).rulings.map(({ id, paths, decision, note, content }) => ({ id, said: JSON.stringify([id, paths, decision, note, content]) }));
  const added = sections.flatMap((name) => {
    const held = new Set(read(before, name).map((row) => row.said));
    return read(now, name).filter((row) => !held.has(row.said));
  });
  return [...new Set(added.map((row) => row.id))];
}
