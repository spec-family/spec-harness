/**
 * The signed commit a ruling comes from (ADR-0006, amended 2026-12-23).
 *
 * A ruling counts where a commit that an allowed signer signed holds its row
 * and names it in its message. blame only says where to look: whatever it
 * answers, the signature covers the message and the tree that are read here.
 */

import type { DocumentReader } from './document.js';
import { ANSWER_MS, atMost, blameLines, carriesSignature, GitError, isShallow, objects, sharesHistory, timeFor, verifyCommit, type Failed, type Signature, type StoredObject } from './git.js';
import { NOTHING, versionOf, type Held, type Version } from './held.js';
import { LONGEST, namedIn, rulingLine, standsOn } from './rulings.js';

/** Who signed a ruling, or why it does not count and how a person makes it count. */
export type Origin = { readonly signer: string } | { readonly reason: string };

/** What says where the brief is, how it is read and whose signature counts. */
export interface Source {
  /** The brief, from the directory git is run in. */
  readonly file: string;
  readonly section: string;
  readonly reader: DocumentReader;
  readonly signersFile: string;
  /** The base commit, whose history a commit that counts shares. */
  readonly base: string;
  readonly cwd: string;
}

/** A ruling looked for in the history that ends at a commit, whose brief holds it. */
interface Search {
  readonly held: Held;
  readonly commit: string;
}

const lineOf = ({ row }: Held): string => rulingLine(row.id, row.decision);

/** How a person has a ruling count whose row stands as they want it. */
const again = (held: Held): string => `to have it count, a person changes a word of its note and commits it signed, with the line "${lineOf(held)}" in the message`;

const short = (sha: string): string => sha.slice(0, 12);

const ID_LINE = 'id in the front matter of the brief';

/** The items under each key they give, in the order they came. */
function grouped<T>(items: readonly T[], keyOf: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [item]);
    else group.push(item);
  }
  return groups;
}

/**
 * For each ruling of the work tree's brief that `wanted` holds, by its id,
 * who signed the commit it comes from, looked for from the commit `head` on.
 */
export async function originsOf(wanted: Version, head: string, { file, section, reader, signersFile, base, cwd }: Source): Promise<Map<string, Origin>> {
  const origins = new Map<string, Origin>();
  // The first reason stands, for it is the nearest to HEAD, and a signer
  // found on another side of a merge replaces it.
  const refuse = (id: string, reason: string): void => {
    if (!origins.has(id)) origins.set(id, { reason });
  };
  const versions = new Map<string, Version | Failed>();
  /** The rulings of a brief as git stores it. Whatever is no file holds none. */
  const read = (object: StoredObject | null | undefined): Version | Failed => {
    if (object?.type !== 'blob') return NOTHING;
    const { text } = object;
    const known = versions.get(text);
    if (known !== undefined) return known;
    // Reading is this process's own work, which no limit on git's stops.
    // Asked before it, the time that is left holds the write by this name;
    // what ends a reading under way is the hook's own limit (limit.ts).
    const { ms, said } = timeFor(ANSWER_MS);
    if (ms === 0) throw new GitError(`an earlier version of ${file} was not read: ${said} had passed`);
    const version = text.length > LONGEST ? { failed: `it is longer than ${LONGEST} characters` } : versionOf(text, reader.sectionTables(text, section).tables);
    versions.set(text, version);
    return version;
  };

  // 1. The commit at HEAD holds the row as the work tree has it.
  for (const [id, lines] of wanted.doubled) refuse(id, `its id ${standsOn(lines)} of the brief, so neither counts; give each a new id of its own and commit them signed, with a line "ruling <id>: allow" in the message for each that is to count`);
  const stored = await objects([`${head}:./${file}`], cwd);
  const committed = 'failed' in stored ? stored : read(stored[0]);
  if ('failed' in committed) {
    for (const id of wanted.rulings.keys()) refuse(id, `the brief at HEAD cannot be read: ${committed.failed}`);
    return origins;
  }
  let front: Search[] = [];
  for (const [id, held] of wanted.rulings) {
    const other = committed.rulings.get(id);
    const doubled = committed.doubled.get(id);
    if (other?.exact === held.exact) front.push({ held: other, commit: head });
    else if (doubled !== undefined) refuse(id, `its id ${standsOn(doubled)} of the brief at HEAD, so neither counts; give it a new id and commit it signed, with a line "ruling <id>: allow" in the message`);
    else if (other !== undefined && other.brief !== held.brief) refuse(id, `the ${ID_LINE} is not the one that HEAD has; ${again(held)}`);
    else refuse(id, `its row is not committed; a person commits it signed, with the line "${lineOf(held)}" in the message`);
  }

  /** Of each commit looked at, its signature and the rulings that its message names. */
  const signatures = new Map<string, { readonly signature: Signature; readonly names: ReadonlySet<string> }>();
  /** Whether each commit that names a ruling has a commit in common with the base, as far as this clone and git can say. */
  const shares = new Map<string, boolean | 'cut short' | Failed>();
  const seen = new Set<string>();
  while (front.length > 0) {
    // 2. A commit to look at: the one blame names for the row's line.
    const found: { readonly held: Held; readonly sha: string }[] = [];
    await atMost([...grouped(front, (search) => search.commit)], async ([commit, searches]) => {
      const blamed = await blameLines(commit, file, searches.map(({ held }) => held.line), cwd);
      for (const { held } of searches) {
        const sha = 'failed' in blamed ? undefined : blamed.get(held.line);
        if (sha !== undefined) found.push({ held, sha });
        else refuse(held.row.id, `git could not say which commit wrote its row: ${'failed' in blamed ? blamed.failed : 'it named none'}`);
      }
    });
    // 3. An allowed signer signed it. One that carries no signature is told
    // by its text, all of them with one process: the agent makes the commits.
    const unread = [...new Set(found.map(({ sha }) => sha))].filter((sha) => !signatures.has(sha));
    const commits = await objects(unread, cwd);
    if ('failed' in commits) {
      for (const { held } of found) refuse(held.row.id, `the commit that last changed its row cannot be read: ${commits.failed}`);
      break;
    }
    await atMost([...unread.entries()], async ([index, sha]) => {
      // mutation-equivalent next-line StringLiteral `''` -> `"Stryker was here!"`: neither text carries a signature
      const text = commits[index]?.text ?? '';
      const signature: Signature = carriesSignature(text) ? await verifyCommit(sha, signersFile, cwd) : { good: false, principal: null, detail: '' };
      signatures.set(sha, { signature, names: signature.good ? namedIn(signature.message) : new Set() });
    });
    const signed = found.flatMap(({ held, sha }) => {
      const { signature, names } = signatures.get(sha)!;
      if (signature.good) return [{ held, sha, signature, names, by: `commit ${short(sha)} is signed` }];
      // git's own words are a sentence, and here the first part of one.
      refuse(held.row.id, `commit ${short(sha)} last changed its row, and ${signature.detail.replace(/\.$/, '') || 'it is not signed'}; ${again(held)}`);
      return [];
    });
    // 4. The tree that the signature covers holds the row.
    const trees = [...new Set(signed.map(({ signature }) => signature.tree))];
    const briefs = await objects(trees.map((tree) => `${tree}:./${file}`), cwd);
    if ('failed' in briefs) {
      for (const { held, by } of signed) refuse(held.row.id, `${by}, and its brief cannot be read: ${briefs.failed}`);
      break;
    }
    const inTree = new Map(trees.map((tree, index) => [tree, read(briefs[index])]));
    const naming: (typeof signed)[number][] = [];
    const unnamed = signed.filter((one) => {
      const { held, signature, names, by } = one;
      const { id } = held.row;
      const version = inTree.get(signature.tree)!;
      const there = 'failed' in version ? undefined : version.rulings.get(id);
      const doubled = 'failed' in version ? undefined : version.doubled.get(id);
      if ('failed' in version) refuse(id, `${by}, and its brief cannot be read: ${version.failed}; ${again(held)}`);
      else if (doubled !== undefined) refuse(id, `${by}, and its id ${standsOn(doubled)} of the brief there, so neither counts; ${again(held)}`);
      else if (there !== undefined && there.brief !== held.brief) refuse(id, `${by} and wrote its line, and the ${ID_LINE} has changed since; ${again(held)}`);
      else if (there?.exact !== held.exact) refuse(id, `${by} and wrote its line, and ${file} held no such ruling there: the header of its table, its section or the name of the brief has changed since; ${again(held)}`);
      // 5. The message that the signature covers names the ruling.
      else if (names.has(lineOf(held))) naming.push(one);
      else return true;
      return false;
    });
    // 6. The commit is of this repository's history. A signer of several
    // repositories signs rulings in each, and whoever can commit can merge
    // the history of another. A person rules on a branch of the base, so a
    // ruling of this one always has a commit in common with it.
    await atMost([...new Set(naming.map(({ sha }) => sha))].filter((sha) => !shares.has(sha)), async (sha) => {
      const shared = await sharesHistory(base, sha, cwd);
      shares.set(sha, shared === false && (await isShallow(cwd)) === true ? 'cut short' : shared);
    });
    for (const { held, sha, signature, by } of naming) {
      const { id } = held.row;
      const shared = shares.get(sha)!;
      if (shared === true) origins.set(id, { signer: signature.principal });
      else if (shared === false) refuse(id, `${by} and names it, and it shares no commit with the base: it is of the history of another repository; ${again(held)}`);
      else if (shared === 'cut short') refuse(id, `${by} and names it, and no commit that it shares with the base is in this clone; fetch the whole history, with git fetch --unshallow`);
      else refuse(id, `${by} and names it, and git could not say whether it shares a commit with the base: ${shared.failed}`);
    }
    // 7. A signed commit that does not name it can have changed how the row
    // is written and nothing it says, as a formatter does. Then the ruling
    // comes from before it, and each parent that says the same is asked.
    const parents = [...new Set(unnamed.flatMap(({ signature }) => signature.parents))];
    const before = await objects([...parents, ...parents.map((parent) => `${parent}:./${file}`)], cwd);
    if ('failed' in before) {
      for (const { held, by } of unnamed) refuse(held.row.id, `${by} and does not name it, and what stood before it cannot be read: ${before.failed}`);
      break;
    }
    const at = new Map(parents.map((parent, index) => [parent, { here: before[index] !== null, version: read(before[parents.length + index]) }]));
    front = unnamed.flatMap(({ held, signature, by }) => {
      const { id } = held.row;
      const holding = signature.parents.flatMap((parent) => {
        const { version } = at.get(parent)!;
        const other = 'failed' in version ? undefined : version.rulings.get(id);
        return other?.parts === held.parts ? [{ held: other, commit: parent }] : [];
      });
      const missing = signature.parents.find((parent) => !at.get(parent)!.here);
      if (holding.length > 0) return holding;
      if (missing !== undefined) refuse(id, `${by} and does not name it, and commit ${short(missing)} before it is not in this clone; fetch the whole history, with git fetch --unshallow`);
      else refuse(id, `${by} and wrote its row, and no line of its message begins with "${lineOf(held)}"; ${again(held)}`);
      return [];
    }).filter(({ held, commit }) => {
      const key = `${commit} ${held.row.id}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }
  return origins;
}
