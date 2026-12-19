/**
 * Which brief a branch is working on, read from its name.
 *
 * A round runs on a branch, and naming the branch after the brief is the one
 * convention every repository that runs agents on briefs already has. Reading
 * it from there keeps the harness stateless: no file says which brief is
 * active, so no file can say it wrongly (ADR-0004).
 *
 * A template is a branch name with `{id}` where the id goes and `*` for any
 * run of characters other than `/`: `brief/{id}`, `*\/brief-{id}`. A brief's
 * id can hold hyphens, `rotate-tokens` or `BR-7`, and the topic after it is
 * joined to it by one, so a branch names candidates, not one id:
 * `brief/012-rotate-tokens` names 012, 012-rotate and 012-rotate-tokens, and
 * the brief is the longest of them that spec-brief lists, two of them
 * listed being no name at all (briefs.ts, findActive). Each ends before a
 * hyphen or where the letters, digits and hyphens end, whatever ends them,
 * so `brief/012x` names 012x, never 012, and `brief/012+x` names 012
 * (docs/records/2026-12-13-a-branch-names-the-longest-brief.md).
 */

/**
 * The run an id is read from, where a template's prefix ends: a letter or a
 * digit, then letters, digits and hyphens. Read from the start of what
 * follows the prefix, so that no bound on an index is written to be one past
 * the end, which no test could tell from its mutant.
 */
const RUN = /^[A-Za-z0-9][A-Za-z0-9-]*/;

/**
 * The ids that open `rest`: the run, cut before each of its hyphens, and
 * whole, whatever follows it. A character that is no separator ends a run
 * as `_` does: read as ending none, it let `brief/001-rotate-tokens+fix`
 * run as 001 beside a listed 001-rotate-tokens, and `brief/001+fix` name
 * no brief, so that no write was checked. Reading more ids only adds
 * candidates, and two that name briefs are refused. Shortest first, so
 * where a branch named an id before 0.28.0, the letters and digits before
 * the first separator, it is the first here. `012--x` gives `012-` among
 * them, as spec-core's conformance vector reads a run, and no brief
 * spec-brief lists has that id.
 */
function idsAt(rest: string): string[] {
  const run = RUN.exec(rest)?.[0];
  if (run === undefined) return [];
  return [...[...run.matchAll(/-/g)].map((hyphen) => run.slice(0, hyphen.index)), run];
}

/**
 * The offsets in `name` at which a template prefix can end, in increasing
 * order, by dynamic programming over prefix and name, so a template of many
 * stars costs their product and never an exponent.
 *
 * The offsets reached are a set, built from the name's characters and from
 * offsets reached, never from a bound: a star reaches each offset from one
 * it was reached at to the first slash, and a character the offset after
 * each one it stands at. An offset at the end of the name starts no id, and
 * a star adds none there, which is what the table this replaced said by a
 * bound one past the end; no test could tell that bound from its mutant
 * either way, and a sweep read some of those mutants as timeouts and some as
 * survivors. Each set is filled in increasing order, so its own order is the
 * one `idFromBranch` reads in.
 */
function prefixEnds(prefix: string, name: string): ReadonlySet<number> {
  let reach = new Set([0]);
  for (const token of prefix) {
    const next = new Set<number>();
    if (token === '*') {
      let open = false;
      name.split('').forEach((character, at) => {
        if (reach.has(at)) open = true;
        if (open) next.add(at);
        if (character === '/') open = false;
      });
    } else {
      for (const at of reach) if (name.charAt(at) === token) next.add(at + 1);
    }
    reach = next;
  }
  return reach;
}

/** Why a template cannot be used, or `null`. */
export function templateError(template: string): string | null {
  const count = template.split('{id}').length - 1;
  if (count !== 1) return `"${template}" must contain {id} exactly once`;
  if (!template.endsWith('{id}')) return `"${template}" must end with {id}; whatever follows the id is the branch's own`;
  return null;
}

/**
 * The brief ids a branch name carries under one template: the ids at every
 * place the template's prefix can end, each once, in the order of those
 * places and shortest first at each, so the first a place gives is the one
 * id it gave before 0.28.0, where it gave one. A star before `{id}`, as in
 * `*-{id}`, can end at more than one place, and every place counts:
 * `x-12-y` gives 12, 12-y and y. Taking the first place that gives one
 * would choose between two briefs the name could mean without saying so,
 * where every place lets two that name briefs be refused
 * (docs/records/2026-12-13-a-branch-names-the-longest-brief.md).
 *
 * The cost is the ids of each place: a name of n characters has at most n
 * places a star ends at, and each at most n ids, so a name read through a
 * template with a star right before its id costs n² ids, of n characters at
 * most each; a default template's prefix ends at one place.
 */
export function idFromBranch(template: string, name: string): string[] {
  if (templateError(template) !== null) return [];
  const prefix = template.slice(0, -'{id}'.length);
  const ids = new Set<string>();
  for (const start of prefixEnds(prefix, name)) for (const id of idsAt(name.slice(start))) ids.add(id);
  return [...ids];
}

/** A ref that names a branch, which Azure Pipelines names a branch by. */
const HEADS = 'refs/heads/';

/** Whether this is an Azure Pipelines job: `TF_BUILD`, which it sets to `True`, set to anything but `false` or `0`, as doctor reads it (configure.ts, onCiRunner). */
function onAzure(env: Readonly<Record<string, string | undefined>>): boolean {
  const value = (env['TF_BUILD'] ?? '').trim().toLowerCase();
  return value !== '' && value !== 'false' && value !== '0';
}

/**
 * The branch a CI run is building, as the forge names it, for a checkout on
 * no branch: CI checks out a commit, and without the branch a round's own
 * run would name no brief. In order: a GitHub pull request's head branch; the
 * branch a GitHub push built; a GitLab merge request's source branch; the
 * branch a GitLab pipeline built; on Azure Pipelines, a pull request's source
 * branch, then the branch a run built; on Jenkins, a multibranch pull
 * request's source branch, then the branch a run built. Each is read only
 * where it names a branch - GitHub's `GITHUB_REF_NAME` names a tag too, so
 * only when `GITHUB_REF_TYPE` says `branch`; Azure's `BUILD_SOURCEBRANCH`
 * names a tag or a pull request's merge ref too, so only a `refs/heads/`
 * one; Jenkins' `BRANCH_NAME` names a pull request (`PR-12`) or a tag too,
 * so only where `CHANGE_ID` and `TAG_NAME` are not set - and Azure's and
 * Jenkins' only on their runners, as `TF_BUILD` and `JENKINS_URL` say one
 * (ADR-0004, amended 2026-12-05): `BRANCH_NAME` is a name anything can
 * set. An empty one is not set. `null` outside CI.
 */
export function ciBranch(env: Readonly<Record<string, string | undefined>>): { readonly branch: string; readonly source: string } | null {
  const named = (name: string): { branch: string; source: string } | null => {
    const value = env[name]?.trim() ?? '';
    return value === '' ? null : { branch: value, source: name };
  };
  const set = (name: string): boolean => (env[name]?.trim() ?? '') !== '';
  // Azure Repos names a pull request's source as a ref, a GitHub one by its
  // name alone; a run's branch is always a ref.
  const head = (name: string, prefixed: boolean): { branch: string; source: string } | null => {
    const found = named(name);
    if (found === null) return null;
    // `refs/heads/` and nothing after it names no branch.
    if (found.branch.startsWith(HEADS)) return found.branch.length > HEADS.length ? { ...found, branch: found.branch.slice(HEADS.length) } : null;
    return prefixed ? null : found;
  };
  const azure = onAzure(env);
  const jenkins = set('JENKINS_URL');
  return (
    named('GITHUB_HEAD_REF') ??
    (env['GITHUB_REF_TYPE'] === 'branch' ? named('GITHUB_REF_NAME') : null) ??
    named('CI_MERGE_REQUEST_SOURCE_BRANCH_NAME') ??
    named('CI_COMMIT_BRANCH') ??
    (azure ? (head('SYSTEM_PULLREQUEST_SOURCEBRANCH', false) ?? head('BUILD_SOURCEBRANCH', true)) : null) ??
    (jenkins ? (named('CHANGE_BRANCH') ?? (set('CHANGE_ID') || set('TAG_NAME') ? null : named('BRANCH_NAME'))) : null)
  );
}

/**
 * The ids of every template that yields any, in the templates' order, each
 * template's shortest first; none for a head on no branch, which names no
 * brief. A template that yields none adds no list, so no list is empty.
 * findActive reads a branch through this: where the templates' ids together
 * name more than one brief, the branch is refused, so the order of the
 * templates never chooses between two briefs (ADR-0004, amended 0.30.0).
 */
export function briefIdsFromBranch(templates: readonly string[], name: string | null): string[][] {
  if (name === null) return [];
  return templates.map((template) => idFromBranch(template, name)).filter((ids) => ids.length > 0);
}

/**
 * The ids of the first template, in order, that yields any: what the branch
 * is said to name where spec-brief is not asked, its shortest the one id a
 * branch named before 0.28.0. findActive reads the branch itself, from the
 * templates and the name, and takes no ids.
 */
export function briefIdFromBranch(templates: readonly string[], name: string | null): string[] {
  return briefIdsFromBranch(templates, name)[0] ?? [];
}

/**
 * An id as the brief it names: the number, when it is all digits, since a
 * branch says `brief/12` of a brief whose file says `012`; the id as written
 * otherwise. Two ids name one brief where these are equal, so briefs can be
 * looked up by it, where comparing each id a branch carries with each brief
 * costs their product. The number is its digits without leading zeros, or
 * `0` where all are zeros, in time linear in its length: an id of a million
 * digits is not parsed as a number, which took a third of a second.
 */
export function idKey(id: string): string {
  return /^\d+$/.test(id) ? id.replace(/^0+/, '') || '0' : id;
}

/** Whether two ids name the same brief: equal as written, or equal as numbers when both are all digits. */
export function sameId(a: string, b: string): boolean {
  return idKey(a) === idKey(b);
}
