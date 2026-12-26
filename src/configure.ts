/**
 * What `init` writes into each tool's configuration, and what `doctor` says
 * of the result.
 *
 * Pure: `setup.ts` and the command line read the files and ask git, and
 * write what these return, so the unit suite reaches all of it.
 * Each merge keeps what a person wrote and returns `null` when there is
 * nothing to add. Each returns through `kept` (shape.ts), which throws an
 * UnreadShape, a TypeError, where the merge would change the kind of a
 * value the person wrote: replacing it would lose it.
 */

import { isAbsolute, join } from 'node:path';
import { runInNewContext } from 'node:vm';

import { CALLABLE_TOOLS, heldResponse, HOOK_ANSWERED_MS, type Agent } from './hooks.js';
import { literal } from './literal.js';
import { AGENT_FILES, CODEX, describeMiss, existing, isRecord, kept, MCP, NONEMPTY, PATTERNS, PLUGINS, SETTINGS, SPEC_BRIEF, SPEC_GRAPH, type Miss, type Shape } from './shape.js';
import type { AllowedSigner } from './signers.js';
import type { LocalBranch } from './types.js';
import { namedTree, type HookLine } from './usage.js';
import { parseGlobList } from './vendor/spec-core/pattern/index.js';
import { CLAUDE_CODE_MINIMUM, meets, parseVersion, type ClaudeCodeCheck } from './versions.js';

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null;
}

/**
 * A container a merge writes into, where it is an object; anything else
 * reads as none. The merge then writes an object there, and `kept` refuses
 * it for the kind it would change, so what the person wrote stays.
 */
function record(value: unknown): Json {
  return isRecord(value) ? value : {};
}

function sameStrings(value: unknown, expected: readonly string[]): boolean {
  return Array.isArray(value) && value.length === expected.length && value.every((item, index) => item === expected[index]);
}

/**
 * The command line as the project installed it. Claude Code starts a plugin's
 * server in the plugin's own directory and a hook wherever the session
 * stands, so neither can rely on `npx` finding the project's install; and on
 * Windows a server's command is started without a shell, where `npx` is a
 * shim that cannot start at all. `node` and the script's path work
 * everywhere. git's hook runs the same script, from the top of the work
 * tree, where git starts it.
 */
export const BIN = 'node_modules/@spec-family/spec-harness/bin/spec-harness.js';

/** The package the script is in, as a project's package.json names it. */
const PACKAGE = '@spec-family/spec-harness';

/** The project root, as Claude Code substitutes it in a hook's arguments and in a plugin server's. */
export const PROJECT_DIR = '${CLAUDE_PROJECT_DIR}';

/**
 * The project root in a project's own `.mcp.json`. Claude Code expands it
 * there from its own environment, which does not hold it, so it needs a
 * default; `.` is right, since a project's server starts in the project.
 */
export const PROJECT_DIR_OR_HERE = '${CLAUDE_PROJECT_DIR:-.}';

/**
 * The matcher every release wrote: each name the hook reads a file from
 * (hooks.ts). `MultiEdit` is one no supported Claude Code has a tool for,
 * and Claude Code compares a listed name with a tool's exactly, so it starts
 * the hook for nothing there. It stays, since the hook is asked about a name
 * only under a matcher that lets the name through, and it reads this one for
 * whatever still sends it.
 */
const HOOK_MATCHER = 'Edit|Write|MultiEdit|NotebookEdit';

/**
 * A matcher that starts a hook for each of `names` and for no other tool: a
 * pattern anchored at both ends, which Claude Code's hooks reference and
 * Codex's read as a JavaScript regular expression, one that would match
 * anywhere in a tool's name without the anchors. A name `writingTools`
 * takes is made of letters, digits, `_`, `.` and `-` (config.ts), and of
 * them only a `.` means anything else in a pattern; a `-` outside a class
 * is itself. Written as a pattern even where every name is a word, so that
 * no release's reading of a hyphen or a comma among names comes into it
 * ({@link namesReadings}).
 */
export function toolsMatcher(names: readonly string[]): string {
  return `^(?:${names.map((name) => name.replaceAll('.', '\\.')).join('|')})$`;
}

/**
 * A matcher of names, `matcher`, with the tools `writingTools` names added
 * to it, or the matcher as it is where it names none, as every release
 * wrote it (ADR-0005, amended 2026-12-06).
 */
export function withWritingTools(matcher: string, tools: readonly string[]): string {
  return tools.length === 0 ? matcher : toolsMatcher([...matcher.split('|'), ...tools]);
}

/** The event Claude Code runs before a tool call, the only one of the two where a hook can refuse the call. */
const BEFORE = 'PreToolUse';
/** The event after a call that succeeded, where a hook can only tell the model what it wrote. */
const AFTER = 'PostToolUse';
const GUARDED_EVENTS = [BEFORE, AFTER];
/**
 * The event Claude Code runs as a session starts, under which the hook says
 * what would hold every write of it (ADR-0005). Its entry has no matcher:
 * left out, it is every way a session starts.
 */
const AT_START = 'SessionStart';
/**
 * The event Claude Code runs as its main agent finishes a turn, under which
 * the hook reports what the work tree holds where `turnReport` is on
 * (ADR-0005). Its entry has no matcher: the event takes none.
 */
const AT_TURN_END = 'Stop';
const GUARD_ARGS: readonly string[] = Object.freeze([`${PROJECT_DIR}/${BIN}`, 'hook', 'claude']);

/** Where init writes Copilot's hooks, beside any others a repository keeps there. */
export const COPILOT_HOOKS_FILE = '.github/hooks/spec-harness.json';
/** What Copilot is told where it runs init's line in Claude Code's settings and has no guard of its own. */
const COPILOT_UNGUARDED = `spec-harness: Copilot has no guard here; run \`npx --no-install @spec-family/spec-harness init --write\` (or add ${COPILOT_HOOKS_FILE})`;

/**
 * What GitHub Copilot's CLI runs of an entry in Claude Code's project
 * settings, which it reads as well. By its hooks reference (read
 * 2026-12-05), an entry's `bash` and `powershell` are the line it runs,
 * and `command` is copied to both where they are absent; `args` belong to
 * its `exec` alone. So it ran init's `command`, `node`, as a shell line
 * with no script, which reads the question as one and exits 1, and Copilot
 * held every edit. Where Copilot's own file is there, each line exits 0,
 * answers nothing, and the tool runs, guarded by `hook copilot` from that
 * file. Where it is not, the line says so and exits 2, which Copilot reads
 * as a refusal, as it read any exit but 0, so the edit is held as before.
 * The reference gives no directory a line runs in without `cwd`, so the
 * file is looked for where it runs, then at the top of the work tree git
 * names; with no git, it is not found. Claude Code runs `command` and
 * `args` and drops the two keys: measured on 2.1.335, and read in the
 * command hook's schema of 2.1.139, an object that is not strict
 * (ADR-0012, amended 2026-12-05 and 2026-12-06).
 */
const PASS_OVER = Object.freeze({
  bash: `if [ -f ${COPILOT_HOOKS_FILE} ] || { r=$(git rev-parse --show-toplevel 2>/dev/null) && [ -f "$r/${COPILOT_HOOKS_FILE}" ]; }; then exit 0; fi; echo '${COPILOT_UNGUARDED}' >&2; exit 2`,
  powershell: `if ((Test-Path -LiteralPath '${COPILOT_HOOKS_FILE}') -or (($r = git rev-parse --show-toplevel 2>$null) -and (Test-Path -LiteralPath "$r/${COPILOT_HOOKS_FILE}"))) { exit 0 }; [Console]::Error.WriteLine('${COPILOT_UNGUARDED}'); exit 2`,
});

/**
 * The guard as a Claude Code hook: exec form, `args` given, so the project's
 * path is one argument whatever it holds, and no shell is involved; and
 * {@link PASS_OVER}, for Copilot.
 */
export const GUARD_HOOK: Readonly<Json> = Object.freeze({ type: 'command', command: 'node', args: GUARD_ARGS, ...PASS_OVER, timeout: 60 });

/**
 * The hook's entry at the end of a turn: the guard's line, run in the
 * background. Claude Code waits on no part of it, so the turn ends as it
 * would, and it hands the hook's `systemMessage` to Claude as the next
 * turn begins, where from an entry it waits on it shows the person the
 * message instead (the hooks reference,
 * https://code.claude.com/docs/en/hooks, *Run hooks in the background* and
 * *JSON output*, read 2026-10-19).
 */
export const TURN_HOOK: Readonly<Json> = Object.freeze({ ...GUARD_HOOK, async: true });

// bare-name: what 0.1 installed, an npx command found from wherever the
// session stood. Read here so that init replaces it, and never run.
const LEGACY_HOOK = 'npx --no-install spec-harness hook claude';
const LEGACY_SERVER_ARGS = ['--no-install', 'spec-harness', 'mcp'];

/**
 * The script as the releases from 0.1.2 to 0.21.0 wrote it, in the package
 * they were published as until the family moved to the `@spec-family` scope
 * on 2026-10-26 (spec-core's ADR-0005, Names). No release under the new name
 * looks for that package, and a line that names its script starts nothing
 * once it is uninstalled, which Claude Code takes as a hook that failed and
 * lets each write go ahead without. Read here so that init rewrites the lines
 * it wrote with it and doctor says where one stands, and never run.
 */
const EARLIER_BIN = 'node_modules/@descent-vtt/spec-harness/bin/spec-harness.js';
const EARLIER_GUARD_ARGS: readonly string[] = Object.freeze([`${PROJECT_DIR}/${EARLIER_BIN}`, 'hook', 'claude']);

/** What init says it rewrote of the entries an earlier release wrote in Claude Code's settings. */
export const GUARD_MOVED = `the entries an earlier release wrote, which ran ${EARLIER_BIN}, run ${BIN}, where they stand`;

function isGuard(hook: unknown): boolean {
  return isObject(hook) && hook['command'] === 'node' && sameStrings(hook['args'], GUARD_ARGS);
}

function isLegacyGuard(hook: unknown): boolean {
  return isObject(hook) && hook['command'] === LEGACY_HOOK;
}

/** init's entry as the releases from 0.1.2 to 0.21.0 wrote it, under each event they wrote one under. */
function isEarlierGuard(hook: unknown): boolean {
  return isObject(hook) && hook['command'] === 'node' && sameStrings(hook['args'], EARLIER_GUARD_ARGS);
}

/** An entry an earlier release of init wrote that runs the harness another way than init does now. */
function isReleasedGuard(hook: unknown): boolean {
  return isLegacyGuard(hook) || isEarlierGuard(hook);
}

function hooksOf(group: unknown): unknown[] {
  return isObject(group) && Array.isArray(group['hooks']) ? group['hooks'] : [];
}

/** A group with each entry `replaced` says an earlier release wrote put in init's line where it stands, keeping its other fields; the group itself when it has none. */
function upgraded(group: unknown, replaced: (hook: unknown) => boolean): unknown {
  const hooks = hooksOf(group);
  if (!hooks.some(replaced)) return group;
  // Put in as init writes it now, with what has Copilot pass over it, where the entry set neither of its keys.
  return { ...(group as Json), hooks: hooks.map((hook) => (replaced(hook) ? { ...(hook as Json), command: 'node', args: [...GUARD_ARGS], ...(passedOverByNone(hook as Json) ? PASS_OVER : {}) } : hook)) };
}

/** Whether settings hold an entry init wrote before 0.22.0, which runs the script of the earlier scope, under any event init writes one under. */
export function holdsEarlierGuard(settings: unknown): boolean {
  const hooks = field(settings, 'hooks');
  return [...INIT_EVENTS, AT_TURN_END].some((event) => {
    const groups = field(hooks, event);
    return Array.isArray(groups) && groups.some((group) => hooksOf(group).some(isEarlierGuard));
  });
}

/**
 * The tools, of those that write a file and a supported Claude Code can call
 * (hooks.ts), that a group's matcher has Claude Code start the group's hooks
 * for, by its hooks reference
 * (https://code.claude.com/docs/en/hooks, Matcher patterns, read
 * 2026-10-12): left out, empty or `*`, every tool; made of letters, digits,
 * `_`, `-`, spaces, `,` and `|` alone, the tools it names, one between each
 * `|` or `,`; with any other character in it, a JavaScript regular
 * expression that may match anywhere in a tool's name. `null` where the
 * reference does not say, or it cannot be told: a matcher that is neither
 * text nor an array, is no pattern, or is a pattern whose reading runs out
 * its budget.
 *
 * Two things its page on debugging a configuration adds
 * (https://code.claude.com/docs/en/debug-your-config, Check hooks and Check
 * common causes, read 2026-10-14). A matcher that is an array is an entry
 * Claude Code lists as an invalid setting, among the reasons a hook is not
 * loaded and never fires: no tool. And a comma separates names only from
 * {@link COMMA_SINCE} on; its changelog adds that a hyphenated name is
 * matched exactly only from {@link HYPHEN_SINCE} on. So a matcher of names
 * with either in it is read as `matching` has the Claude Code here read it
 * ({@link namesReadings}), and where the readings it may have differ, it
 * cannot be told.
 */
function matchedTools(matcher: unknown, pattern: PatternReader, matching: Matching): readonly string[] | null {
  if (matcher === undefined || matcher === '' || matcher === '*') return CALLABLE_TOOLS;
  if (Array.isArray(matcher)) return [];
  if (typeof matcher !== 'string') return null;
  if (!NAMES.test(matcher)) return pattern(matcher);
  // A reading that cannot be told, or two that differ, leave the matcher one
  // whose tools cannot be told; where every reading comes to the same tools,
  // nothing turns on which the release has.
  const readings = namesReadings(matcher, pattern, matching);
  return readings.every((tools) => sameStrings(tools, readings[0]!)) ? readings[0]! : null;
}

/** A matcher that is a name, or names between `|` and `,`: what the reference compares with a tool's name exactly. */
const NAMES = /^[A-Za-z0-9_\- ,|]*$/;

/** The writing tools a matcher of names lists, one between each `|` or `,`. */
function listedTools(matcher: string): readonly string[] {
  const names = matcher.split(/[|,]/).map((name) => name.trim());
  return CALLABLE_TOOLS.filter((tool) => names.includes(tool));
}

/**
 * The release of Claude Code from which a comma in a matcher separates
 * names as a `|` does. Its page on debugging a configuration (Check hooks,
 * read 2026-10-14) has a comma before it fall through to the reading of a
 * pattern, under which the matcher never matched, and its changelog has the
 * fix under this release: hooks with comma-separated matchers no longer
 * silently never firing.
 */
export const COMMA_SINCE = '2.1.191';

/**
 * The release of Claude Code from which a hyphenated name in a matcher of
 * names is matched exactly. Its changelog
 * (https://code.claude.com/docs/en/changelog, 2.1.195, read 2026-10-18) has,
 * among its fixes, hook matchers with hyphenated identifiers that matched as
 * substrings, and match exactly from this release on; it does not say how
 * the rest of such a matcher was read.
 */
export const HYPHEN_SINCE = '2.1.195';

/**
 * How the Claude Code that runs the hooks reads a matcher of names: as every
 * release from {@link HYPHEN_SINCE} on, and the hooks reference today; as
 * the release named, which is older; or it cannot be told, where the release
 * cannot.
 */
export type Matching = { readonly as: 'today' } | { readonly as: 'older'; readonly release: string } | { readonly as: 'untold' };

/** The reading every release from {@link HYPHEN_SINCE} on has, and what a caller that asks no release is given. */
const TODAY: Matching = { as: 'today' };

/**
 * How the Claude Code doctor asked its release reads a matcher of names. A
 * release that was not asked, or could not be told, leaves the reading
 * untold: asked or not, nothing says which it is.
 */
export function matchingUnder(release: ClaudeCodeCheck | null): Matching {
  if (release === null || release.state === 'unknown') return { as: 'untold' };
  // A release that was told is one whose version was read as one, and the
  // constant is a version, so both parse.
  return meets(parseVersion(release.version)!, parseVersion(HYPHEN_SINCE)!) ? TODAY : { as: 'older', release: release.version };
}

/** Whether `release` reads a comma in `matcher` as part of a pattern: one before {@link COMMA_SINCE}, where the matcher holds one. */
function commaAsPattern(matcher: string, release: string): boolean {
  return matcher.includes(',') && !meets(parseVersion(release)!, parseVersion(COMMA_SINCE)!);
}

/** A matcher of names that holds a comma, as a release before {@link COMMA_SINCE} reads it. */
function commaEarlier(matcher: string, pattern: PatternReader): readonly string[] | null {
  // No tool, where the matcher read as a pattern matches none of the writing
  // tools, which is what the page has such a matcher do; and where it matches
  // one, as `Edit|Write,Bash` matches `Edit`, the page's two sentences, that
  // a comma is read as part of a pattern and that the matcher never matched,
  // disagree, and it cannot be told.
  const read = pattern(matcher);
  return read !== null && read.length === 0 ? read : null;
}

/**
 * Each reading the Claude Code here may have of a matcher of names: the
 * writing tools it lists, or `null` where a reading cannot be told. From
 * {@link HYPHEN_SINCE} on there is one, the names matched exactly. Before
 * {@link COMMA_SINCE} a comma in it makes it a pattern ({@link commaEarlier}).
 * Before {@link HYPHEN_SINCE} a hyphen in it made it match as a substring,
 * and the changelog does not say which way: each name matched exactly but
 * the one with the hyphen, the matcher read as a pattern, which matches
 * anywhere in a tool's name, or its whole text found in a tool's name, which
 * no writing tool's holds, since none has a hyphen. A release that cannot be
 * told may read it any way a release does.
 */
function namesReadings(matcher: string, pattern: PatternReader, matching: Matching): (readonly string[] | null)[] {
  const listed = listedTools(matcher);
  if (matching.as === 'today') return [listed];
  const substring = matcher.includes('-') ? [pattern(matcher), []] : [];
  if (matching.as === 'older') return commaAsPattern(matcher, matching.release) ? [commaEarlier(matcher, pattern)] : [listed, ...substring];
  return [listed, ...(matcher.includes(',') ? [commaEarlier(matcher, pattern)] : []), ...substring];
}

/**
 * How long the reading of one pattern may take, in milliseconds of the
 * clock. A sane matcher is read in about half of one (ADR-0005), so only a
 * pattern that backtracks without end meets it; on a machine under load an
 * ordinary one may, and is then said as one that cannot be told, where an
 * idle machine reads it.
 */
const PATTERN_BUDGET = 100;

/**
 * The writing tools a matcher that is a pattern matches, or `null` where it
 * is no pattern, or its reading runs out its budget.
 *
 * The pattern is a line of a settings file, which arrives with a clone, and
 * one can be written that a test of a few short names never finishes:
 * `^((((([A-Za-z]*)*)*)*)*)*$X` ran for more than ten seconds. Tested as
 * written, one such entry and neither doctor nor init would come back, with
 * no word. So it is made and tested in a context of its own, whose run
 * takes a timeout where a test in this one takes none, and what throws
 * there, a pattern that is none or the stop itself, is a matcher that
 * cannot be told. The shape of a pattern does not say which will: groups in
 * a row backtrack as nested ones do.
 */
function patternTools(source: string, tools: readonly string[] = CALLABLE_TOOLS): readonly string[] | null {
  try {
    const matched: string[] = runInNewContext('tools.filter((tool) => new RegExp(source).test(tool))', { tools, source }, { timeout: PATTERN_BUDGET });
    return matched;
  } catch {
    return null;
  }
}

/** What reads a matcher that is a pattern: the writing tools it matches, or `null` where that cannot be told. */
export type PatternReader = (source: string) => readonly string[] | null;

/**
 * A reader for one run: a pattern is read the first time it is asked of,
 * and answered from that reading after.
 *
 * A reading that runs out its budget costs the whole of it, a settings file
 * can hold one matcher over any number of entries, and init asks of an
 * entry twice, for what doctor says of the file and for what to write into
 * it. Fifty entries under one such pattern were fifty readings, five and a
 * half seconds, and fifty-one for init; they are one. Nothing is spared a
 * file that holds a pattern of its own for each entry.
 *
 * Made where a run begins and handed down, never kept by this module: a
 * reading is of the clock, so one kept past its run would answer for a
 * machine that is busy no longer.
 */
export function patternReader(read: PatternReader = patternTools): PatternReader {
  const known = new Map<string, readonly string[] | null>();
  return (source) => {
    const before = known.get(source);
    if (before !== undefined) return before;
    const tools = read(source);
    known.set(source, tools);
    return tools;
  };
}

/** Whether Claude Code runs a hook's entry in the background, where it waits on no answer of it. */
function inBackground(hook: Json): boolean {
  return hook['async'] === true || hook['asyncRewake'] === true;
}

/**
 * The writing tools whose call Claude Code hands an entry under `event` and
 * waits for it on, or `null` where that cannot be told here. Before a write
 * an entry in the background answers too late to refuse it, so it is waited
 * on for none (the reference, Run hooks in the background). An `if` has the
 * entry started only for the calls its rule matches, in the syntax of a
 * permission rule, which is not read here.
 */
function answered(event: string, matcher: unknown, hook: Json, pattern: PatternReader, matching: Matching): readonly string[] | null {
  if (event === BEFORE && inBackground(hook)) return [];
  if (hook['if'] !== undefined) return null;
  return matchedTools(matcher, pattern, matching);
}

/**
 * `.claude/settings.json`, or the plugin's hooks, with the guard hooks merged
 * in; `null` when they are already there.
 *
 * An event has the guard where Claude Code starts init's own line under it
 * for a write. Where the settings hold another line of the hook that it
 * starts for a write, one `isHook` knows as the hook's by the words after
 * the harness's command, nothing is merged in at all: the line is a
 * person's, a second one beside it would run for every write as well, and
 * init rewrites none but those an earlier release wrote: 0.1's npx command,
 * and the line of 0.1.2 to 0.21.0, whose script is the earlier scope's,
 * under each event it stood under. Without `isHook`, only init's
 * own line is known: the default's `false` and an `undefined` read the same
 * in `some`, so that mutant is equivalent.
 *
 * `pattern` reads a matcher that is a pattern: the run's own reader, where
 * the run has read the file's matchers already ({@link patternReader}).
 * `matching` is how the Claude Code here reads a matcher of names, where
 * the run asked its release ({@link matchingUnder}): a line that
 * release starts for no write is no guard, and init's own is written beside
 * it.
 *
 * `tools` are those `writingTools` names: the matcher of a group init
 * writes starts the hook for them as well ({@link withWritingTools}). A line
 * that guards already is kept as it stands, and `doctor` says what to add
 * to it ({@link describeUnguarded}).
 *
 * It throws an UnreadShape, a TypeError, where `hooks`, `PreToolUse` or
 * `PostToolUse` is there and is not what Claude Code reads: an object, and
 * a list under each event, `null` among them. Replacing either would lose
 * what the person wrote, and filling a `null` is not on Claude Code's page.
 */
export function mergeClaudeSettings(
  current: Json,
  isHook: (words: readonly string[]) => boolean = () => false,
  pattern: PatternReader = patternReader(),
  matching: Matching = TODAY,
  tools: readonly string[] = [],
): Json | null {
  const hooks = record(current['hooks']);
  const theirs = harnessEntries(current).some((entry) => !isGuard(entry.hook) && !isReleasedGuard(entry.hook) && isHook(entry.words) && isStarted(toolsOf(entry, pattern, matching)));
  if (theirs) return null;
  let changed = false;
  const next: Json = { ...hooks };
  for (const event of GUARDED_EVENTS) {
    const listed = hooks[event];
    const before: unknown[] = Array.isArray(listed) ? listed : [];
    const groups = before.map((group) => upgraded(group, isReleasedGuard));
    const replaced = groups.some((group, index) => group !== before[index]);
    const present = harnessEntries({ hooks: { [event]: groups } }).some((entry) => isGuard(entry.hook) && isStarted(toolsOf(entry, pattern, matching)));
    if (!present) groups.push({ matcher: withWritingTools(HOOK_MATCHER, tools), hooks: [{ ...GUARD_HOOK, args: [...GUARD_ARGS] }] });
    if (replaced || !present) {
      next[event] = groups;
      changed = true;
    }
  }
  // The entries 0.19.0 to 0.21.0 wrote as a session starts, and 0.20.0 and
  // 0.21.0 as a turn ends, run the earlier scope's script too, and are
  // init's own beside the two: rewritten where they stand. 0.1 wrote none
  // there, so a line of its npx command under them is a person's.
  for (const event of [AT_START, AT_TURN_END]) {
    const listed = hooks[event];
    if (!Array.isArray(listed)) continue;
    const groups = listed.map((group) => upgraded(group, isEarlierGuard));
    if (groups.some((group, index) => group !== listed[index])) {
      next[event] = groups;
      changed = true;
    }
  }
  return kept(SETTINGS, current, changed ? { ...current, hooks: next } : null);
}

/**
 * Settings with init's entry under `SessionStart` added beside its two, or
 * `null` where it is not to be: where init's own line does not stand
 * under both `PreToolUse` and `PostToolUse`, a file init writes no hook
 * into or one it has yet to complete; and where a line of the hook stands
 * under `SessionStart` already, init's or one `isHook` knows, which would
 * say the same twice (ADR-0012). It throws an UnreadShape where
 * `SessionStart` is there and is not a list.
 */
export function withSessionStart(settings: Json, isHook: (words: readonly string[]) => boolean): Json | null {
  const hooks = record(settings['hooks']);
  const own = GUARDED_EVENTS.every((event) => harnessEntries({ hooks: { [event]: hooks[event] } }).some((entry) => isGuard(entry.hook)));
  if (!own || startsSessions(settings, isHook)) return null;
  const listed = hooks[AT_START];
  return kept(SETTINGS, settings, { ...settings, hooks: { ...hooks, [AT_START]: [...(Array.isArray(listed) ? listed : []), { hooks: [{ ...GUARD_HOOK, args: [...GUARD_ARGS] }] }] } });
}

/** The events init writes its own line under. */
const INIT_EVENTS: readonly string[] = [BEFORE, AFTER, AT_START];

/**
 * Settings with `onFailure: "block"` on each of init's own entries, under
 * the three events it writes them under, or `null` where each has it
 * already: `init --block-on-failure`. Claude Code's hooks reference
 * (https://code.claude.com/docs/en/hooks, Block the action when a hook
 * fails, read 2026-10-19) has the field read by Claude Code 2.1.295 and
 * later, and a failure under it, a hook that cannot start or that reaches
 * its timeout among them, do what exit 2 does on its event: before a write,
 * hold it. What a release before 2.1.295 does with the key is on no page, so
 * init writes it only where it is asked to (ADR-0012). An entry a person
 * wrote is theirs, and is left as it is. It throws an UnreadShape where an
 * entry of init's holds an `onFailure` that is not a string.
 */
export function withOnFailure(settings: Json): Json | null {
  const hooks = record(settings['hooks']);
  const unblocked = (hook: unknown): boolean => isGuard(hook) && (hook as Json)['onFailure'] !== 'block';
  const next: Json = { ...hooks };
  let changed = false;
  for (const event of INIT_EVENTS) {
    const groups = hooks[event];
    if (!Array.isArray(groups) || !groups.some((group) => hooksOf(group).some(unblocked))) continue;
    next[event] = groups.map((group) => (hooksOf(group).some(unblocked) ? { ...(group as Json), hooks: hooksOf(group).map((hook) => (unblocked(hook) ? { ...(hook as Json), onFailure: 'block' } : hook)) } : group));
    changed = true;
  }
  return kept(SETTINGS, settings, changed ? { ...settings, hooks: next } : null);
}

/** Whether an entry is init's own and has Copilot run its line, `node` alone: one with neither key of {@link PASS_OVER}. */
function runByCopilot(hook: unknown): boolean {
  return isGuard(hook) && isObject(hook) && hook['type'] === 'command' && passedOverByNone(hook);
}

/** Whether an entry sets neither key of {@link PASS_OVER}: one that sets either is the person's, whatever it says. */
function passedOverByNone(hook: Json): boolean {
  return hook['bash'] === undefined && hook['powershell'] === undefined;
}

/**
 * Settings with {@link PASS_OVER} on each of init's own entries that has
 * neither of its keys, under every event init writes one under, or `null`
 * where none lacks them: entries an earlier release wrote. One with either
 * key set is the person's, and is left as it is (ADR-0012).
 */
export function withPassOver(settings: Json): Json | null {
  const hooks = record(settings['hooks']);
  const next: Json = { ...hooks };
  let changed = false;
  for (const event of [...INIT_EVENTS, AT_TURN_END]) {
    const groups = hooks[event];
    if (!Array.isArray(groups) || !groups.some((group) => hooksOf(group).some(runByCopilot))) continue;
    next[event] = groups.map((group) => (hooksOf(group).some(runByCopilot) ? { ...(group as Json), hooks: hooksOf(group).map((hook) => (runByCopilot(hook) ? { ...(hook as Json), ...PASS_OVER } : hook)) } : group));
    changed = true;
  }
  return kept(SETTINGS, settings, changed ? { ...settings, hooks: next } : null);
}

/** The settings files of the repository that GitHub Copilot's CLI reads as well as Claude Code. */
const COPILOT_READS: readonly string[] = ['.claude/settings.json', '.claude/settings.local.json'];

/** Whether an entry is init's own and carries {@link PASS_OVER} as init writes it. */
function passedOverByInit(hook: unknown): boolean {
  return isGuard(hook) && isObject(hook) && hook['bash'] === PASS_OVER.bash && hook['powershell'] === PASS_OVER.powershell;
}

/**
 * What is said of a line in a file Copilot reads, where an entry of it is
 * init's own without {@link PASS_OVER}, or with it and no file of
 * Copilot's own to pass over to, or `null`. A note: Claude Code is guarded
 * as before, and the edits Copilot holds are not let through.
 */
function describeCopilot(where: string, file: string, entries: readonly HarnessEntry[], copilotHere: boolean): string | null {
  if (!COPILOT_READS.includes(file)) return null;
  if (entries.some((entry) => runByCopilot(entry.hook))) {
    return `${where}: GitHub Copilot, which reads this file, runs the line as node alone and holds every edit: spec-harness init --write adds what has it pass over the line where ${COPILOT_HOOKS_FILE} is there, so that hook copilot guards its edits`;
  }
  if (copilotHere || !entries.some((entry) => passedOverByInit(entry.hook))) return null;
  return `${where}: GitHub Copilot, which reads this file, holds every edit until ${COPILOT_HOOKS_FILE} is there, its own guard: spec-harness init --write writes it where .github/hooks is a directory`;
}

/**
 * Whether settings have Claude Code start the hook as a session starts: an
 * entry under `SessionStart` whose line is init's, or one `isHook` knows
 * as the hook's. Its matcher is not read: one that names some of the ways a
 * session starts has the check made for those.
 */
export function startsSessions(settings: unknown, isHook: (words: readonly string[]) => boolean): boolean {
  const groups = field(field(settings, 'hooks'), AT_START);
  if (!Array.isArray(groups)) return false;
  return groups.some((group) => hooksOf(group).some((hook) => isObject(hook) && (isGuard(hook) || knownAs(hook, isHook))));
}

/**
 * Settings with init's entry under `Stop` added, or `null` where a line
 * of the hook stands there already, init's or one `isHook` knows, which
 * would report the turn twice (ADR-0012). It throws an UnreadShape where
 * `hooks` or its `Stop` is there and is not what Claude Code reads.
 */
export function withTurnReport(settings: Json, isHook: (words: readonly string[]) => boolean): Json | null {
  if (reportsTurns(settings, isHook)) return null;
  const hooks = record(settings['hooks']);
  const listed = hooks[AT_TURN_END];
  return kept(SETTINGS, settings, { ...settings, hooks: { ...hooks, [AT_TURN_END]: [...(Array.isArray(listed) ? listed : []), { hooks: [{ ...TURN_HOOK, args: [...GUARD_ARGS] }] }] } });
}

/** Whether settings have Claude Code start the hook as a turn ends: an entry under `Stop` whose line is init's, or one `isHook` knows as the hook's. */
export function reportsTurns(settings: unknown, isHook: (words: readonly string[]) => boolean): boolean {
  const groups = field(field(settings, 'hooks'), AT_TURN_END);
  if (!Array.isArray(groups)) return false;
  return groups.some((group) => hooksOf(group).some((hook) => isObject(hook) && (isGuard(hook) || knownAs(hook, isHook))));
}

/** Whether `isHook` knows an entry's line as the hook's. */
function knownAs(hook: Json, isHook: (words: readonly string[]) => boolean): boolean {
  const written = writtenHook(hook);
  return written !== null && isHook(written.words);
}

/**
 * What doctor notes where settings hold the guard hooks and none under
 * `SessionStart`: what would hold every write is said at the first write,
 * which it holds, and not as the session starts.
 */
export const NO_SESSION_START =
  'note: no settings file has Claude Code start the hook as a session starts, so a configuration that does not load, or a brief named that spec-brief does not list, is said only at the first write, which it holds: spec-harness init --write adds the entry beside the two it wrote';

/**
 * What doctor notes where `turnReport` is on and no settings file has Claude
 * Code start the hook as a turn ends: the report the configuration asks for
 * is made at no turn's end. The plugin brings no entry for it (ADR-0012).
 */
export const NO_TURN_END = `note: "turnReport" is on, and no settings file has Claude Code start the hook as a turn ends, so no turn's end is reported: spec-harness init --write adds the entry beside init's, and says where it goes where the plugin brings the guard hooks`;

/**
 * What doctor notes, run in a linked worktree, of the spec-harness the
 * hook's line runs: the one installed where `${CLAUDE_PROJECT_DIR}` points,
 * which is this work tree in a session started in it, and the main
 * checkout in a worktree session of the desktop app's, where Claude Code
 * reads the hooks from the main checkout's root and points the placeholder
 * at it (its worktrees page, What worktrees share with the main checkout,
 * read 2026-10-19). Said where the two are not one release, `null` for
 * none, and `null` where they are. A note: from 0.19.0 on either decides a
 * write by the work tree that holds it, so it says which release answers,
 * not where a write is decided.
 */
export function describeInstalls(main: string, there: string | null, here: string | null): string | null {
  if (there === here) return null;
  const release = (version: string | null): string => (version === null ? 'none' : version);
  return `note: this is a linked worktree of ${main}, and the hook's line runs the spec-harness installed where \${CLAUDE_PROJECT_DIR} points: this work tree's, ${release(here)}, in a session started here, and ${main}'s, ${release(there)}, in one started there, as a worktree session of the desktop app is`;
}

/** The server's entry, reading the project at `projectDir`: {@link PROJECT_DIR} for the plugin, {@link PROJECT_DIR_OR_HERE} for a project. */
export function mcpServer(projectDir: string): Json {
  return { command: 'node', args: [`${projectDir}/${BIN}`, 'mcp', '--root', projectDir] };
}

function isLegacyServer(server: unknown): boolean {
  return isObject(server) && server['command'] === 'npx' && sameStrings(server['args'], LEGACY_SERVER_ARGS);
}

const EARLIER_SERVER_ARGS: readonly string[] = Object.freeze([`${PROJECT_DIR_OR_HERE}/${EARLIER_BIN}`, 'mcp', '--root', PROJECT_DIR_OR_HERE]);

/** The server's entry in a project's `.mcp.json` as the releases from 0.1.2 to 0.21.0 wrote it, with the earlier scope's script. */
function isEarlierServer(server: unknown): boolean {
  return isObject(server) && server['command'] === 'node' && sameStrings(server['args'], EARLIER_SERVER_ARGS);
}

/** Whether a project's `.mcp.json` registers the server as a release before 0.22.0 wrote it, with the earlier scope's script. */
export function holdsEarlierServer(mcp: unknown): boolean {
  return isEarlierServer(field(field(mcp, 'mcpServers'), 'spec-harness'));
}

/** What init says it rewrote of the server's entry an earlier release wrote. */
export const SERVER_MOVED = `the entry an earlier release wrote, which ran ${EARLIER_BIN}, runs ${BIN}`;

/**
 * A project's `.mcp.json` with the harness's server merged in, or `null` when
 * one is registered. A server registered under the name some other way is
 * the person's, and stays; an entry an earlier release wrote, 0.1's npx
 * entry or the line of 0.1.2 to 0.21.0 with the earlier scope's script, is
 * replaced, keeping its other fields.
 *
 * It throws an UnreadShape, a TypeError, where `mcpServers` is there and is
 * not an object, `null` among them: replacing it would lose what the
 * person wrote.
 */
export function mergeMcp(current: Json): Json | null {
  const servers = record(current['mcpServers']);
  const entry = servers['spec-harness'];
  if ('spec-harness' in servers && !isLegacyServer(entry) && !isEarlierServer(entry)) return null;
  return kept(MCP, current, { ...current, mcpServers: { ...servers, 'spec-harness': { ...(entry as Json | undefined), ...mcpServer(PROJECT_DIR_OR_HERE) } } });
}

/**
 * The script, from the top of the project, that an agent's hook entry runs
 * where the agent gives the entry no variable naming the project, as Claude
 * Code's `${CLAUDE_PROJECT_DIR}` does.
 */
const PROJECT_SCRIPT = 'node_modules/@spec-family/spec-harness/bin/spec-harness.js';

/**
 * What the line of an agent that names no project's directory has node do:
 * run the nearest install, in the session's directory or above it, as if the
 * line had named its script, and refuse the write where there is none or
 * where the script ends in a failure. Each of these agents runs the tool
 * where its hook fails, so a line that only finds no script guards nothing.
 * It asks git nothing: where git names no work tree the guard itself holds
 * the write and says why, which it can do once it runs (ADR-0005, amended
 * 2026-12-24; ADR-0012, amended 2026-12-24).
 *
 * The refusal is the one the hook prints, in the agent's own form, with exit
 * 0: Windows PowerShell and PowerShell 7 end with 1 where the program of a
 * `-Command` ended with 2, and these agents read 1 as a hook that failed.
 * Nothing that can fail stands before the listener that prints it, the
 * session's directory among it, which may have been deleted.
 * `-e` and its text leave `process.execArgv` because the hook starts the
 * process that decides with it (limit.ts), which would run the text again.
 * The text holds no quote of either kind, so a shell's own hold it whole.
 */
function walk(agent: Agent): string {
  const refusal = heldResponse(agent, 'cannot check this write: @', 'a person has to install the packages of the project')
    .stdout.trim()
    .replace(/"(\w+)":/g, '$1:')
    .replaceAll('"', '`')
    .replaceAll('@', '${w}');
  return [
    `const f=require(\`fs\`),p=require(\`path\`),n=\`${PROJECT_SCRIPT}\`;let w=\`spec-harness ended without an answer\`,s;`,
    `process.on(\`exit\`,(c)=>{if(c){f.writeSync(1,JSON.stringify(${refusal}));process.exitCode=0}});`,
    'for(let d=process.cwd(),u;!f.existsSync(s=p.join(d,n));d=u)if((u=p.dirname(d))===d){w=`spec-harness is not installed in this directory or above it`;process.exit(2)}',
    'process.execArgv.splice(0);process.argv.splice(1,0,s);import(require(`url`).pathToFileURL(s))',
  ].join('');
}

/** The line for bash, zsh and PowerShell, which read nothing inside single quotes. */
function agentLine(agent: Agent): string {
  return `node -e '${walk(agent)}' hook ${agent}`;
}

/** The line for cmd.exe, which knows double quotes alone. */
function agentLineForCmd(agent: Agent): string {
  return `node -e "${walk(agent)}" hook ${agent}`;
}

/**
 * Each key of an entry, what an init before 0.30.1 wrote there, and what
 * stands there now. It wrote a line that asked git where the project is, and
 * for cmd.exe one that found the script from the top of the project alone.
 */
function replacedLines(agent: Agent): readonly (readonly [string, string, string])[] {
  return [
    ['command', `node "$(git rev-parse --show-toplevel)/${PROJECT_SCRIPT}" hook ${agent}`, agentLine(agent)],
    ['commandWindows', `node ${PROJECT_SCRIPT} hook ${agent}`, agentLineForCmd(agent)],
  ];
}

/** An entry, or a group of them, with each line an earlier init wrote replaced; everything else as the person has it. */
function withLinesReplaced(entry: unknown, agent: Agent): unknown {
  if (!isRecord(entry)) return entry;
  const next: Json = { ...entry };
  for (const [key, before, now] of replacedLines(agent)) if (entry[key] === before) next[key] = now;
  if (Array.isArray(entry['hooks'])) next['hooks'] = entry['hooks'].map((hook) => withLinesReplaced(hook, agent));
  return next;
}

/**
 * The list of an agent's event with the guard in it: `item` added at its end,
 * or, where an entry runs the guard already, the lines an earlier init wrote
 * replaced; `null` where that leaves the list as it is.
 */
function listWithGuard(before: readonly unknown[], runs: boolean, item: Readonly<Json>, agent: Agent): readonly unknown[] | null {
  if (!runs) return [...before, item];
  const next = before.map((entry) => withLinesReplaced(entry, agent));
  return JSON.stringify(next) === JSON.stringify(before) ? null : next;
}

/** The tools Codex's group is started before (CODEX_GROUP). */
const CODEX_MATCHER = 'apply_patch|Bash|Edit|Write';

/**
 * Codex's PreToolUse group, as its hooks reference has an entry
 * (learn.chatgpt.com/docs/hooks, read 2026-11-12): `command` is one string,
 * which Codex runs through `$SHELL -lc` from the session's directory, and
 * `commandWindows` through `cmd.exe /C`. Both look for the install from there
 * up ({@link walk}), so a session started below the project's top runs the
 * guard all the same. The matcher is names alone, read by Codex as an exact match
 * of one: `apply_patch`, which `Edit` and `Write` select too, and `Bash`,
 * since Codex applies a patch a shell command hands `apply_patch` in a
 * heredoc. Sixty seconds, as init gives Claude Code's entry: Codex runs
 * the tool when the hook runs past its timeout.
 */
export const CODEX_GROUP: Readonly<Json> = Object.freeze({
  matcher: CODEX_MATCHER,
  hooks: [
    {
      type: 'command',
      command: agentLine('codex'),
      commandWindows: agentLineForCmd('codex'),
      timeout: 60,
    },
  ],
});

/**
 * Codex's group with the tools `writingTools` names added to its matcher,
 * which Codex's hooks reference (read 2026-12-06) has as "a regex string"
 * applied to the tool's name ({@link withWritingTools}); {@link CODEX_GROUP}
 * where it names none.
 */
export function codexGroup(tools: readonly string[]): Readonly<Json> {
  return { ...CODEX_GROUP, matcher: withWritingTools(CODEX_MATCHER, tools) };
}

/** Whether an entry of Codex's runs `hook codex`, by the words on its command. */
function runsCodexHook(entry: unknown): boolean {
  const command = field(entry, 'command');
  return typeof command === 'string' && command.includes('spec-harness') && command.includes('hook codex');
}

/**
 * A project's `.codex/hooks.json` with the guard's group added under
 * PreToolUse; where a group there runs `hook codex` already, with the line
 * of an earlier init replaced, or `null` where it holds none.
 * The group's matcher names `tools`, those `writingTools` names, as
 * well. It throws an UnreadShape where `hooks` or its `PreToolUse` is in
 * a shape Codex's reference does not give, `null` among them, which init
 * leaves to the person.
 */
export function mergeCodexHooks(current: Json, tools: readonly string[] = []): Json | null {
  const hooks = record(current['hooks']);
  const listed = hooks['PreToolUse'];
  const before: unknown[] = Array.isArray(listed) ? listed : [];
  const runs = before.some((group) => {
    const entries = field(group, 'hooks');
    return Array.isArray(entries) && entries.some(runsCodexHook);
  });
  const next = listWithGuard(before, runs, codexGroup(tools), 'codex');
  return next === null ? null : kept(CODEX, current, { ...current, hooks: { ...hooks, PreToolUse: next } });
}

/**
 * The file Copilot reads its hooks from, init's own under `.github/hooks`
 * (Copilot's hooks reference, docs.github.com/en/copilot/reference/hooks-reference,
 * read 2026-11-12): its cloud agent reads `bash` or `command` and its CLI
 * `powershell` on Windows, each from `cwd`, the top of the repository;
 * Copilot runs the tool when the hook runs past `timeoutSec`, 30 where none
 * is given, so it is given 60, as Claude Code's entry is; and its cloud
 * agent reads the file from the repository's default branch.
 */
export const COPILOT_HOOKS: Readonly<Json> = Object.freeze({
  version: 1,
  hooks: {
    preToolUse: [
      {
        type: 'command',
        bash: `node ${PROJECT_SCRIPT} hook copilot`,
        powershell: `node ${PROJECT_SCRIPT} hook copilot`,
        cwd: '.',
        timeoutSec: 60,
      },
    ],
  },
});

/** Whether an entry, or a group's entry, runs `hook <agent>`, by the words on its command, and by one `which` takes. */
function runsAgentHook(agent: string, which: (command: string) => boolean = () => true): (entry: unknown) => boolean {
  const runs = (hook: unknown): boolean => {
    const command = field(hook, 'command');
    return typeof command === 'string' && command.includes('spec-harness') && command.includes(`hook ${agent}`) && which(command);
  };
  return (entry) => {
    const hooks = field(entry, 'hooks');
    return runs(entry) || (Array.isArray(hooks) && hooks.some(runs));
  };
}

/** A hooks file whose guard is one line for a shell, and where its list stands. */
export interface HooksFile {
  readonly agent: Agent;
  /** The agent, as its documentation names it. */
  readonly name: string;
  /** The file, from the repository's top. */
  readonly file: string;
  /** Where the event's list stands: under `hooks`, or at the top of the file. */
  readonly under: 'hooks' | null;
  readonly event: string;
}

/** Codex's, which has a merge of its own ({@link mergeCodexHooks}). */
export const CODEX_HOOKS: HooksFile = { agent: 'codex', name: 'Codex', file: '.codex/hooks.json', under: 'hooks', event: 'PreToolUse' };

/**
 * The file of another agent's hooks init writes into, where the agent's
 * directory is, and what it adds: the event's list, under `hooks` or at the
 * top of the file, and the item the guard is in it (ADR-0012, amended
 * 2026-12-05). Sixty seconds each, as Claude Code's entry: every one of the
 * three runs the tool when the hook runs past its timeout. Its line is one
 * string, which bash and PowerShell both read, since Cursor runs its hooks
 * through PowerShell on Windows and Gemini CLI through `bash -c` or
 * PowerShell, and neither documents a list of arguments.
 */
export interface AgentHooks extends HooksFile {
  readonly agent: 'cursor' | 'gemini' | 'devin';
  /** The directory that says the repository keeps the agent's configuration. */
  readonly directory: string;
  readonly item: Readonly<Json>;
  /** What else a file init makes holds, beside the event's list. */
  readonly fresh: Readonly<Json>;
}

export const AGENT_HOOKS: readonly AgentHooks[] = [
  {
    // Cursor's project hooks (docs.grok.com/build/agents-window/hooks, read
    // 2026-12-05): a flat list under `hooks`, `version` 1 required, the
    // timeout in seconds; every edit comes as `Write`.
    agent: 'cursor',
    name: 'Cursor',
    directory: '.cursor',
    file: '.cursor/hooks.json',
    under: 'hooks',
    event: 'preToolUse',
    item: Object.freeze({ command: agentLine('cursor'), matcher: 'Write', timeout: 60 }),
    fresh: Object.freeze({ version: 1 }),
  },
  {
    // Gemini CLI's project settings (google-gemini/gemini-cli docs/hooks,
    // read 2026-12-05): groups under `hooks`, the timeout in milliseconds.
    agent: 'gemini',
    name: 'Gemini CLI',
    directory: '.gemini',
    file: '.gemini/settings.json',
    under: 'hooks',
    event: 'BeforeTool',
    item: Object.freeze({ matcher: 'write_file|replace', hooks: [{ type: 'command', name: 'spec-harness', command: agentLine('gemini'), timeout: 60_000 }] }),
    fresh: Object.freeze({}),
  },
  {
    // Devin's project hooks (docs.devin.ai/cli/extensibility/hooks, read
    // 2026-12-05): the whole file is the hooks object, the timeout in seconds.
    agent: 'devin',
    name: 'Devin',
    directory: '.devin',
    file: '.devin/hooks.v1.json',
    under: null,
    event: 'PreToolUse',
    item: Object.freeze({ matcher: 'write|edit|apply_patch|notebook_edit', hooks: [{ type: 'command', command: agentLine('devin'), timeout: 60 }] }),
    fresh: Object.freeze({}),
  },
];

/**
 * An agent's hooks file with the guard's item added to the event's list;
 * where an item there runs `hook <agent>` already, with the line of an
 * earlier init replaced, or `null` where it holds none. It throws an
 * UnreadShape where the container, or the list, is in a shape the agent's
 * reference does not give, `null` among them, which init leaves to the
 * person.
 */
export function mergeAgentHooks(current: Json, hooks: AgentHooks): Json | null {
  const container = hooks.under === null ? current : record(current[hooks.under]);
  const events = container[hooks.event];
  const before: unknown[] = Array.isArray(events) ? events : [];
  const next = listWithGuard(before, before.some(runsAgentHook(hooks.agent)), hooks.item, hooks.agent);
  if (next === null) return null;
  const listed = { ...container, [hooks.event]: next };
  const base = Object.keys(current).length === 0 ? { ...hooks.fresh } : current;
  return kept(AGENT_FILES[hooks.agent], current, hooks.under === null ? { ...base, ...listed } : { ...base, [hooks.under]: listed });
}

/** Whether an entry of a hooks file's event runs `hook <agent>`, by a command `which` takes. */
function runsGuard(current: unknown, hooks: HooksFile, which?: (command: string) => boolean): boolean {
  const listed = field(hooks.under === null ? current : field(current, hooks.under), hooks.event);
  return Array.isArray(listed) && listed.some(runsAgentHook(hooks.agent, which));
}

/** Whether an agent's hooks file runs `hook <agent>` under its event: what doctor says of a directory the agent keeps. */
export function agentGuarded(current: unknown, hooks: HooksFile): boolean {
  return runsGuard(current, hooks);
}

/**
 * What doctor says of a hooks file whose guard asks git where the project
 * is, by the line of an init before 0.30.1 or one changed by hand; `null`
 * where none does.
 */
export function describeLineThroughGit(current: unknown, hooks: HooksFile): string | null {
  if (!runsGuard(current, hooks, (command) => command.includes('git rev-parse'))) return null;
  return `the line of ${hooks.file} asks git where the project is, and where git names no work tree it runs no guard, which ${hooks.name} reads as leave to write: spec-harness init --write replaces the line init wrote; where it was changed by hand, take its entry out first`;
}

/** What doctor says of a directory an agent keeps whose hooks file runs no hook of the guard's, or `null`. */
export function describeAgentUnguarded(hooks: AgentHooks): string {
  return `${hooks.directory} is here, and ${hooks.file} runs no spec-harness hook under ${hooks.event}, so no hook of its own guards ${hooks.name}'s writes: spec-harness init --write adds hook ${hooks.agent}`;
}

/** A key of a file read as JSON; a file that is missing, or is not a JSON object, holds nothing. */
function field(file: unknown, key: string): unknown {
  return isObject(file) ? file[key] : undefined;
}

/** The harness's command on a line: its script, or its name, alone or at the end of a path. */
function isLauncher(word: string): boolean {
  const name = word.split(/[\\/]/).at(-1);
  return name === 'spec-harness' || name === 'spec-harness.js';
}

/** Anything in a word that a shell reads before the program is handed it: a quote, a variable, an operator, a pattern. */
const SHELL_READS = /[^A-Za-z0-9_./:=@%+,-]/;

/** A line of the harness's in Claude Code's settings: what follows its command there. */
export interface WrittenHook {
  /** The events whose hooks hold the line, of the two the guard answers. */
  readonly events: readonly string[];
  /** What follows the harness's command, word for word as written. */
  readonly words: readonly string[];
  /**
   * Whether a shell reads those words first, and can change them: a line
   * with no `args`, which Claude Code hands to a shell, holding a quote, a
   * variable or anything else a shell rewrites. What the hook is handed is
   * then the shell's to say. With `args`, Claude Code hands each word over
   * as it stands.
   */
  readonly shell: boolean;
  /** Whether the entry sets `onFailure` to `"block"`. */
  readonly blocks: boolean;
  /**
   * The word that names the harness, its script's path or its name, as
   * written, and whether a shell reads it first: an entry with no `args`.
   * Entries that name the harness in two ways are two lines.
   */
  readonly launcher: { readonly word: string; readonly shell: boolean };
  /**
   * What the entry has for `type` where that is not `"command"`, as it is
   * said of the line: none at all, or a word the reference does not list.
   * Whether Claude Code runs such an entry cannot be told. `null` for an
   * entry it runs as a command.
   */
  readonly untyped: string | null;
}

/**
 * The handler types that are no command, by Claude Code's hooks reference
 * (https://code.claude.com/docs/en/hooks, Hook handler fields, read
 * 2026-10-12): an entry of one sends a request, calls a tool of an MCP
 * server, or asks a model or an agent. It runs no command, the harness's or
 * any other, whatever else the entry holds.
 */
const OTHER_HANDLERS: readonly unknown[] = ['http', 'mcp_tool', 'prompt', 'agent'];

/**
 * The line of an entry that runs the harness, or `null` for one that does
 * not. Only an entry Claude Code runs as a command is one: the reference
 * has `type` as a field every entry must have, with `"command"` for a
 * command and four other words, and says nothing of an entry with none or
 * with another word, which is kept, and said as one that cannot be told.
 */
function writtenHook(hook: Json): Line | null {
  const { command, args, type } = hook;
  if (typeof command !== 'string' || OTHER_HANDLERS.includes(type)) return null;
  let line: string[];
  // Without arguments the line is a shell's, which splits it at its spaces:
  // at each one here, and what stands between two of them is no word.
  if (args === undefined) line = command.split(/\s/).filter((word) => word !== '');
  else if (Array.isArray(args) && args.every((arg): arg is string => typeof arg === 'string')) line = [command, ...args];
  // Arguments that are not all text are no line Claude Code can start.
  else return null;
  const shell = args === undefined;
  // A quote around the path of the command is the shell's, dropped to know the command by.
  const at = line.findIndex((word) => isLauncher(shell ? word.replace(/["']/g, '') : word));
  if (at === -1) return null;
  const words = line.slice(at + 1);
  const untyped = type === 'command' ? null : type === undefined ? 'no "type"' : `the "type" ${JSON.stringify(type)}`;
  return { words, shell: shell && words.some((word) => SHELL_READS.test(word)), blocks: hook['onFailure'] === 'block', untyped, launcher: { word: line[at]!, shell } };
}

/**
 * Every line in Claude Code's settings that runs the harness, under the two
 * events the guard answers: a line that stands under both, as init writes
 * it, is one line. Whose line each is, the guard's or another command's, is
 * the reader's to say (usage.ts): this knows the harness by its command
 * alone.
 */
export function writtenHooks(settings: unknown): WrittenHook[] {
  const found: { events: string[]; words: readonly string[]; shell: boolean; blocks: boolean; untyped: string | null; launcher: WrittenHook['launcher'] }[] = [];
  for (const { event, words, shell, blocks, untyped, launcher } of harnessEntries(settings)) {
    const same = found.find((other) => sameLine(other, { words, shell, blocks, untyped, launcher }));
    if (same === undefined) found.push({ events: [event], words, shell, blocks, untyped, launcher });
    else if (!same.events.includes(event)) same.events.push(event);
  }
  return found;
}

type Line = Omit<WrittenHook, 'events'>;

function sameLine(one: Line, other: Line): boolean {
  // `shell` is not compared: it follows from whether a shell reads the
  // launcher and from the words after it, which are.
  return (
    one.blocks === other.blocks &&
    one.untyped === other.untyped &&
    one.launcher.word === other.launcher.word &&
    one.launcher.shell === other.launcher.shell &&
    sameStrings(one.words, other.words)
  );
}

/**
 * Where doctor looks for the script a line runs: each directory
 * `${CLAUDE_PROJECT_DIR}` can name as a session starts, which Claude Code
 * fills in, in either form, and how a file is told to stand at a path.
 */
export interface ScriptPlaces {
  readonly projects: readonly string[];
  readonly isFile: (path: string) => boolean;
}

/**
 * What is said of the script a line runs: `absent` where it is in none of
 * the places it can name, `untold` where that cannot be told here, and
 * `null` where it is in one. It cannot be told of a word a shell reads
 * before it runs anything, of a relative path, which is read from
 * wherever the session stands as the hook starts, or of a name a program
 * finds by itself (npx's package, a command on `PATH`). Each of those was
 * passed over, as a script that is there is; it is said now, failing
 * nothing, so that a line doctor cannot check is not read as one it did.
 */
function scriptOf(launcher: WrittenHook['launcher'], places: ScriptPlaces): { readonly state: 'absent' | 'untold'; readonly said: string } | null {
  const paths = [...new Set(places.projects.map((project) => launcher.word.split(PROJECT_DIR).join(project)))];
  const word = launcher.word;
  if (paths.some((path) => launcher.shell && SHELL_READS.test(path))) {
    return { state: 'untold', said: `it runs ${word}, which a shell reads before the hook starts, so whether its script is there cannot be told here: written with "args", as init writes it, each word is looked for as it stands` };
  }
  if (paths.some((path) => !isAbsolute(path))) {
    // A package's name, scoped or not, is a name, whatever separator it holds.
    const how = word.startsWith('@') || !/[\\/]/.test(word) ? 'a name the program before it finds by itself' : 'a path read from wherever the session stands as the hook starts';
    return { state: 'untold', said: `it runs ${word}, ${how}, so whether its script is there cannot be told here: name it from \${CLAUDE_PROJECT_DIR}, as init writes it` };
  }
  if (paths.some((path) => places.isFile(path))) return null;
  return { state: 'absent', said: paths.length === 1 ? `the script it runs, ${paths[0]}, is not there` : `the script it runs is in neither place \${CLAUDE_PROJECT_DIR} can name, ${paths.join(' or ')}` };
}

/** An entry that runs the harness: its line, where it stands, and what decides whether Claude Code starts it there. */
interface HarnessEntry extends Line {
  readonly event: string;
  /** The matcher of the entry's group, as written; `undefined` where the group has none. */
  readonly matcher: unknown;
  readonly hook: Json;
}

/**
 * The writing tools whose call an entry is handed and waited on for, or
 * `null` where that cannot be told. Read where it is asked for and no
 * sooner: a matcher that is a pattern can cost its whole budget.
 */
function toolsOf(entry: HarnessEntry, pattern: PatternReader, matching: Matching): readonly string[] | null {
  return answered(entry.event, entry.matcher, entry.hook, pattern, matching);
}

/** Every entry that runs the harness under the two events the guard answers, in the order the settings hold them. */
function harnessEntries(settings: unknown): HarnessEntry[] {
  const hooks = field(settings, 'hooks');
  if (!isObject(hooks)) return [];
  return GUARDED_EVENTS.flatMap((event) => {
    const groups = hooks[event];
    if (!Array.isArray(groups)) return [];
    return groups.flatMap((group) =>
      hooksOf(group).flatMap((hook): HarnessEntry[] => {
        if (!isObject(hook)) return [];
        const written = writtenHook(hook);
        if (written === null) return [];
        return [{ ...written, event, matcher: field(group, 'matcher'), hook }];
      }),
    );
  });
}

/** Whether Claude Code starts a line for a write, by the tools it is waited on for: one whose tools cannot be told is taken as started. */
export function isStarted(tools: readonly string[] | null): boolean {
  return tools === null || tools.length > 0;
}

/** What reads a matcher that is a pattern for some tools: those of them it matches, or `null` where that cannot be told ({@link patternTools}). */
export type ToolsPattern = (source: string, tools: readonly string[]) => readonly string[] | null;

/**
 * Those of `tools` that an entry's matcher has Claude Code start it for, as
 * {@link matchedTools} reads a matcher for Claude Code's own: a pattern's
 * matches, and the names a matcher of names lists, as a release from
 * {@link HYPHEN_SINCE} on reads them, since what an older one does with a
 * comma or a hyphen is said of the line already ({@link saidOfMatcher}).
 * `null` for every tool, where the matcher is left out, empty or `*`, and
 * where what it lets through cannot be told, which counts as every tool. An
 * array is no matcher here: the file it stands in under `PreToolUse` has no
 * hook loaded ({@link arrayMatcher}).
 */
function startedTools(matcher: unknown, tools: readonly string[], pattern: PatternReader): readonly string[] | null {
  if (typeof matcher !== 'string' || matcher === '' || matcher === '*') return null;
  if (!NAMES.test(matcher)) return pattern(matcher);
  const names = matcher.split(/[|,]/).map((name) => name.trim());
  return tools.filter((tool) => names.includes(tool));
}

/**
 * Those of `tools`, the tools `writingTools` names (config.ts), that no line
 * of the guard is started for before a call: no entry under `PreToolUse`,
 * not in the background, of a line that runs the hook in a file whose hooks
 * Claude Code loads, whose script is there where `scripts` says where to
 * look, and that the hook reads as one that checks a write or holds it, has
 * a matcher that lets the tool through. An `if`, or a matcher that cannot
 * be told, is taken to let every one through, as a line whose writes cannot
 * be told is taken as started ({@link isStarted}). `read` is the hook's own
 * reading of the words it is handed, as for {@link reportHooks}. A line
 * started for such tools alone counts, which `doctor` says waits before no
 * write by Claude Code's own (ADR-0005, amended 2026-12-06).
 *
 * A pattern is read once in a call, however many entries stand under it,
 * as {@link patternReader} reads one for Claude Code's own tools, and none
 * is read where there is no tool to look for: a reading can cost its whole
 * budget, and `doctor` makes this call where the configuration names none.
 */
export function unguardedTools(
  sources: readonly ClaudeSettings[],
  project: string,
  read: (words: readonly string[]) => HookLine | null,
  tools: readonly string[],
  scripts: ScriptPlaces | null = null,
  pattern: ToolsPattern = patternTools,
): string[] {
  if (tools.length === 0) return [];
  const reading = patternReader((source) => pattern(source, tools));
  const started = new Set<string>();
  for (const { settings } of sources) {
    if (arrayMatcher(settings) !== null) continue;
    for (const entry of harnessEntries(settings)) {
      if (entry.event !== BEFORE || inBackground(entry.hook)) continue;
      const handed = read(handedWords(entry.words, project));
      if (handed === null || handed.state === 'off') continue;
      if (scripts !== null && scriptOf(entry.launcher, scripts)?.state === 'absent') continue;
      const matched = entry.hook['if'] === undefined ? startedTools(entry.matcher, tools, reading) : null;
      for (const tool of matched ?? tools) started.add(tool);
    }
  }
  return tools.filter((tool) => !started.has(tool));
}

/**
 * What `doctor` says of a tool `writingTools` names that no line of the
 * guard is started for: where a line of the project's settings is started
 * for a write, init keeps it as it stands, and the name is added to its
 * matcher by hand; where the plugin is on, its lines are started for Claude
 * Code's own tools alone, and init writes none beside them, so a line for
 * the tool alone is added; and anywhere else init writes its own lines,
 * whose matcher names it ({@link mergeClaudeSettings}).
 */
export function describeUnguarded(tool: string, wiring: Pick<ClaudeCodeWiring, 'plugin' | 'hooks'>): string {
  const said = `writingTools names ${tool}, which no line of the guard is started for`;
  if (wiring.hooks.includes(PROJECT_SETTINGS)) return `${said}: add it to the matcher of the line in ${PROJECT_SETTINGS}, which init keeps as it stands`;
  if (wiring.plugin !== null) {
    return `${said}: the plugin's lines are started for Claude Code's own tools alone, so add ${JSON.stringify({ matcher: toolsMatcher([tool]), hooks: [GUARD_HOOK] })} under "PreToolUse" and "PostToolUse" in ${PROJECT_SETTINGS}`;
  }
  return `${said}: spec-harness init --write adds it`;
}

/** The parts of the earlier scope's script, which a path ends in wherever it has it from. */
const EARLIER_PARTS: readonly string[] = EARLIER_BIN.split('/');

/**
 * Whether the script a line runs is the earlier scope's, by the parts its
 * path ends in: after the placeholder, after a path of the line's own, and
 * in a word a shell reads, with either separator.
 */
function namesEarlierScript(word: string): boolean {
  return sameStrings(word.split(/[\\/]/).slice(-EARLIER_PARTS.length), EARLIER_PARTS);
}

/**
 * How a line that runs the earlier scope's script is moved to this one's:
 * by init, where `rewrites`, the line being one an earlier release wrote in
 * the file init writes, and otherwise by hand.
 */
function moveTo(rewrites: boolean): string {
  const there = `${BIN}, which npm install --save-dev @spec-family/spec-harness installs`;
  return rewrites ? `spec-harness init --write rewrites the line an earlier release wrote to run ${there}` : `name ${there}, on the line in its place`;
}

/** What doctor reports of one line of Claude Code's hook. */
export interface HookReport {
  /** The settings file that holds it, as a person finds it. */
  readonly file: string;
  readonly events: readonly string[];
  /** What follows the harness's command, as written. */
  readonly line: readonly string[];
  /**
   * `guards`: Claude Code waits on the hook before a write, and the hook
   * checks it. `off`: the hook checks no write, for a line it cannot read, a
   * root that is no directory, or a root that is a directory outside any
   * work tree; or it is never started, in a file an array for a matcher
   * keeps Claude Code from loading the hooks of, or it cannot start, its
   * script not there. `held`: the hook holds every write, for a brief the
   * line names that is not one or that spec-brief cannot be asked about;
   * or Claude Code does, for a hook that cannot start under `onFailure:
   * "block"`. `unstarted`: Claude Code waits on
   * the line before no write, so it is not the guard. `unknown`: what the
   * hook is handed, which writes it is started for, or whether Claude Code
   * runs the entry at all, cannot be told here.
   */
  readonly state: 'guards' | 'off' | 'held' | 'unstarted' | 'unknown';
  readonly onFailure: 'block' | null;
  /** What there is to say of what the hook does with the line, or `null`. */
  readonly detail: string | null;
  /** The writing tools Claude Code waits on the line before a write by, where the hook can refuse it, of those a supported Claude Code can call (hooks.ts); `null` where that cannot be told. */
  readonly before: readonly string[] | null;
  /** The writing tools Claude Code starts the line after a write by, where the hook can warn of it; `null` where that cannot be told. */
  readonly after: readonly string[] | null;
  /** What there is to say of the two, or `null` where they are every tool that writes, as init has it. */
  readonly cover: string | null;
  /** What `onFailure` changes, where the entry sets it to `"block"`. */
  readonly note: string | null;
  /** What is said of an entry whose `timeout` is below what a run of the hook can take, or `null`. */
  readonly timeout: string | null;
  /**
   * Whether such an entry is under PreToolUse, where Claude Code's cancel
   * lets a write the hook would have held go ahead: doctor fails for it.
   */
  readonly cutShort: boolean;
  /**
   * Whether the script the line runs is one doctor cannot look for, a name
   * or a path it cannot place, so that whether the hook can start cannot be
   * told. It changes no `state` and fails nothing.
   */
  readonly scriptUntold: boolean;
  /** What is said of an entry of init's that GitHub Copilot runs as `node` alone, or `null`. */
  readonly copilot: string | null;
}

/**
 * The release of Claude Code that reads `onFailure` on a hook's entry, by its
 * hooks reference (https://code.claude.com/docs/en/hooks, Command hook
 * fields, read 2026-10-19) and its changelog, which adds the field under it.
 */
export const ON_FAILURE_SINCE = '2.1.295';

/** Whether the Claude Code doctor asked its release reads `onFailure`: one that was told, at {@link ON_FAILURE_SINCE} or later. */
export function readsOnFailure(release: ClaudeCodeCheck | null): boolean {
  // A release that was told is one whose version was read as one, and the
  // constant is a version, so both parse.
  return release !== null && release.state !== 'unknown' && meets(parseVersion(release.version)!, parseVersion(ON_FAILURE_SINCE)!);
}

/**
 * What `onFailure: "block"` changes for a line, named by `where` it stands,
 * or `null` where the entry does not set it. The hook fails for none of its
 * own answers, a line of its own that turns the guard off among them, which
 * it says with exit 0 (ADR-0005): what the field holds is a hook that does
 * not run.
 */
function describeOnFailure(where: string, blocks: boolean): string | null {
  if (!blocks) return null;
  return `${where} sets onFailure to "block", so Claude Code ${ON_FAILURE_SINCE} or later holds a write when the hook fails, where it lets the write go ahead without it: by not starting, as where the script on its line is not there, or by running past its timeout`;
}

/**
 * What is said of a line whose entries give the hook less time than a run
 * of it can take ({@link HOOK_ANSWERED_MS}), or `null`. Claude Code's hooks
 * reference (Timeouts, read 2026-10-24) has a command hook cancelled at its
 * entry's `timeout`, and a PreToolUse hook it cancels blocks no tool call:
 * a run that reaches its limit, which holds the write at the end of it, is
 * cut short there, and the write goes ahead. Under PreToolUse that is a
 * write the guard would have refused, and doctor fails for it
 * (`cutShort`); under any other event a run cut short loses a message,
 * not a refusal, and it is a note. One that is no number is not read.
 */
function describeTimeout(where: string, entries: readonly HarnessEntry[]): { readonly timeout: string | null; readonly cutShort: boolean } {
  const short = entries.flatMap((entry) => {
    const seconds = entry.hook['timeout'];
    return typeof seconds === 'number' && seconds * 1000 < HOOK_ANSWERED_MS ? [{ seconds, event: entry.event }] : [];
  });
  if (short.length === 0) return { timeout: null, cutShort: false };
  // One second is said as a sentence says it, and every other count as seconds.
  const said = short.map(({ seconds, event }) => `${seconds} ${seconds === 1 ? 'second' : 'seconds'} under ${event}`);
  return {
    timeout: `${where} gives the hook ${named(said)}, less than the ${HOOK_ANSWERED_MS / 1000} a run of it can take, so Claude Code cancels a run that takes longer before it answers, and a write it would have held goes ahead: give the entry 60, as init writes it, or no timeout`,
    cutShort: short.some(({ event }) => event === 'PreToolUse'),
  };
}

/**
 * What is said of a line that guards and whose entries set no `onFailure`,
 * where the Claude Code here reads the field: a hook that cannot start lets
 * the write go ahead, and the field would hold it. Advice, which fails
 * nothing: the file is read by every clone's Claude Code, and what a release
 * before {@link ON_FAILURE_SINCE} does with the key is on no page. `own` is
 * whether the entries are init's, in the file init writes, which
 * `init --block-on-failure` gives the field.
 */
function adviseOnFailure(where: string, own: boolean): string {
  const how = own ? 'spec-harness init --write --block-on-failure writes it on these entries' : 'it is written on each of its entries';
  return `${where} sets no onFailure, so Claude Code lets a write go ahead where the hook cannot start, as where the script on its line is not there, or runs past its timeout: where every Claude Code that reads the file is ${ON_FAILURE_SINCE} or later, as the one here is, "onFailure": "block" holds the write instead, and ${how}`;
}

/** Names as a sentence lists them: one, two with "and", more with commas before it. Never asked of none. */
function named(names: readonly string[]): string {
  const last = names.at(-1)!;
  return names.length === 1 ? last : `${names.slice(0, -1).join(', ')} and ${last}`;
}

/** The writing tools a line's entries under `event` are waited on for between them, or `null` where an entry that cannot be told might add one. */
function toolsUnder(event: string, entries: readonly HarnessEntry[], reading: Reading): readonly string[] | null {
  const read = entries.filter((entry) => entry.event === event).map((entry) => toolsOf(entry, reading.pattern, reading.matching));
  const sure = CALLABLE_TOOLS.filter((tool) => read.some((tools) => tools !== null && tools.includes(tool)));
  return sure.length < CALLABLE_TOOLS.length && read.some((tools) => tools === null) ? null : sure;
}

/** What a run reads every matcher with: its reader of patterns, and how the Claude Code here reads a matcher of names. */
interface Reading {
  readonly pattern: PatternReader;
  readonly matching: Matching;
}

/**
 * What is said after a matcher that Claude Code does not read as its text
 * suggests: an array, which it loads no hook under, and names with a comma or
 * a hyphen where the release here reads them another way than the newest
 * does, or cannot be told. Nothing for any other matcher, and nothing where
 * every reading the release may have is the names as listed.
 */
function saidOfMatcher(matcher: unknown, { pattern, matching }: Reading): string {
  if (Array.isArray(matcher)) return ', an array, which Claude Code lists as an invalid setting and loads no hook under';
  if (typeof matcher !== 'string' || !NAMES.test(matcher)) return '';
  const tools = listedTools(matcher);
  if (namesReadings(matcher, pattern, matching).every((read) => sameStrings(read, tools))) return '';
  const listed = tools.length === 0 ? 'no tool that writes' : named(tools);
  const earlier = commaEarlier(matcher, pattern) === null ? 'a pattern whose matches its documentation does not give' : 'a pattern that matches no tool';
  const substring = "a matcher with a hyphenated name in it matched as a substring, and Claude Code's changelog does not say how the rest of it was read";
  if (matching.as === 'older') {
    if (commaAsPattern(matcher, matching.release)) return `, which Claude Code ${matching.release} reads as ${earlier}: a comma separates names from ${COMMA_SINCE} on, where the matcher is ${listed}`;
    return `, which Claude Code ${matching.release} may read otherwise: before ${HYPHEN_SINCE} ${substring}; from ${HYPHEN_SINCE} on it is ${listed}`;
  }
  // The release cannot be told: a comma alone turns on 2.1.191, and a hyphen on 2.1.195.
  if (!matcher.includes('-')) return `, which is ${listed} from Claude Code ${COMMA_SINCE} on, where a comma separates names, and ${earlier} before it: the release here cannot be told`;
  const comma = matcher.includes(',') ? `, and before ${COMMA_SINCE} ${earlier}, where a comma separated no names` : '';
  return `, which is ${listed} from Claude Code ${HYPHEN_SINCE} on, and may be read otherwise before it, where ${substring}${comma}: the release here cannot be told`;
}

/** What a line's entries under `event` hold that decides when Claude Code starts them, as written. */
function entriesUnder(event: string, entries: readonly HarnessEntry[], reading: Reading): string {
  const under = entries.filter((entry) => entry.event === event);
  if (under.length === 0) return `it stands under no ${event}`;
  const said = under.map(({ matcher, hook }) => {
    const pattern = matcher === undefined ? 'no matcher' : `the matcher ${JSON.stringify(matcher)}${saidOfMatcher(matcher, reading)}`;
    const background = inBackground(hook) ? ' in the background' : '';
    const rule = hook['if'] === undefined ? '' : ` with "if" ${JSON.stringify(hook['if'])}`;
    return `${pattern}${background}${rule}`;
  });
  return `under ${event} it has ${named([...new Set(said)])}`;
}

/**
 * What is said of the writes Claude Code starts a line for, by the event and
 * the matcher of each entry that holds it; `null` where it is waited on
 * before every tool that writes and started after each, as init writes it.
 * A tool is one a supported Claude Code can call: `MultiEdit`, which the
 * hook still reads a path from, is named as unchecked for no line, since no
 * such Claude Code has it to call (hooks.ts).
 */
function describeCover(where: string, before: readonly string[] | null, after: readonly string[] | null, entries: readonly HarnessEntry[], reading: Reading): string | null {
  const parts: string[] = [];
  const left = (tools: readonly string[]): string[] => CALLABLE_TOOLS.filter((tool) => !tools.includes(tool));
  if (before === null) parts.push(`which writes Claude Code waits on it before cannot be told here (${entriesUnder(BEFORE, entries, reading)})`);
  else if (before.length === 0) parts.push(`Claude Code waits on it before no write, so it is not the guard and refuses none (${entriesUnder(BEFORE, entries, reading)})`);
  else if (left(before).length > 0) {
    parts.push(`Claude Code waits on it before a write by ${named(before)}, and before none by ${named(left(before))}, which goes unchecked (${entriesUnder(BEFORE, entries, reading)})`);
  }
  if (after === null) parts.push(`which writes it is started after cannot be told here (${entriesUnder(AFTER, entries, reading)})`);
  else if (after.length === 0) parts.push(`it is started after no write, so it warns of none (${entriesUnder(AFTER, entries, reading)})`);
  else if (left(after).length > 0) parts.push(`it is started after a write by ${named(after)} alone (${entriesUnder(AFTER, entries, reading)})`);
  return parts.length === 0 ? null : `${where}: ${parts.join('; ')}`;
}

/** The events under which an array for a matcher keeps Claude Code from loading the rest of a file's hooks. */
const UNLOADING: readonly string[] = [BEFORE, 'PermissionRequest'];

/** An array that stands for a matcher where it unloads a settings file's hooks: the event it stands under, and the array as written. */
export interface ArrayMatcher {
  readonly event: string;
  readonly matcher: string;
}

/**
 * The first array that stands for a matcher under `PreToolUse` or
 * `PermissionRequest` in a settings file, or `null`.
 *
 * Claude Code's page on debugging a configuration
 * (https://code.claude.com/docs/en/debug-your-config, Check hooks, read
 * 2026-10-14) has a matcher that is an array, where it must be one string,
 * as an entry Claude Code lists as an invalid setting, at the start of an
 * interactive session and in `claude doctor`; and where the array is under
 * one of these two events, none of that file's other hooks load either. It
 * names no release. So a file that holds one runs no hook at all, whoever
 * wrote the entry and whatever it runs: the array's own is not loaded, and
 * neither is any other.
 */
export function arrayMatcher(settings: unknown): ArrayMatcher | null {
  const hooks = field(settings, 'hooks');
  for (const event of UNLOADING) {
    const groups = field(hooks, event);
    if (!Array.isArray(groups)) continue;
    const group = groups.find((candidate) => Array.isArray(field(candidate, 'matcher')));
    if (group !== undefined) return { event, matcher: JSON.stringify(field(group, 'matcher')) };
  }
  return null;
}

/** What is said of a settings file that an array for a matcher keeps Claude Code from loading the hooks of. */
export function describeArrayMatcher(file: string, { event, matcher }: ArrayMatcher): string {
  return `${file} has an array for a matcher under ${event}, ${matcher}, which Claude Code lists as an invalid setting, and beside one under PreToolUse or PermissionRequest it loads none of the file's other hooks`;
}

/** How a matcher that is an array is mended. */
export const ONE_STRING = 'write the matcher as one string, its names between "|"';

/** The words Claude Code hands the hook for a line: what follows the harness's command, each `${CLAUDE_PROJECT_DIR}` filled with `project`. */
function handedWords(words: readonly string[], project: string): string[] {
  return words.map((word) => word.split(PROJECT_DIR).join(project));
}

/** The words handed over for every line of the harness's in the settings files, for a caller that has to ask something of each before it reports them. */
export function handedLines(sources: readonly ClaudeSettings[], project: string): string[][] {
  return sources.flatMap(({ settings }) => writtenHooks(settings).map((hook) => handedWords(hook.words, project)));
}

/**
 * The lines of Claude Code's hook in the settings files, each with what the
 * hook does with it and which writes Claude Code starts it for. `read` is
 * the hook's own reading of the words it is handed (usage.ts), `null` for a
 * line that is not its; the words are handed to it as Claude Code hands them
 * to the hook, each `${CLAUDE_PROJECT_DIR}` filled with `project`.
 *
 * A line that guards and holds no more than a release wrote is reported
 * with nothing to say, as it always was. One with more on it is said as it
 * is, and fails nothing. One the hook cannot read, or whose root is no
 * directory, or is in no work tree that holds the project, is a guard that
 * is off, and one that names a brief which is not
 * one holds every write: each a problem, and doctor exits 1 for it. A line
 * Claude Code waits on before no write is not the guard, whatever the hook
 * would do with it.
 *
 * `pattern` reads a matcher that is a pattern, once for every entry under
 * it in every file: the run's own reader, where something else in the run
 * reads the same files ({@link patternReader}). `matching` is how the
 * Claude Code here reads a matcher of names, where its release was asked
 * ({@link matchingUnder}); a caller that asks none reads one as every
 * release from {@link HYPHEN_SINCE} on does.
 *
 * A file that holds an array for a matcher under `PreToolUse` or
 * `PermissionRequest` has none of its hooks loaded ({@link arrayMatcher}):
 * each line of the hook there is started for no write, and one that stood
 * to be started for a write is a guard that is off.
 *
 * `scripts` is where a caller that says whether the script a line runs is
 * there looks for it; with none it is not asked. A line whose script is
 * not there is a hook Claude Code cannot start, which it lets each write
 * go ahead without, or holds every write for where the entry sets
 * `onFailure` to `"block"` and the release here reads it.
 *
 * `copilotHere` is whether {@link COPILOT_HOOKS_FILE} is there, which
 * init's line has Copilot pass over to; without it, Copilot holds every
 * edit, and the line is noted.
 */
export function reportHooks(
  sources: readonly ClaudeSettings[],
  project: string,
  read: (words: readonly string[]) => HookLine | null,
  pattern: PatternReader = patternReader(),
  matching: Matching = TODAY,
  onFailureHere = false,
  scripts: ScriptPlaces | null = null,
  copilotHere = true,
): HookReport[] {
  const reading: Reading = { pattern, matching };
  return sources.flatMap(({ file, settings }) => {
    const entries = harnessEntries(settings);
    const array = arrayMatcher(settings);
    return writtenHooks(settings).flatMap((hook): HookReport[] => {
      const handed = read(handedWords(hook.words, project));
      if (handed === null) return [];
      const both = GUARDED_EVENTS.every((event) => hook.events.includes(event));
      // An empty word is shown as a shell spells one, where joined it would not show at all.
      // A line that is not under both events is under one.
      const where = `"${hook.words.map((word) => (word === '' ? "''" : word)).join(' ')}" in ${file}${both ? '' : ` (under ${hook.events[0]} alone)`}`;
      const mine = entries.filter((entry) => sameLine(entry, hook));
      const before = toolsUnder(BEFORE, mine, reading);
      const after = toolsUnder(AFTER, mine, reading);
      if (array !== null) {
        // Nothing of the file is loaded, whatever the line holds and
        // whatever the hook would do with it. A line that stood to be
        // started for a write, or stands under an array itself, where
        // someone meant a matcher, is a guard set up that checks nothing;
        // one that stood to be started for none leaves no write unchecked
        // that it was ever asked about.
        const unloaded = { file, events: hook.events, line: hook.words, onFailure: hook.blocks ? 'block' : null, before: [], after: [], cover: null, note: null, timeout: null, cutShort: false, scriptUntold: false, copilot: null } satisfies Partial<HookReport>;
        const said = `${where}: ${describeArrayMatcher(file, array)}`;
        if (isStarted(before) || isStarted(after) || mine.some((entry) => Array.isArray(entry.matcher))) {
          return [{ ...unloaded, state: 'off', detail: `${said}, so the guard is off and no write is checked; ${ONE_STRING}` }];
        }
        return [{ ...unloaded, state: 'unstarted', detail: `${said}: the line is not started, and stood to be started for no write as it is, so no guard is switched off` }];
      }
      // Whatever the hook would do with the words, it never reads them where
      // its script is not there (below). And where doctor cannot look for
      // the script, it says so: a line it reads as guarding is then one
      // whose script it did not see.
      const located = scripts === null ? null : scriptOf(hook.launcher, scripts);
      const written = { file, events: hook.events, line: hook.words, onFailure: hook.blocks ? 'block' : null, before, after, cover: describeCover(where, before, after, mine, reading), ...describeTimeout(where, mine), scriptUntold: located?.state === 'untold', copilot: describeCopilot(where, file, mine, copilotHere) } satisfies Partial<HookReport>;
      const note = describeOnFailure(where, hook.blocks);
      // Where the release here reads the field, a line that guards without it is advised it.
      const own = file === PROJECT_SETTINGS && mine.every((entry) => isGuard(entry.hook));
      // A line that runs the earlier scope's script is mended by init where
      // it is init's own, as a release before 0.22.0 wrote it in the file
      // init writes, and by hand anywhere else.
      const rewrites = file === PROJECT_SETTINGS && mine.every((entry) => isEarlierGuard(entry.hook));
      const earlier = namesEarlierScript(hook.launcher.word) ? moveTo(rewrites) : null;
      // Where doctor found that script, the line guards by the release of
      // the earlier package until it is uninstalled: said, failing nothing.
      // init asks of no script, and says it of a line it leaves, which is a
      // person's, and of none it rewrites.
      const moved = earlier === null || (scripts === null && rewrites) ? null : `${where} runs ${hook.launcher.word}, the script of @descent-vtt/spec-harness, the name of this package's releases up to 0.21.0: it guards while that package is installed, and once it is uninstalled the hook cannot start and Claude Code lets each write go ahead without it; ${earlier}`;
      const absent = located?.state === 'absent' ? located.said : null;
      const untold = located?.state === 'untold' ? `${where}: ${located.said}` : null;
      const guards = (detail: string | null): HookReport => {
        const said = [detail, moved, untold].filter((part): part is string => part !== null);
        return { ...written, state: 'guards', detail: said.length === 0 ? null : said.join('; '), note: note ?? (onFailureHere ? adviseOnFailure(where, own) : null) };
      };
      if (hook.untyped !== null) {
        const detail = `${where} stands on an entry with ${hook.untyped}, where Claude Code's hooks reference has "type": "command" on an entry it runs as a command, so whether Claude Code runs it cannot be told here: give the entry "type": "command"`;
        return [{ ...written, state: 'unknown', detail, note }];
      }
      if (hook.shell) {
        const detail = `${where} is a shell's to read before the hook is handed it, so what the hook does with it cannot be told here: written with "args", each word reaches the hook as it stands`;
        return [{ ...written, state: 'unknown', detail, note }];
      }
      // What the hook would do with a line it is never asked on before a write is not what guards.
      const unstarted: HookReport = { ...written, state: 'unstarted', detail: null, note };
      const waited = before === null || before.length > 0;
      // Whatever the hook would do with the words, it never reads them where
      // its script is not there. By the hooks reference
      // (https://code.claude.com/docs/en/hooks, Block the action when a hook
      // fails, read 2026-10-24) a command hook that cannot start, as where
      // its script does not exist, has failed, and the action goes ahead
      // unless the entry sets onFailure to "block", which holds it.
      if (absent !== null) {
        if (!waited && !isStarted(after)) return [unstarted];
        const mend = earlier ?? 'install spec-harness in the project, npm install --save-dev @spec-family/spec-harness, or name its script where it is';
        if (hook.blocks && onFailureHere && waited) {
          return [{ ...written, state: 'held', detail: `${where}: ${absent}, so the hook cannot start, and Claude Code holds every write it is started for before, since the entry sets onFailure to "block"; ${mend}`, note }];
        }
        return [{ ...written, state: 'off', detail: `${where}: ${absent}, so the hook cannot start, the guard is off and Claude Code lets each write it is started for go ahead without it; ${mend}`, note }];
      }
      if (handed.state === 'off') {
        const detail = `${where}: ${handed.fault.wrong}, so the guard is off and ${handed.unchecked ?? 'no write is checked'}; ${handed.fault.mend}`;
        // A fault the hook says, it says after every write it is started for
        // as well, so it is said wherever the line stands. A root outside
        // any work tree, or in one that does not hold the project, it says
        // nothing of, and where the line is waited on before no write there
        // is none it leaves unchecked.
        return [handed.silent !== true || waited ? { ...written, state: 'off', detail, note } : unstarted];
      }
      if (!waited) return [unstarted];
      if (handed.state === 'held') {
        const detail = `${where}: ${handed.wrong}, so the hook holds every write until ${handed.mend === undefined ? 'the line is mended: name a brief spec-brief lists, or take --brief off the line' : `that is mended: ${handed.mend}`}`;
        // It holds them only where its script is there for it to start.
        return [{ ...written, state: 'held', detail: untold === null ? detail : `${detail}; ${untold}`, note }];
      }
      if (before === null) return [{ ...written, state: 'unknown', detail: null, note }];
      // What a release wrote: its hook, and nothing after it.
      if (sameStrings(hook.words, ['hook', 'claude'])) return [guards(null)];
      const root = handed.root === undefined ? '' : `, and its root, ${handed.root}, is a directory`;
      // Whose briefs a write is checked by, where they are not the project's own.
      const holder = handed.holder === undefined ? '' : ` in ${namedTree(handed.holder)}, which holds this project: the hook checks a write here by that work tree's briefs and its branch, as a file under ${handed.holder.path}/ there`;
      return [guards(`${where} is more than init writes, and guards: the hook reads the line${root}${holder}`)];
    });
  });
}

/** Whether a project's `.mcp.json` registers a server under the harness's name, however it runs it. */
export function registersServer(mcp: unknown): boolean {
  const servers = field(mcp, 'mcpServers');
  return isObject(servers) && 'spec-harness' in servers;
}

/** What a project's `.mcp.json` holds under the harness's name, read as Claude Code reads it. */
export type ServerEntry = 'registered' | 'unread' | null;

/**
 * Whether a project's `.mcp.json` registers the server in a shape Claude
 * Code reads: `null` where it holds no `spec-harness` server, `unread`
 * where `mcpServers` is there and is not an object, or the entry is not
 * one, and `registered` for anything else. Claude Code starts no server
 * from an entry it cannot read, and init writes none over it.
 */
export function serverEntry(mcp: unknown): ServerEntry {
  const servers = field(mcp, 'mcpServers');
  if (servers === undefined) return null;
  if (!isRecord(servers)) return 'unread';
  const entry = servers['spec-harness'];
  if (entry === undefined) return null;
  return isRecord(entry) ? 'registered' : 'unread';
}

/**
 * What doctor notes of the server's entry where Claude Code cannot read it,
 * or `null`. Beside a plugin settings turn on, which brings a server of its
 * own, the entry is only to be taken out, as init says as well.
 */
export function describeServerEntry(wiring: Pick<ClaudeCodeWiring, 'plugin' | 'serverEntry'>): string | null {
  if (wiring.serverEntry !== 'unread') return null;
  return wiring.plugin === null ? SERVER_UNREAD : `note: ${SERVER_UNREAD_BESIDE}`;
}

/** What doctor notes of an entry {@link serverEntry} reads as `unread`. */
export const SERVER_UNREAD = 'note: "mcpServers" in .mcp.json, or its "spec-harness" entry, is not an object, the shape Claude Code reads, so Claude Code starts no server from it: make it one, and run spec-harness init --write';

/** The same beside a plugin settings turn on, in doctor and in init: a server the person made of the entry would double the plugin's. */
export const SERVER_UNREAD_BESIDE = '"mcpServers" in .mcp.json, or its "spec-harness" entry, is not an object, the shape Claude Code reads, so Claude Code starts no server from it, and the server is the spec-harness plugin\'s to bring: take it out';

/** A Claude Code settings file, named as a person finds it, and what reading it gave: an object, or nothing usable. */
export interface ClaudeSettings {
  readonly file: string;
  readonly settings: unknown;
}

/** The plugin's id in `enabledPlugins`, and the settings file that turns it on. */
export interface EnabledPlugin {
  readonly id: string;
  readonly file: string;
}

/** `enabledPlugins` keys a plugin `<name>@<marketplace>`; this repository's marketplace lists the plugin as `spec-harness`. */
const PLUGIN_ID = /^spec-harness@[^@]+$/;

/**
 * Whether Claude Code runs this package's plugin, from its settings files
 * given lowest precedence first: user, project, local. Claude Code merges
 * `enabledPlugins` key by key, so for each id the last file that sets it to
 * `true` or `false` decides. A plugin named `spec-harness` counts from any
 * marketplace, since another can list this repository. `null` when no file
 * turns it on.
 */
export function enabledPlugin(sources: readonly ClaudeSettings[]): EnabledPlugin | null {
  const decided = new Map<string, EnabledPlugin | null>();
  for (const { file, settings } of sources) {
    const plugins = field(settings, 'enabledPlugins');
    if (!isObject(plugins)) continue;
    for (const [id, on] of Object.entries(plugins)) {
      if (PLUGIN_ID.test(id) && typeof on === 'boolean') decided.set(id, on ? { id, file } : null);
    }
  }
  return [...decided.values()].find((entry) => entry !== null) ?? null;
}

/**
 * The settings file whose `disableAllHooks` turns Claude Code's hooks off,
 * or `null` where none does.
 *
 * By its settings reference
 * (https://code.claude.com/docs/en/settings-reference, disableAllHooks, read
 * 2026-10-12) the key is a Boolean any settings file may hold, and `true`
 * turns hooks off. Set outside managed settings, it turns off the hooks of
 * the user's, the project's and the local settings and of plugins, and the
 * hooks of managed settings, of the Agent SDK and of a plugin that managed
 * settings force on keep running. By its hooks reference (Disable or remove
 * hooks) the value that counts is the one left after settings precedence:
 * of the files given, lowest precedence first, the last that sets a Boolean
 * decides. A value that is no Boolean is passed over, as the key left out.
 */
export function hooksDisabled(sources: readonly ClaudeSettings[]): string | null {
  let file: string | null = null;
  for (const source of sources) {
    const value = field(source.settings, 'disableAllHooks');
    if (typeof value === 'boolean') file = value ? source.file : null;
  }
  return file;
}

/** The project's settings file for Claude Code, as it is named among the sources. */
export const PROJECT_SETTINGS = '.claude/settings.json';

/** Where Claude Code records the marketplaces it has fetched, in a directory it keeps plugins in. */
export const MARKETPLACE_REGISTRY = 'known_marketplaces.json';

/** Where it records the marketplaces hosted on claude.ai, in a shape its reference does not give. */
export const HOSTED_REGISTRY = 'known_marketplaces_claudeai.json';

/**
 * The origins in a plugin's id that are no marketplace, by Claude Code's
 * plugin loading reference (https://code.claude.com/docs/en/plugins/loading,
 * Find where a plugin came from, read 2026-10-12): a plugin started from a
 * directory or an archive, one saved under a skills directory, and one
 * synced from a claude.ai account. None has a marketplace, and the first
 * and the last no record on disk that the reference describes.
 */
const OTHER_ORIGINS: readonly string[] = ['inline', 'skills-dir', 'synced'];

/** A name a directory can be looked up by: no separator, and no way out of the directory it is looked up in. */
const DIRECTORY_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * The marketplace a plugin's id names, where it names one whose directory
 * can be looked up: `null` for an origin that is no marketplace, and for
 * text that names no directory.
 */
export function pluginMarketplace(id: string): string | null {
  const origin = id.slice(id.indexOf('@') + 1);
  return OTHER_ORIGINS.includes(origin) || !DIRECTORY_NAME.test(origin) ? null : origin;
}

/** What one of the directories Claude Code keeps plugins in holds of a plugin and its marketplace. */
export interface PluginsRoot {
  readonly directory: string;
  /** Whether its cache holds a version of the plugin that no `.orphaned_at` marks as left behind. */
  readonly cached: boolean;
  /** Its `known_marketplaces.json` as read: `null` where there is none. */
  readonly registry: Json | null | 'unreadable';
  /** Whether a record of marketplaces hosted on claude.ai stands beside it. */
  readonly hosted: boolean;
}

/**
 * Whether this machine has what Claude Code loads a plugin from. `detail`
 * is why, where the plugin is not simply there. `unchecked` is a CI runner
 * that holds no version of it, where no Claude Code session runs, so it is
 * not looked for ({@link onCiRunner}).
 */
export type PluginPresence =
  | { readonly state: 'present'; readonly detail: null }
  | { readonly state: 'absent'; readonly detail: string }
  | { readonly state: 'unknown'; readonly detail: string }
  | { readonly state: 'unchecked'; readonly detail: string };

/** A value that says no, as `CI=false` does. */
const NO: readonly string[] = ['false', '0'];

/**
 * Whether doctor runs on a CI runner, by the variable that says so, or
 * `null` where none does: `CI` set to anything but `false` or `0`, which
 * GitHub Actions and GitLab CI set to `true` on every job; or, where `CI` is
 * not set, `TF_BUILD` set to anything but `false` or `0`, which Azure
 * Pipelines sets to `True`, or `JENKINS_URL` set to anything, which Jenkins
 * sets to its own address, neither of which sets `CI`. `CI` set to `false`
 * or `0` says no runner, whatever else is set. No Claude Code session runs
 * on one, so the plugin settings turn on is neither looked for nor required
 * there (ADR-0012, amended 2026-11-08 and 2026-11-11).
 */
export function onCiRunner(env: Readonly<Record<string, string | undefined>>): 'CI' | 'TF_BUILD' | 'JENKINS_URL' | null {
  const value = (name: string): string => (env[name] ?? '').trim().toLowerCase();
  const ci = value('CI');
  if (ci !== '') return NO.includes(ci) ? null : 'CI';
  const build = value('TF_BUILD');
  if (build !== '' && !NO.includes(build)) return 'TF_BUILD';
  return value('JENKINS_URL') === '' ? null : 'JENKINS_URL';
}

/** What doctor says of the plugin on a CI runner, by the variable that says it is one. */
function onARunner(variable: string): string {
  return `${variable} is set, so this is a CI runner, where no Claude Code session runs: the plugin is not looked for here, and neither is the package its hooks run`;
}

function turnsOn(settings: unknown, id: string): boolean {
  const plugins = field(settings, 'enabledPlugins');
  return isObject(plugins) && plugins[id] === true;
}

function holds(record: unknown, name: string): boolean {
  return isObject(record) && Object.hasOwn(record, name);
}

/**
 * Whether the plugin that settings turn on is on this machine, by Claude
 * Code's plugin loading reference
 * (https://code.claude.com/docs/en/plugins/loading, read 2026-10-12), from
 * the settings files and from what the directories it keeps plugins in
 * hold: its plugins root, and each seed directory.
 *
 * `present`: a version of it is in a cache, where the reference has one
 * directory for each installed version of a marketplace plugin (Find
 * plugins on disk).
 *
 * `absent` is said only where the reference leaves the plugin no way to
 * load (Enabled in project settings but not installed): its only `true` is
 * in the project's `.claude/settings.json`, for which Claude Code fetches
 * no plugin a machine lacks, and neither of the page's two exceptions is
 * met, a marketplace that lists it by a relative path, since no marketplace
 * of that name is recorded as fetched or declared in settings, and a seed
 * directory that holds it.
 *
 * Everything else is `unknown`: an origin that is no marketplace, a record
 * that is not there or cannot be read, a marketplace that is there or is
 * declared, whose own list is not read here, and a `true` in a settings
 * file of the person's own, for which Claude Code fetches.
 *
 * But on a CI runner, which `runner` names the variable of, a cache that
 * holds no version of it is `unchecked`: the runner has no record of
 * marketplaces, which reads as `unknown`, and runs no session the plugin
 * could guard.
 */
export function pluginPresence(plugin: EnabledPlugin, sources: readonly ClaudeSettings[], roots: readonly PluginsRoot[], runner: string | null = null): PluginPresence {
  if (runner !== null && !roots.some((root) => root.cached)) return { state: 'unchecked', detail: onARunner(runner) };
  const untold = (detail: string): PluginPresence => ({ state: 'unknown', detail });
  const marketplace = pluginMarketplace(plugin.id);
  if (marketplace === null) return untold(`${plugin.id} names no marketplace whose plugins are kept in a cache: a plugin from --plugin-dir, a skills directory or a claude.ai account comes another way`);
  if (roots.length === 0) return untold('where Claude Code keeps its plugins is not known here: none of CLAUDE_CODE_PLUGIN_CACHE_DIR, CLAUDE_CONFIG_DIR and a home directory is set');
  if (roots.some((root) => root.cached)) return { state: 'present', detail: null };
  const unread = roots.find((root) => !isObject(root.registry));
  if (unread !== undefined) {
    const wrong = unread.registry === null ? 'is not there' : 'cannot be read as JSON';
    return untold(`${join(unread.directory, MARKETPLACE_REGISTRY)}, where Claude Code records the marketplaces it has fetched, ${wrong}`);
  }
  const fetched = roots.find((root) => holds(root.registry, marketplace));
  if (fetched !== undefined) {
    return untold(
      `its marketplace, ${marketplace}, is on this machine (${join(fetched.directory, MARKETPLACE_REGISTRY)}) and no version of the plugin is in the cache: Claude Code loads a plugin that its marketplace lists by a relative path from the marketplace itself, and the marketplace's list is not read here`,
    );
  }
  const declaring = sources.find(({ settings }) => holds(field(settings, 'extraKnownMarketplaces'), marketplace));
  if (declaring !== undefined) return untold(`${declaring.file} declares its marketplace, ${marketplace}, under extraKnownMarketplaces, which Claude Code fetches after a session has started: nothing of it is on this machine now`);
  const hosted = roots.find((root) => root.hosted);
  if (hosted !== undefined) return untold(`${join(hosted.directory, HOSTED_REGISTRY)} records the marketplaces hosted on claude.ai, in a shape Claude Code's reference does not give, so whether ${marketplace} is one cannot be read`);
  const own = sources.filter(({ file, settings }) => file !== PROJECT_SETTINGS && turnsOn(settings, plugin.id)).map(({ file }) => file);
  if (own.length > 0) return untold(`${named(own)} ${own.length === 1 ? 'turns' : 'turn'} it on, and Claude Code fetches a plugin that settings of the person's own turn on: neither a version of it nor its marketplace, ${marketplace}, is on this machine now`);
  return {
    state: 'absent',
    detail: `${PROJECT_SETTINGS} alone turns it on, and Claude Code fetches no plugin that a project's settings alone turn on, unless its marketplace lists it by a relative path or a seed directory holds it: no marketplace ${marketplace} is recorded as fetched or declared in settings, and no version of the plugin is in a cache (${roots.map((root) => join(root.directory, 'cache')).join(', ')})`,
  };
}

/** A script the plugin's hooks or its server run from the project, and whether it is there. */
export interface PluginScript {
  /** As the plugin's file writes it, `${CLAUDE_PROJECT_DIR}` and all. */
  readonly script: string;
  /**
   * The plugin's file it was read from, or `null` where no version of the
   * plugin was there to read, and it is the script every release of the
   * plugin under `@spec-family` runs.
   */
  readonly file: string | null;
  /** Whether it is a file in a place `${CLAUDE_PROJECT_DIR}` can point. */
  readonly there: boolean;
}

/** The script every release of the plugin under `@spec-family` runs, its hooks and its server alike. */
export const PLUGIN_SCRIPT = `${PROJECT_DIR}/${BIN}`;

/**
 * What one of the plugin's files, `hooks/hooks.json` or `.mcp.json`, runs
 * from the project: each word of its strings that is a script under
 * `${CLAUDE_PROJECT_DIR}`, in the order the file has them, once each. Read
 * in every string, so that an argument of exec form and a word of shell
 * form are both read, a double quote around it left out: a shell-form
 * line separates its words by a space.
 */
export function projectScripts(file: unknown): string[] {
  const found: string[] = [];
  // An array's values are its items, so the one test reads both.
  const read = (value: unknown): void => {
    if (isObject(value)) Object.values(value).forEach(read);
    else if (typeof value === 'string') {
      for (const word of value.replaceAll('"', '').split(' ')) {
        if (word.startsWith(`${PROJECT_DIR}/`) && word.endsWith('.js') && !found.includes(word)) found.push(word);
      }
    }
  };
  read(file);
  return found;
}

/**
 * What doctor says where the plugin's hooks or its server run a script that
 * is not there: Claude Code cannot start them, and lets each write go
 * ahead (ADR-0012, amended 2026-10-26 and 2026-11-08). The project
 * installs the package, whose lockfile pins the release the siblings agree
 * on. `null` where every script is there, or none was read: no plugin is
 * on, or it is not on this machine, or this is a CI runner.
 */
export function describePluginScripts({ plugin, pluginScripts }: Pick<ClaudeCodeWiring, 'plugin' | 'pluginScripts'>): string | null {
  if (plugin === null || pluginScripts === null) return null;
  // The hooks and the server name one script, and each file is read.
  const gone = [...new Set(pluginScripts.filter((script) => !script.there).map((script) => script.script))];
  if (gone.length === 0) return null;
  const install = `install the package they run in the project, npm install --save-dev ${PACKAGE}, which every project the plugin guards installs`;
  const earlier = gone.some((script) => script.includes('/node_modules/@descent-vtt/'));
  const update = earlier ? `; a script under @descent-vtt is the plugin's of a release before 0.22.0, which runs a package no release under @spec-family installs: update the plugin as well, from its marketplace` : '';
  return `${isOn(plugin)}, and its hooks and server run ${named(gone)}, which this project has not installed, so Claude Code cannot start them and lets each write go ahead: ${install}${update}`;
}

/**
 * A note where a version of the plugin on this machine is a release after
 * the package installed in the project: the plugin's hooks and server are
 * its release's, and the package installed here answers them. `null` where
 * none is, or either cannot be read as a release, as a version that is a
 * commit cannot.
 */
export function describePluginAhead(versions: readonly string[], installed: string | null): string | null {
  // No package installed reads as text that is no release, as a version
  // that cannot be read does: a test of it first would answer the same.
  const release = parseVersion(String(installed));
  if (release === null) return null;
  const ahead = versions.filter((version) => {
    const parsed = parseVersion(version);
    return parsed !== null && !meets(release, parsed);
  });
  if (ahead.length === 0) return null;
  return `note: the plugin is ${named(ahead)}, a release after the package its hooks and server run, ${installed} here: they are the plugin's release, and the package installed here answers them, so install that release of the package, npm install --save-dev ${PACKAGE}@${ahead[0]!}`;
}

/** Where the plugin is on, as a person would look it up. */
function isOn(plugin: EnabledPlugin): string {
  return `the spec-harness plugin is on (${plugin.id} in ${plugin.file})`;
}

/** How to have init's entries in place of the plugin's, for this project alone. */
function turnOff(plugin: EnabledPlugin): string {
  return `turn the plugin off for this project with claude plugin disable ${plugin.id} --scope local`;
}

const PARTS = literal({
  hooks: { brings: 'the guard hooks', twice: 'every write is guarded twice', skipped: 'init writes none', entry: "spec-harness's hooks", them: 'them', none: 'no hook' },
  server: { brings: 'the server', twice: 'the server is registered twice', skipped: 'init registers none', entry: 'the spec-harness server', them: 'it', none: 'no server' },
});

/** How to have a plugin that is not on this machine brought to it, in the commands Claude Code's plugin pages give. */
function bring(plugin: EnabledPlugin): string {
  return `install it here, with claude plugin install ${plugin.id} once its marketplace is added`;
}

/** That the plugin settings turn on is not on this machine, and why. */
function isAbsent(plugin: EnabledPlugin, detail: string, brought: string): string {
  return `${isOn(plugin)} and is not on this machine, so it brings ${brought} here: ${detail}`;
}

/**
 * What init says of a Claude Code file where the plugin that settings turn
 * on is not on this machine. It writes nothing on that reading alone: a
 * plugin that is there after all would bring the same `part` a second time.
 * A file that holds init's entry already is `present`.
 */
export function describeAbsent(plugin: EnabledPlugin, detail: string, part: 'hooks' | 'server', present: boolean): string {
  const words = PARTS[part];
  const absent = isAbsent(plugin, detail, words.none);
  if (present) return `${absent}. This file holds ${words.entry}; with the plugin installed as well, ${words.twice}: ${turnOff(plugin)}`;
  return `${absent}. On that reading alone ${words.skipped}, since with a plugin that is there after all ${words.twice}: ${bring(plugin)}, or to have ${words.them} here instead, ${turnOff(plugin)} and run init again`;
}

/**
 * What init says of a Claude Code file it leaves alone because the plugin is
 * on and brings the same `part`. A file that holds init's entry already is a
 * double install for the person to settle: init removes nothing, since the
 * file is the repository's and a clone without the plugin relies on it. So
 * is an entry `elsewhere`, in a settings file of the person's own, which
 * init does not write and doctor fails all the same.
 */
export function describeSkipped(plugin: EnabledPlugin, part: 'hooks' | 'server', present: boolean, elsewhere: readonly string[] = []): string {
  const words = PARTS[part];
  if (present) return `${isOn(plugin)} and brings ${words.brings} this file holds as well, so ${words.twice}: take ${words.entry} out of this file, or ${turnOff(plugin)}`;
  if (elsewhere.length > 0) {
    return `${isOn(plugin)} and brings ${words.brings} ${named(elsewhere)} ${elsewhere.length === 1 ? 'holds' : 'hold'} as well, so ${words.twice}: take ${words.entry} out there, or ${turnOff(plugin)}. init writes none here`;
  }
  return `${isOn(plugin)} and brings ${words.brings}, so ${words.skipped}: with both, ${words.twice}. To have ${words.them} here instead, for every clone of the repository, ${turnOff(plugin)} and run init again`;
}

/** How Claude Code is wired to the harness: the plugin, init's entries, both or neither. */
export interface ClaudeCodeWiring {
  readonly plugin: EnabledPlugin | null;
  /** Whether this machine has what Claude Code loads that plugin from; `null` where no settings file turns one on. */
  readonly presence: PluginPresence | null;
  /** The versions of that plugin its caches hold, as their directories name them. */
  readonly pluginVersions: readonly string[];
  /**
   * What that plugin's hooks and server run from the project, and whether
   * each is there; `null` where no plugin is on, it is not on this machine,
   * doctor runs on a CI runner, or nothing gave the places to look in.
   */
  readonly pluginScripts: readonly PluginScript[] | null;
  /** The settings file whose `disableAllHooks` turns the hooks off, or `null`. */
  readonly hooksOff: string | null;
  /** The settings files that hold the guard hooks: a line of the hook that Claude Code starts for a write, before it or after. */
  readonly hooks: readonly string[];
  /** Each line of the hook in the settings files, with what the hook does with it and the writes it is started for. */
  readonly lines: readonly HookReport[];
  /** Whether `.mcp.json` registers the server. */
  readonly server: boolean;
  /** Whether Claude Code reads the server's entry in `.mcp.json` ({@link serverEntry}); `server` counts one it cannot read. */
  readonly serverEntry: ServerEntry;
  /** Whether a settings file has Claude Code start the hook as a session starts (startsSessions). */
  readonly sessionStart: boolean;
  /** Whether a settings file has Claude Code start the hook as a turn ends (reportsTurns): the plugin brings no such entry. */
  readonly turnEnd: boolean;
  /**
   * The release of the Claude Code on `PATH`, where it was asked: a matcher
   * that lists names with a comma is read as that release reads it
   * ({@link matchingUnder}). `null` where it was not asked.
   */
  readonly release: ClaudeCodeCheck | null;
  /**
   * An array for a matcher that keeps Claude Code from loading the hooks of
   * the project's settings file, the file init writes its hooks into, or
   * `null`: init writes none there while it stands ({@link arrayMatcher}).
   */
  readonly unloaded: ArrayMatcher | null;
  /** The tools `writingTools` names that no line of the guard in the settings files is started for before a call ({@link unguardedTools}). */
  readonly unguarded: readonly string[];
}

export type WiringState = 'plugin' | 'init' | 'both' | 'none';

/** The wiring as its descriptions read it: what a caller knows of the plugin's presence, and of an array in the project's settings, which one that does not ask leaves out. */
type Wired = Pick<ClaudeCodeWiring, 'plugin' | 'hooks' | 'server'> & { readonly presence?: PluginPresence | null; readonly unloaded?: ArrayMatcher | null };

/**
 * How init comes to write the guard hooks. Where an array unloads the
 * project's settings file, init writes none there and says the array, so
 * the advice is the array's, and init after it: advice that led to more
 * advice is the advice at the end.
 */
function runInit(wiring: Wired): string {
  const unloaded = wiring.unloaded ?? null;
  if (unloaded === null) return 'run spec-harness init --write';
  return `${describeArrayMatcher(PROJECT_SETTINGS, unloaded)}, those init writes among them: ${ONE_STRING}, then run spec-harness init --write`;
}

/**
 * The presence of the plugin settings turn on where it brings nothing here,
 * with why, or `null` where it does, may, or none is on: it is not on this
 * machine, or this is a CI runner, where no session runs.
 */
function absence(wiring: Wired): Extract<PluginPresence, { readonly state: 'absent' | 'unchecked' }> | null {
  const presence = wiring.presence ?? null;
  if (presence === null) return null;
  return presence.state === 'absent' || presence.state === 'unchecked' ? presence : null;
}

/**
 * Which of the four the wiring is. `both` is a double install, and doctor
 * fails it; either of init's entries counts. A plugin that is not on this
 * machine brings nothing to it, and is not counted.
 */
export function wiringState(wiring: Wired): WiringState {
  const init = wiring.hooks.length > 0 || wiring.server;
  if (wiring.plugin === null || absence(wiring) !== null) return init ? 'init' : 'none';
  return init ? 'both' : 'plugin';
}

/**
 * Whether hooks that would guard are switched off: `disableAllHooks` in a
 * settings file, where a settings file holds the guard hooks or a plugin
 * that may be on this machine brings them. A guard someone set up, which
 * checks no write.
 */
export function guardSwitchedOff(wiring: Wired & Pick<ClaudeCodeWiring, 'hooksOff'>): boolean {
  return wiring.hooksOff !== null && guardWired(wiring);
}

/** The wiring as what tells whether Claude Code guards a write reads it. */
type Guarding = Wired & Pick<ClaudeCodeWiring, 'serverEntry' | 'hooksOff' | 'lines' | 'pluginScripts' | 'release'>;

/** Whether Claude Code guards a write here, `null` where that cannot be told, and what doctor says of the wiring. */
interface GuardReading {
  readonly guarded: boolean | null;
  readonly detail: string;
}

/**
 * The one reading of whether Claude Code guards a write here: doctor's
 * `guarded` and its sentence are both this function's, so they cannot
 * disagree. The sentence says that no write is guarded exactly where
 * `guarded` is `false`: nothing brings the guard hooks, neither a settings
 * file nor a plugin that is on and may be on this machine, or something
 * stops them all ({@link stoppedBy}). Where neither is so, `guarded` is
 * `true` if something is known to guard a write ({@link knownToGuard}), and
 * `null` if something only might.
 */
function readClaudeCode(wiring: Guarding): GuardReading {
  const brought = wiring.plugin !== null && wiring.presence?.state !== 'absent';
  if (wiring.hooks.length === 0 && !brought) return { guarded: false, detail: describeUnwired(wiring) };
  const stopped = stoppedBy(wiring, brought);
  const detail = describeWired(wiring, stopped === null);
  return stopped === null ? { guarded: knownToGuard(wiring) || null, detail } : { guarded: false, detail: `${detail}. Claude Code guards no write: ${stopped}` };
}

/**
 * Why none of the guard hooks that settings files or the plugin bring
 * guards a write, or `null` where one does: `disableAllHooks` is `true`,
 * Claude Code is too old to run them, no line of the hook that Claude Code
 * waits on before a write does anything but let it go ahead, or what the
 * plugin's hooks run is not there. A line that holds every write lets none
 * past unguarded.
 *
 * What cannot be told is no reason: a line only a shell can read, or
 * whether the plugin is on this machine. doctor says that it cannot, and
 * fails for it under --strict, but for two: a script it cannot look for,
 * and a plugin left `unchecked` on a CI runner, where no session runs.
 */
function stoppedBy(wiring: Guarding, brought: boolean): string | null {
  const { hooksOff, release } = wiring;
  if (hooksOff !== null) return `"disableAllHooks" is true in ${hooksOff}`;
  if (release?.state === 'outdated') return `Claude Code ${release.version} is too old to run the hooks`;
  if (wiring.lines.some((line) => isStarted(line.before) && line.state !== 'off')) return null;
  if (!brought) return 'no line of the hook there guards one before it is made';
  return describePluginScripts(wiring) === null ? null : "this project has not installed what the plugin's hooks run";
}

/**
 * Whether something is known to guard a write, where nothing stops the guard
 * ({@link stoppedBy}): the Claude Code here is known to run the hooks, and
 * runs a line that checks or holds the write, whose tools and script doctor
 * could tell, or a plugin that is on this machine with what its hooks run
 * installed. Each is asked for by name, so that a state doctor cannot tell,
 * or did not look at, is never taken for a guard.
 */
function knownToGuard(wiring: Guarding): boolean {
  if (wiring.release?.state !== 'ok') return false;
  if (wiring.lines.some((line) => (line.state === 'guards' || line.state === 'held') && line.before !== null && !line.scriptUntold)) return true;
  return wiring.presence?.state === 'present' && wiring.pluginScripts !== null && describePluginScripts(wiring) === null;
}

/**
 * Whether Claude Code guards a write here: `false` exactly where
 * {@link describeClaudeCode} says that it guards none, and `null` where
 * nothing is known to guard one and something might. A caller compares it
 * with the value it means, since `null` is neither.
 */
export function guarded(wiring: Guarding): boolean | null {
  return readClaudeCode(wiring).guarded;
}

/** Whether something brings the guard hooks: a settings file that holds them, or a plugin settings turn on that may be on this machine. */
export function guardWired(wiring: Wired): boolean {
  return wiring.hooks.length > 0 || (wiring.plugin !== null && absence(wiring) === null);
}

/**
 * What doctor and init say of `disableAllHooks` in `file`. `guarded` is
 * whether there are guard hooks for it to switch off; without any it is a
 * note on what the key would do to them.
 */
export function describeHooksOff(file: string, guarded: boolean): string {
  const off = `"disableAllHooks" is true in ${file}, so Claude Code runs no hook of the user's, the project's or the local settings, and none of a plugin`;
  if (!guarded) return `note: ${off}: the hooks init writes, and those the plugin brings, would not run while it stands`;
  return `${off}: no write is guarded. Take the key out of ${file}, or set it to false, to have the guard back. Hooks of managed settings, and of a plugin managed settings force on, keep running, and no managed settings are read here`;
}

/**
 * What doctor adds of the plugin settings turn on, where it is not simply on
 * this machine: that it cannot be told, which is never fine, or that it is
 * not, beside entries of init's. `null` where there is no more to say: no
 * plugin, one that is there, and one that is not where nothing else is
 * wired, which the wiring's own sentence says.
 */
export function describePresence(wiring: Wired): string | null {
  const { plugin, presence } = wiring;
  if (plugin === null || presence === undefined || presence === null || presence.state === 'present') return null;
  if (presence.state === 'unknown') return `whether ${plugin.id} is on this machine cannot be told: ${presence.detail}. A plugin that is not there brings no hook: Claude Code's /plugin lists it, and its errors`;
  // On a runner the wiring's own sentence says it where nothing else is wired.
  if (presence.state === 'unchecked') return wiring.hooks.length > 0 || wiring.server ? `${isOn(plugin)}; ${presence.detail}` : null;
  if (wiring.hooks.length > 0) return `${isAbsent(plugin, presence.detail, 'no hook')}. With the plugin installed as well, ${PARTS.hooks.twice}: ${turnOff(plugin)}`;
  return wiring.server ? unguarded(plugin, presence.detail, wiring) : null;
}

/** That the plugin settings turn on is not on this machine and no hook of init's stands in for it, with the two ways to a guard. */
function unguarded(plugin: EnabledPlugin, detail: string, wiring: Wired): string {
  return `${isAbsent(plugin, detail, 'no hook')}, and Claude Code guards no write. To have the guard, ${bring(plugin)}, or ${turnOff(plugin)} and ${runInit(wiring)}`;
}

/**
 * What `doctor` says of the wiring, what to do when it is doubled or
 * missing, and that Claude Code guards no write, with why, exactly where
 * {@link guarded} is `false`.
 */
export function describeClaudeCode(wiring: Guarding): string {
  return readClaudeCode(wiring).detail;
}

/** What is said where nothing brings the guard hooks: no settings file holds them, and the plugin is off or not on this machine. */
function describeUnwired(wiring: Wired): string {
  const { plugin, server } = wiring;
  if (plugin !== null) {
    // Beside the server the plugin is a note under it (describePresence).
    return server ? "init's entries: the server in .mcp.json, which guards no write" : unguarded(plugin, absence(wiring)!.detail, wiring);
  }
  const neither = `neither the spec-harness plugin nor the hooks init writes, so Claude Code guards no write: ${runInit(wiring)}`;
  // The server alone checks no write, as where init left a settings file
  // it could not read: init names the key when it runs again.
  return server ? `the server in .mcp.json, and ${neither}, which names any key of ${PROJECT_SETTINGS} it cannot read` : `${neither}, or install the plugin`;
}

/** What brings the guard hooks, and what is doubled, or would be where the hooks guard no write. */
function describeWired(wiring: Guarding, guards: boolean): string {
  const { plugin } = wiring;
  const hooks = wiring.hooks.map((file) => `the guard hooks in ${file}`);
  const own = `init's entries: ${[...hooks, ...(wiring.server ? ['the server in .mcp.json'] : [])].join(', ')}`;
  if (plugin === null) return own;
  const absent = absence(wiring);
  if (absent !== null) return hooks.length > 0 || wiring.server ? own : `${isOn(plugin)}; ${absent.detail}`;
  // An entry Claude Code cannot read registers no server a second time, and is said on its own (describeServerEntry).
  const server = wiring.serverEntry === 'registered';
  if (hooks.length === 0 && !server) return `${isOn(plugin)} and brings the guard hooks and the server`;
  const beside = [...hooks, ...(server ? ['the server in .mcp.json'] : [])].join(', ');
  const twice = [...(hooks.length > 0 ? [guards ? PARTS.hooks.twice : 'every write would be guarded twice'] : []), ...(server ? [PARTS.server.twice] : [])].join(' and ');
  return `${isOn(plugin)}, beside ${beside}: ${twice}. Keep one: take spec-harness's entries out of those files, or ${turnOff(plugin)}`;
}

/** The spec-brief plugin this package ships, as spec-brief's `plugins` names it. */
export const PLUGIN = '@spec-family/spec-harness/spec-brief-plugin';

/**
 * The plugin by the name init wrote from 0.1.2 to 0.21.0, the earlier
 * scope's. spec-brief loads it from that package while it is installed, and
 * once it is not, its lint and its archive stop at exit 2: the plugin
 * could not be loaded. Read so that init names the plugin by its name now
 * in its place, and never loaded.
 */
export const EARLIER_PLUGIN = '@descent-vtt/spec-harness/spec-brief-plugin';

/** Whether an entry of spec-brief's `plugins` names the plugin by its earlier name, alone or as `{ module, options }`. */
function namesEarlierPlugin(entry: unknown): boolean {
  return entry === EARLIER_PLUGIN || (isObject(entry) && entry['module'] === EARLIER_PLUGIN);
}

export { SPEC_BRIEF_CONFIGS } from './config.js';

/** The conditions an import meets in Node, its `defaultConditions`, and `default`, which every one meets. */
const IMPORT_CONDITIONS: readonly string[] = ['node', 'import', 'default'];

/** A target Node refuses as invalid, which an array passes over and anything else stops at. */
const INVALID = Symbol('invalid target');

function resolveTarget(target: unknown): string | null | undefined | typeof INVALID {
  if (typeof target === 'string') return target.startsWith('./') ? target : INVALID;
  if (Array.isArray(target)) {
    for (const item of target) {
      const resolved = resolveTarget(item);
      if (resolved !== undefined && resolved !== INVALID) return resolved;
    }
    return null;
  }
  if (typeof target !== 'object' || target === null) return target === null ? null : INVALID;
  for (const [condition, value] of Object.entries(target)) {
    if (!IMPORT_CONDITIONS.includes(condition)) continue;
    const resolved = resolveTarget(value);
    if (resolved !== undefined) return resolved;
  }
  return undefined;
}

/**
 * The file a package's `exports` target names for an import, as Node's
 * PACKAGE_TARGET_RESOLVE finds it, or `null` when it names none: a string
 * that starts with `./`; in an object, the target of the first key, in the
 * object's own order, that an import meets - `node`, `import` or
 * `default` - and that resolves to anything, a `null` included; in an
 * array, the first item that resolves, one Node refuses passed over. A
 * `null` target is not exported, and ends the search there, where a
 * condition an import does not meet lets it go on.
 */
export function exportedFile(target: unknown): string | null {
  const resolved = resolveTarget(target);
  return typeof resolved === 'string' ? resolved : null;
}

/**
 * Whether spec-brief's configuration loads the plugin, by name or as
 * `{ module, options }`. spec-brief also loads a plugin by a path, one that
 * starts with `.` or is absolute, read from the root; such a path is the
 * plugin when `isPluginFile` says it names the plugin's file, which only the
 * disk can tell. Without one, no path is.
 */
export function loadsPlugin(config: unknown, isPluginFile?: (path: string) => boolean): boolean {
  const plugins = field(config, 'plugins');
  const names = (specifier: unknown): boolean =>
    specifier === PLUGIN || (typeof specifier === 'string' && (specifier.startsWith('.') || isAbsolute(specifier)) && isPluginFile?.(specifier) === true);
  return Array.isArray(plugins) && plugins.some((entry) => names(entry) || (isObject(entry) && names(entry['module'])));
}

/** A word of a command that is a path into the earlier scope's install, as a shell or Windows spells one. */
const EARLIER_SCOPE_PATH = /(?:^|[\\/])node_modules[\\/]@descent-vtt[\\/]/;

/**
 * What doctor says of the command `.spec-harness.json` gives a sibling under
 * `tools`, where a word of it is a path into the install of the earlier
 * scope, `node_modules/@descent-vtt/`, which no release under `@spec-family`
 * installs or looks for: `null` where no word is. `there` says whether the
 * path is a file, read from the root the command runs at. Such a command
 * runs while the earlier package is installed and stops once it is not,
 * and `gone` is whether that is now.
 */
export function earlierTool(name: string, command: readonly string[], there: (path: string) => boolean): { readonly detail: string; readonly gone: boolean } | null {
  const word = command.find((part) => EARLIER_SCOPE_PATH.test(part));
  if (word === undefined) return null;
  const gone = !there(word);
  const runs = gone ? 'which is not there, so the harness cannot run it' : 'which runs while that package is installed, and not once it is uninstalled';
  return {
    gone,
    detail: `"tools.${name}" in .spec-harness.json runs ${word}, a script of @descent-vtt/${name}, the family's name until 2026-10-26, ${runs}: name node_modules/@spec-family/${name}/bin/${name}.js in its place, or take the entry out and the harness runs the one installed in the project`,
  };
}

/** spec-brief's schema as its `init` writes `$schema` now: the copy in the installed package. */
export const SPEC_BRIEF_SCHEMA = './node_modules/@spec-family/spec-brief/schema.json';

/**
 * `$schema` as spec-brief's `init` wrote it before the move to the
 * `@spec-family` scope on 2026-10-26: the copy in the earlier package, from
 * its release of 2026-09-26 on, and the file on its earlier repository's
 * main before that. Neither is there for a project that installs the
 * package by its name now, and an editor then checks the file by no schema.
 */
const EARLIER_SCHEMAS: readonly string[] = ['./node_modules/@descent-vtt/spec-brief/schema.json', 'https://raw.githubusercontent.com/DescentVTT/spec-brief/main/schema.json'];

/** Whether spec-brief's configuration names its schema where spec-brief's `init` wrote it before the move. */
export function namesEarlierSchema(config: unknown): boolean {
  return EARLIER_SCHEMAS.some((earlier) => earlier === field(config, '$schema'));
}

/** What init says where it names spec-brief's schema in place of its earlier place. */
export const SCHEMA_MOVED = `name spec-brief's schema "${SPEC_BRIEF_SCHEMA}" in "$schema", where spec-brief's init wrote its place before the family moved to @spec-family on 2026-10-26, which an editor cannot read once @descent-vtt/spec-brief is uninstalled`;

/** The base spec-brief's archive measures a round from, as its configuration names it, or `null` where it names none. */
export function archiveBase(config: unknown): string | null {
  const base = field(field(config, 'archiving'), 'base');
  return typeof base === 'string' ? base : null;
}

/** Whether spec-brief's configuration names the base its archive measures a round from. */
export function measuresArchive(config: unknown): boolean {
  return archiveBase(config) !== null;
}

/** Where a key of spec-brief's configuration departs from its shape, from the top of the file; `null` where it holds it, or is not there. */
function missAt(config: unknown, key: string, shape: Shape<unknown>): Miss | null {
  const value = field(config, key);
  const miss = value === undefined ? null : shape.miss(value);
  return miss === null ? null : { path: [key, ...miss.path], noun: miss.noun };
}

/**
 * The first value, of those init reads or writes in spec-brief's
 * configuration, that spec-brief refuses, and what it is to be there;
 * `null` where none is. spec-brief refuses the whole file for one, and
 * loads no plugin of it (schema.ts:93-131 from v0.15.0 on), so doctor says
 * so in place of `loaded`, and init names one where it writes nothing
 * that would change it. A key that is not there takes spec-brief's default.
 */
export function specBriefRefusal(config: unknown): Miss | null {
  const archiving = field(config, 'archiving');
  const base = field(archiving, 'base');
  const schema = field(config, '$schema');
  return (
    (schema === undefined || typeof schema === 'string' ? null : { path: ['$schema'], noun: 'a string' }) ??
    missAt(config, 'plugins', PLUGINS) ??
    missAt(config, 'briefs', NONEMPTY) ??
    missAt(config, 'archive', NONEMPTY) ??
    (archiving === undefined || isRecord(archiving) ? null : { path: ['archiving'], noun: 'an object' }) ??
    (base === undefined || base === null || typeof base === 'string' ? null : { path: ['archiving', 'base'], noun: 'a string or null' })
  );
}

/**
 * spec-brief's configuration with the plugin loaded and the archive measured
 * from `base`, or `null` when both already hold. spec-brief's archive
 * refuses a round that changed a protected file, and learns that a signed
 * ruling allows it only by asking the plugin (ADR-0006). It checks the file at
 * all only when it knows the base: without one it warns that the scope went
 * unmeasured and passes, so the gate is open until a base is named. A base a
 * person wrote is kept.
 *
 * An entry that names the plugin by the name an earlier release wrote names
 * it by its name now, where it stands and with its options; beside an entry
 * that names it so already it is taken out, since spec-brief refuses two
 * plugins of one name. A `$schema` where spec-brief's `init` wrote it before
 * the move names the schema where it is now, in the same place in the file.
 *
 * It throws an UnreadShape, a TypeError, where `plugins` is there and is
 * not a list of entries spec-brief loads, and where a base is to be written
 * and `archiving` or its `base` is not what spec-brief reads: spec-brief
 * refuses such a file, and rewriting the value would drop what the person
 * wrote, so init leaves the file to them.
 */
export function mergeSpecBrief(current: Json, base: string | null = null, isPluginFile?: (path: string) => boolean): Json | null {
  const listed = existing(SPEC_BRIEF, current, 'plugins', PLUGINS, []);
  const named = loadsPlugin(current, isPluginFile);
  const moved = listed.some(namesEarlierPlugin);
  const renamed = listed.flatMap((entry) => (!namesEarlierPlugin(entry) ? [entry] : named ? [] : [isObject(entry) ? { ...entry, module: PLUGIN } : PLUGIN]));
  const plugin = named || moved;
  const measure = base !== null && !measuresArchive(current);
  const schema = namesEarlierSchema(current);
  if (plugin && !measure && !moved && !schema) return null;
  const archiving = record(current['archiving']);
  return kept(SPEC_BRIEF, current, {
    ...current,
    ...(schema ? { $schema: SPEC_BRIEF_SCHEMA } : {}),
    plugins: plugin ? renamed : [...renamed, PLUGIN],
    ...(measure ? { archiving: { ...archiving, base } } : {}),
  });
}

/** What init says where it names the plugin in place of its earlier name. */
export const PLUGIN_MOVED = `name spec-harness's plugin "${PLUGIN}" where an earlier release wrote "${EARLIER_PLUGIN}", which spec-brief cannot load once @descent-vtt/spec-harness is uninstalled`;

/** Whether spec-brief's configuration names the plugin by the name an earlier release wrote, the earlier scope's. */
export function loadsEarlierPlugin(config: unknown): boolean {
  const plugins = field(config, 'plugins');
  return Array.isArray(plugins) && plugins.some(namesEarlierPlugin);
}

/** Whether spec-brief loads the plugin, as its configuration at the root says. */
export type PluginState =
  /**
   * `earlier`: it names the plugin by the name an earlier release wrote, and no entry names it by its name now.
   */
  | { readonly kind: 'loaded' | 'earlier' | 'not-loaded' | 'unreadable'; readonly file: string }
  /** `refused`: a value spec-brief refuses, at `path` ({@link specBriefRefusal}), so it refuses the file and loads no plugin. */
  | ({ readonly kind: 'refused'; readonly file: string } & Miss)
  | { readonly kind: 'unconfigured' };

/** What a person reads about the plugin, and what to do when it is not loaded. */
export function describePlugin(state: PluginState): string {
  switch (state.kind) {
    case 'loaded':
      return `spec-brief loads spec-harness's plugin (${state.file}): its archive accepts a protected file a signed ruling allows`;
    case 'earlier':
      return `${state.file} names spec-harness's plugin "${EARLIER_PLUGIN}", by the name of this package's releases up to 0.21.0: spec-brief loads it from @descent-vtt/spec-harness while that is installed, and once it is not, its lint and its archive stop at exit 2, the plugin not loaded. spec-harness init --write names "${PLUGIN}" in its place`;
    case 'not-loaded':
      return `spec-brief does not load spec-harness's plugin, so its archive refuses a protected file whatever ruling is signed: add "${PLUGIN}" to "plugins" in ${state.file}, or run spec-harness init --write`;
    case 'refused':
      return `${describeMiss(SPEC_BRIEF, state)} in ${state.file}, so spec-brief refuses the file and loads no plugin: mend it, and run init again`;
    case 'unreadable':
      return `${state.file} cannot be read as JSON, so whether spec-brief loads spec-harness's plugin is unknown`;
    case 'unconfigured':
      return "spec-brief has no configuration at the root, so it loads no plugin: spec-harness init --write writes one that loads spec-harness's";
  }
}

/** What git says that tells a base apart. */
export interface BaseFacts {
  /** The remote's default branch as a local ref, such as `origin/main`, or `null`. */
  readonly remoteDefault: string | null;
  /** The name of the branch checked out, or `null` on a detached head. */
  readonly branch: string | null;
  /** Every local branch, by its name and the ref a base names it by. */
  readonly branches: readonly LocalBranch[];
}

/** The base `init` names, and why; `base` is `null` when none can be told. */
export interface BaseChoice {
  readonly base: string | null;
  readonly detail: string;
}

/**
 * The base `init` writes into `.spec-harness.json`. Every ruling is verified
 * against the allowed signers on it, so it is named rather than left to be
 * found. The remote's default branch comes first, but git records it when
 * it clones, and before 2.48 not on a fetch: a repository made with `git
 * init` and pushed to a remote often has none. There the branch init runs on
 * is the base when it is `main` or `master`, or the only branch; otherwise
 * the person names it.
 */
export function chooseBase(facts: BaseFacts): BaseChoice {
  const { remoteDefault, branch } = facts;
  if (remoteDefault !== null) return { base: remoteDefault, detail: `rounds are measured from ${remoteDefault}, the remote's default branch` };
  const unrecorded = 'no remote records a default branch (refs/remotes/origin/HEAD)';
  if (branch !== null) {
    const conventional = branch === 'main' || branch === 'master';
    if (conventional || facts.branches.every((local) => local.name === branch)) {
      const which = conventional ? 'the branch init runs on' : 'the only branch';
      // The base is a ref git and spec-brief read, so it is the name git
      // reads as the branch and nothing else: `heads/main` beside a tag
      // `main`. A branch with no commit yet is listed by no ref.
      const base = facts.branches.find((local) => local.name === branch)?.ref ?? branch;
      return { base, detail: `rounds are measured from ${base}, ${which}: ${unrecorded}; change "base" if rounds merge into another` };
    }
  }
  const where = branch === null ? 'HEAD is detached' : `${branch} is not main, master or the only branch`;
  return {
    base: null,
    detail: `no base can be told: ${unrecorded}, and ${where}; set "base" to the branch rounds merge into, or run git remote set-head origin --auto and init again`,
  };
}

/** Where a base came from: `--base`, the configuration, or the remote. */
export type BaseSource = 'flag' | 'config' | 'remote';

const SOURCES: Readonly<Record<BaseSource, string>> = { flag: '--base', config: '.spec-harness.json', remote: "the remote's default branch" };

/** The base a command resolved, and how; or why there is none. */
export function describeBase(base: { readonly ref: string; readonly source: BaseSource; readonly mergeBase: string } | { readonly reason: string }): string {
  if ('reason' in base) return `none: ${base.reason}`;
  return `${base.ref} (${SOURCES[base.source]}), merge base ${base.mergeBase.slice(0, 12)}`;
}

/** Whether the allowed-signers file is on the base, where every ruling's signature is checked against it. */
/**
 * What doctor says where `.spec-harness.json` does not set
 * `protectHarness`: the default turned from off to `"deny"` in 0.27.0, and
 * a round's first write to `.claude/settings.json` is refused for it, so
 * the line says what it holds and how to be asked instead (ADR-0005,
 * amended 2026-12-05). `null` where the file sets it.
 */
export function protectionNote(set: boolean): string | null {
  if (set) return null;
  return `protectHarness is not set, so since 0.27.0 the guard refuses a round's write to a file it runs on or takes its trust from, such as .claude/settings.json and .spec-harness.json, unless a signed ruling allows it: set "protectHarness": "ask" in .spec-harness.json to be asked instead`;
}

/** Doctor's line for `protectHarness`: what the guard does with a write to a file it runs on, and where that was set. */
export function describeProtection(value: 'ask' | 'deny' | null, set: boolean): string {
  return protectionNote(set) ?? (value === null ? 'off: .spec-harness.json sets protectHarness to null, so the brief decides a write to a file the guard runs on' : `${value}, as .spec-harness.json sets protectHarness`);
}

export function describeSigners(file: string, base: string | null, onBase: boolean): string {
  if (base === null) return `${file}, read from the base, which could not be resolved: no ruling can count`;
  if (onBase) return `${file} is on ${base}`;
  return `${file} is not on ${base}, so no ruling can count: commit it there, one line per person: <email> namespaces="git" <public key>`;
}

/**
 * The key a public key's text holds, as a type and its base64: its first
 * two words, as a public key's file and the key after `key::` in
 * `user.signingkey` write them (git-config(1), user.signingKey). `null` for
 * anything else.
 */
export function signingKeyOf(text: string): { readonly keyType: string; readonly key: string } | null {
  const words = text.trim().split(/\s+/);
  // split answers a first part always.
  const keyType = words[0]!;
  const key = words[1];
  return key !== undefined && /^(?:ssh-|ecdsa-|sk-)/.test(keyType) ? { keyType, key } : null;
}

/**
 * The note doctor gives where git signs every commit here with a key the
 * allowed-signers file lists, or `null` where it does not: every commit
 * made under this account is then signed by a signer, the agent's among
 * them, so a ruling row the agent writes and commits counts (ADR-0006). A
 * note: the setting is the person's, and a key the agent's account cannot
 * reach is one ADR-0006 accepts.
 */
export function describeSigningEveryCommit(signers: readonly Pick<AllowedSigner, 'principals' | 'keyType' | 'key' | 'line'>[], signing: { readonly keyType: string; readonly key: string } | null): string | null {
  // A FIDO2 key needs a touch for each signature, every commit's among them.
  if (signing === null || signing.keyType.startsWith('sk-')) return null;
  const listed = signers.find((signer) => signer.keyType === signing.keyType && signer.key === signing.key);
  if (listed === undefined) return null;
  return (
    `note: git signs every commit here (commit.gpgsign) with ${listed.principals.join(',')}'s key, line ${listed.line} of the allowed signers, ` +
    'so a ruling row an agent working under this account writes and commits is signed by an allowed signer and counts: ' +
    'sign rulings with a key git does not sign every commit with, a FIDO2 key, ssh-keygen -t ed25519-sk, whose signature needs a touch, or turn commit.gpgsign off where agents commit'
  );
}

/**
 * The note doctor gives on the signers whose key is not FIDO2, or `null`
 * when every one's is. A note, never a failure: ADR-0006 accepts a key the
 * agent's account cannot read too, and a PIV or PKCS#11 hardware key is
 * written as a plain key.
 */
export function describeSignerKeys(signers: readonly Pick<AllowedSigner, 'line' | 'principals' | 'keyType'>[]): string | null {
  if (signers.length === 0) return null;
  const named = signers.map((signer) => `${signer.principals.join(',')} (${signer.keyType}, line ${signer.line})`).join(', ');
  return (
    `note: signers whose key is not a FIDO2 key: ${named}. ` +
    "Where an agent runs as the person, ADR-0006 recommends a FIDO2 key, ssh-keygen -t ed25519-sk, whose signature needs a touch no process can supply, or a key the agent's account cannot read; " +
    'a PIV or PKCS#11 hardware key reads as a plain ssh-rsa or ecdsa line, so this is a note, not a failure'
  );
}

/** The note doctor gives on a line of the allowed-signers file that is not a signer. */
export function describeSignerProblem(problem: { readonly line: number; readonly message: string }): string {
  return `note: line ${problem.line} is not a signer: ${problem.message}`;
}

/** What doctor says of the Claude Code on `PATH`, which runs the guard's hooks only from the minimum on. */
export function describeClaudeRelease(check: ClaudeCodeCheck): string {
  // A version read from a package.json says so: nothing ran to tell it.
  const release = (found: { readonly version: string; readonly file?: string }): string =>
    `Claude Code ${found.version}${found.file === undefined ? '' : ` (as ${found.file} declares)`}`;
  switch (check.state) {
    case 'ok':
      return `${release(check)} runs the hooks, which need ${CLAUDE_CODE_MINIMUM} or later`;
    case 'outdated':
      return `${release(check)} is older than ${CLAUDE_CODE_MINIMUM}, which the hooks need: it ignores a hook's args and runs a bare node, which fails, and a PreToolUse hook that fails blocks nothing, so every write passes unguarded: update Claude Code, with claude update`;
    case 'unknown':
      return `whether Claude Code is ${CLAUDE_CODE_MINIMUM} or later, which the hooks need, cannot be told: ${check.reason}; an older release lets every write pass unguarded, so check claude --version where Claude Code runs`;
  }
}

/** Where git's pre-commit hook stands: git's path for it, shown from the root, and what is there. */
export type GitHookState =
  | { readonly state: 'runs' | 'absent' | 'other' | 'inert'; readonly file: string }
  /**
   * What stands at the path is no file, `what` it is instead. `stops`: git
   * can execute it, tries to run it as the hook, fails, and stops every
   * commit. `ignored`: git cannot execute it, and skips it as it skips a
   * hook that is not executable.
   */
  | { readonly state: 'stops' | 'ignored'; readonly file: string; readonly what: string }
  /**
   * A file the account may not read, `reason` being why, and `runs` whether
   * git may execute it. One git may not execute it skips, with a hint, and
   * commits. One it may it runs, and a script the shell cannot read either
   * stops every commit there (measured with git 2.47 as an ordinary account),
   * where a program runs without being read: which it is cannot be read.
   */
  | { readonly state: 'unreadable'; readonly file: string; readonly runs: boolean; readonly reason: string }
  | { readonly state: 'unknown'; readonly reason: string };

/**
 * The advice for a missing hook, which init gives beside the file and doctor
 * with it. The hook is the guard for a write the agent's hooks never see,
 * one made through a shell (ADR-0005).
 */
export function missingGitHook(file: string | null): string {
  const where = file === null ? '' : ` (${file})`;
  return `no pre-commit hook runs spec-harness${where}: one refuses a commit that changes what the active brief protects, for any agent or none, a shell's writes included; run spec-harness init --git-hook --write to add it`;
}

/**
 * How to keep the files the rules live in from changing unread, on each
 * forge, as spec-core's ADR-0005 asks: the forge protects them, and CI checks
 * a change against the base branch's rules. GitLab Free has no Code Owners
 * approval, so there the person who merges is the reviewer.
 */
export const PROTECT_RULE_FILES =
  "Have the forge protect this file, the ADRs, the tool configurations and the CI configuration, so no change to them reaches the base branch without a person, and check each change in CI against the base branch's rules: " +
  'on GitHub, CODEOWNERS and a protected branch; on GitLab Premium, Code Owners; on GitLab Free, a protected branch no one pushes to, merged by Maintainers, agents as Developers, and pipelines that must succeed. ' +
  "spec-core's docs/adopting.md has the settings";

/**
 * The line to add to a hook the repository has of its own: node and the
 * script in the project's install, as Claude Code's hooks are run. git starts
 * a pre-commit hook at the top of the work tree it commits in, a linked
 * worktree's own, wherever the hook is kept, so the path is read from there.
 */
export const GIT_HOOK_LINE = `node ${BIN} hook git`;

/**
 * The hook init writes. It is a POSIX sh script on every platform, since Git
 * for Windows runs a hook with the sh it ships. git starts it at the top of
 * the work tree it commits in, so the project's install is read from there,
 * and where a linked worktree has none, from the repository's main work
 * tree: the work tree whose `.git` the common directory is, where `git
 * worktree add` was run and the project installed (ADR-0005). Where neither
 * has the install - a worktree of a repository nobody installed into, a
 * repository that shares its hooks with one that uses the harness - node
 * would end on a stack trace, so the hook says what is missing and where,
 * and the commit waits, as it did when npx found nothing to run.
 *
 * Where the work tree's `package.json` does not name the package, installing
 * the dependencies there brings no script: the commit checked out is one from
 * before the project took the harness up, or the package is not installed
 * through that file. The hook says so in place of advising the install. The
 * commit waits all the same: a file that names no package does not tell an
 * old commit from a project that installs the harness from a workspace of its
 * own, and a guard that let one through for the other would answer for
 * nothing.
 */
export const PRE_COMMIT = `#!/bin/sh
# spec-harness: refuse a commit that changes what the active brief protects.
# git runs this at the top of the work tree it commits in, a linked worktree's
# own, wherever the hook is kept: the project's install is read from there,
# or, where a linked worktree has none, from the repository's main work tree.
bin=${BIN}
if [ ! -f "$bin" ]; then
  common=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null)
  if [ "\${common##*/}" = .git ] && [ -f "\${common%/.git}/$bin" ]; then
    bin=\${common%/.git}/$bin
  elif grep -q '"${PACKAGE}"' package.json 2>/dev/null; then
    printf '%s\\n' "spec-harness: $bin is not in $PWD, the work tree git commits in, nor in its repository's main work tree: install the project's dependencies there, as with npm ci, and commit again" >&2
    exit 2
  else
    printf '%s\\n' "spec-harness: $bin is not in $PWD, the work tree git commits in, nor in its repository's main work tree, and package.json there names no ${PACKAGE}: a commit from before the project took it up has no hook to run, and installing its dependencies brings none, so the commit waits" >&2
    exit 2
  fi
fi
exec node "$bin" hook git
`;

/** The hook 0.19.0 to 0.22.0 wrote, run with the script at `bin`: 0.22.0's with this scope's, and the earlier releases' with the earlier scope's. */
function waitingPreCommit(bin: string): string {
  return `#!/bin/sh
# spec-harness: refuse a commit that changes what the active brief protects.
# git runs this at the top of the work tree it commits in, a linked worktree's
# own, wherever the hook is kept: the project's install is read from there,
# or, where a linked worktree has none, from the repository's main work tree.
bin=${bin}
if [ ! -f "$bin" ]; then
  common=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null)
  if [ "\${common##*/}" = .git ] && [ -f "\${common%/.git}/$bin" ]; then
    bin=\${common%/.git}/$bin
  else
    printf '%s\\n' "spec-harness: $bin is not in $PWD, the work tree git commits in, nor in its repository's main work tree: install the project's dependencies there, as with npm ci, and commit again" >&2
    exit 2
  fi
fi
exec node "$bin" hook git
`;
}

/** The hook 0.22.0 wrote, which advises the install at a commit from before the project took the harness up too. */
const RELEASED_PRE_COMMIT = waitingPreCommit(BIN);

/**
 * The hooks earlier releases wrote, each written over by `init --git-hook
 * --write`. 0.22.0's runs this scope's script, and only its words differ.
 * 0.10.0 to 0.21.0 ran the earlier scope's: 0.19.0 to 0.21.0 the hook 0.22.0
 * wrote, and 0.10.0 to 0.18.0 one that looks in no main work tree, as its tag
 * has it. Once that package is uninstalled either stops every commit, as
 * where the install is not there. A hook with anything else in it is the
 * repository's own.
 */
const EARLIER_PRE_COMMITS: readonly string[] = [
  RELEASED_PRE_COMMIT,
  waitingPreCommit(EARLIER_BIN),
  `#!/bin/sh
# spec-harness: refuse a commit that changes what the active brief protects.
# git runs this at the top of the work tree it commits in, a linked worktree's
# own, wherever the hook is kept: the project's install is read from there.
bin=${EARLIER_BIN}
if [ ! -f "$bin" ]; then
  printf '%s\\n' "spec-harness: $bin is not in $PWD, the work tree git commits in: install the project's dependencies there, as with npm ci, and commit again" >&2
  exit 2
fi
exec node "$bin" hook git
`,
];

/** Whether a pre-commit hook is one an earlier release of init wrote, which init writes again where asked to. */
export function isEarlierPreCommit(text: string): boolean {
  return EARLIER_PRE_COMMITS.includes(text);
}

/** What init says where it writes its hook over one an earlier release wrote that runs the earlier scope's script. */
export const HOOK_MOVED = `the hook an earlier release of init wrote, which runs ${EARLIER_BIN}, written again to run ${BIN}`;

/** What init says where it writes its hook over the one 0.22.0 wrote. */
export const HOOK_RENEWED = `the hook init wrote in 0.22.0, written again to say, where the script is not installed, whether package.json names ${PACKAGE}`;

/** What init says where it writes its hook over one an earlier release wrote, or null where the text is no such hook. */
export function earlierPreCommit(text: string): string | null {
  if (text === RELEASED_PRE_COMMIT) return HOOK_RENEWED;
  return isEarlierPreCommit(text) ? HOOK_MOVED : null;
}

/**
 * What doctor and init add of a hook whose text runs the harness through
 * npx: the hook init wrote through 0.9.1, or the line it advised for a hook
 * of the repository's own. A note, never a failure: the hook guards as it
 * did. npx starts npm to start node, and npm 12 says on stderr what it runs,
 * twice a commit. A comment that names the command runs nothing, and neither
 * does another runner's line, which is the repository's to choose.
 *
 * And of a hook whose text names the earlier scope's script, the hook init
 * wrote from 0.10.0 to 0.21.0 or the line it advised: it runs while that
 * package is installed, and the script is not there once it is not. A note
 * too: the hook runs as it did, and what it does once the package is gone
 * is the hook's own text to say.
 *
 * And of the hook 0.22.0 wrote, which guards as init's does and advises the
 * install at a commit from before the project took the harness up too, where
 * the install brings none: a note, so that the hook is written again.
 */
export function gitHookNote(text: string): string | null {
  const lines = text.split('\n');
  const npx = lines.some((line) => /^[^#]*\bnpx\b.*\bspec-harness\s+hook\s+git\b/.test(line));
  // What stands before a `#` is what the shell runs, as for npx above.
  const earlier = lines.some((line) => line.split('#')[0]!.includes(EARLIER_BIN));
  const said: string[] = [];
  if (npx) said.push(`it runs spec-harness through npx, which starts npm to start node on every commit, and under npm 12 prints two "npm notice run" lines each time: to run it with node from the project's install, as Claude Code's hooks are, replace the npx command there with "${GIT_HOOK_LINE}"`);
  if (earlier) {
    const mend = isEarlierPreCommit(text) ? `it is the hook an earlier release of init wrote, and spec-harness init --git-hook --write writes it again to run ${BIN}` : `name ${BIN} there in its place`;
    said.push(`it runs ${EARLIER_BIN}, the script of @descent-vtt/spec-harness, the name of this package's releases up to 0.21.0, which is not there once that package is uninstalled: ${mend}`);
  }
  if (text === RELEASED_PRE_COMMIT) {
    said.push(`it is the hook init wrote in 0.22.0, which advises installing the dependencies where the script is not there, at a commit from before the project took up ${PACKAGE} too, where they bring none: spec-harness init --git-hook --write writes it again`);
  }
  return said.length === 0 ? null : said.join('; ');
}

/** What doctor says of git's pre-commit hook. */
export function describeGitHook(hook: GitHookState): string {
  switch (hook.state) {
    case 'runs':
      return `${hook.file} runs spec-harness`;
    case 'inert':
      return `${hook.file} runs spec-harness, but is not executable, so git skips it: chmod +x ${hook.file}`;
    case 'other':
      return `${hook.file} does not run spec-harness: add the line "${GIT_HOOK_LINE}" to it`;
    case 'stops':
      return `${hook.file} is ${hook.what}, not a hook, and git stops every commit at it, since it cannot run it ("cannot spawn" on Windows, "cannot exec" elsewhere): nothing is checked there, and nothing is committed. Take it away, then run spec-harness init --git-hook --write`;
    case 'ignored':
      return `${hook.file} is ${hook.what}, not a hook, and is not executable, so git skips it and runs no hook: take it away, then run spec-harness init --git-hook --write`;
    case 'unreadable':
      if (!hook.runs) return `${hook.file} cannot be read (${hook.reason}), and is not executable, so git skips it and runs no hook: make it readable and executable, or take it away and run spec-harness init --git-hook --write`;
      return `${hook.file} cannot be read (${hook.reason}), so whether it runs spec-harness cannot be told: git runs it at a commit, and a script there that cannot be read stops every commit, where a program runs; make it readable`;
    case 'absent':
      return missingGitHook(hook.file);
    case 'unknown':
      return `where git runs its hooks cannot be told: ${hook.reason}`;
  }
}

/** spec-graph's configuration files, in the order spec-graph reads them; then a "spec-graph" key in package.json. */
export const SPEC_GRAPH_CONFIGS: readonly string[] = ['.spec-graph.json', 'spec-graph.config.json'];

/**
 * spec-graph's own patterns when its configuration names none, its
 * DEFAULT_PATTERNS as of 0.9.0. They decide only what init says, never what
 * it writes: `patterns` in the configuration replaces them, so writing the
 * briefs into it would freeze spec-graph's defaults into the file.
 */
const SPEC_GRAPH_DEFAULTS: readonly string[] = ['docs/**/*.md', 'doc/**/*.md', 'adr/**/*.md', 'rfcs/**/*.md', 'specs/**/*.md', '*.md'];

/** Whether spec-graph, configured as `config` says, reads the briefs in the directory `briefs`. */
export function graphReadsBriefs(config: Json, briefs: string): boolean {
  const configured = Array.isArray(config['patterns']) ? config['patterns'].filter((pattern): pattern is string => typeof pattern === 'string') : [];
  const list = parseGlobList(configured.length > 0 ? configured : SPEC_GRAPH_DEFAULTS, { dialect: 'path', caseSensitive: true, backslash: 'separator' });
  return list.ok && list.list.match(`${briefs}/001_brief.md`);
}

/**
 * What the history entry does. spec-graph reads a brief whose status says
 * `archived` as a record already; the entry makes one a record whatever word
 * its status uses, or none - and it does anything only where spec-graph
 * reads the briefs, which its defaults do not in `briefs/`.
 */
export function describeGraph(archiveGlob: string, briefs: string, reads: boolean, added: boolean): string {
  const history = added ? `read ${archiveGlob} as history` : `${archiveGlob} is history`;
  if (reads) return `${history}: an archived brief is a record whatever its status says, so a live brief that depends on one is not a stale premise`;
  return `${history}, for when spec-graph reads the briefs; its patterns do not reach ${briefs}/, so it checks none of them now: add "${briefs}/**/*.md" to its "patterns" if it should`;
}

/** What is said of a `historyPatterns` spec-graph refuses, by init and by {@link mergeSpecGraph}. */
export const HISTORY_UNREAD = '"historyPatterns" is not a list of path patterns, each a string, the shape spec-graph reads';

/**
 * spec-graph's configuration with the archive read as history, or `null`
 * when it already is. It throws an UnreadShape, a TypeError, whose message
 * is {@link HISTORY_UNREAD}, where `historyPatterns` is there and is not a
 * list of strings. spec-graph refuses such a configuration whole, `null`
 * and a list with one entry that is not a string alike, and checks nothing
 * under it; a list rewritten without the entry, or replaced, would drop
 * what the person wrote, so init leaves the file to them, and a caller
 * that writes whatever is not `null` would write a word over it.
 */
export function mergeSpecGraph(current: Json, archiveGlob: string): Json | null {
  const patterns = existing(SPEC_GRAPH, current, 'historyPatterns', PATTERNS, []);
  if (patterns.includes(archiveGlob)) return null;
  return kept(SPEC_GRAPH, current, { ...current, historyPatterns: [...patterns, archiveGlob] });
}
