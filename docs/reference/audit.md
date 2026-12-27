# `audit [brief]`

One report on a round, in four parts:

| Part | What it reports |
| --- | --- |
| The archive | What spec-brief's archive would refuse or warn about, run with `--dry-run`. |
| Assertions | The brief's own assertions through spec-guard: a goal that fails, or a premise (under a heading such as *The Defect, Measured*) that still holds after the round meant to change it. |
| Rulings | Rulings whose signatures do not verify. |
| Dependencies | Every dependency the round added to `package.json`, `Cargo.toml`, `go.mod`, `pyproject.toml`, `requirements*.txt`, NuGet project files or a `Gemfile`, and every package it [allowed to run install scripts](#install-scripts) in a `package.json`. |

## Install scripts

A dependency's install script is code no reviewer read, run on every contributor's machine and in CI when the dependency is installed. npm 12 runs one only where `allowScripts` in the project's `package.json` allows the package, and `npm install-scripts approve` writes the approval there. So the audit reads that field in each `package.json` the round changed, as npm reads it: an entry whose value is `true` is an approval, one whose value is `false` a denial, and any other value neither.

| The round | The audit reports |
| --- | --- |
| added an entry that is `true`, or turned one from `false` to `true` | `install-script-allowed`, a warning, as a new dependency is: it fails the audit under `--strict`, and no ruling covers it. |
| added an entry that is `false`, or turned one from `true` to `false` | `install-script-denied`, a note. |
| removed an entry | `install-script-entry-removed`, a note, which says whether the entry allowed or denied. |

- A denial and a removed entry are no grant, so neither is a warning.
- An entry is named as the manifest names it. npm pins an approval to the version a person reviewed, `canvas@3.1.0`, so one moved to `canvas@3.2.0` is a new approval, and the old entry a removed one.
- `--format json` lists them as `installScripts`, beside `dependencies`: each with its `file`, its `section` (`allowScripts`), its `name`, and `before` and `after`, each `"allowed"`, `"denied"` or `null`.

It reads no other grant ([ADR-0005](https://github.com/spec-family/spec-harness/blob/main/docs/adr/0005-a-guard-is-a-guardrail.md) has the reasons):

- `.npmrc`: npm reads `allow-scripts` there when `package.json` holds no entry, and `dangerously-allow-all-scripts` whenever it is set. `.npmrc` is not a manifest the audit reads.
- pnpm: pnpm 11 and 12 keep their approvals as `allowBuilds` in `pnpm-workspace.yaml`, YAML the audit has no reader for, and read nothing from the `pnpm` field of `package.json`. Bun's `trustedDependencies` and Yarn's `dependenciesMeta` are not read either.
- The package's own `preinstall`, `install`, `postinstall` and `prepare` scripts. They are the repository's own commands, on a line of the round's diff, where an approval turns on code that is in no diff; and `prepare` is where a package builds, so a round changes it for ordinary reasons. To have a round stop before it changes them, protect `package.json` in the brief.
- Whether npm honours a key. npm passes over a semver range, `canvas@^3`, and a dist-tag, `canvas@latest`, and reads the field in the project's root alone, warning about one in a workspace. The audit reports the entry as written, in whichever `package.json` holds it.

## What it could not measure

A part that could not be measured is a finding, never a silence. Each of these is a warning, which fails the audit only under `--strict`:

- `assertion-unreadable`: an assertion in the brief spec-guard cannot read, on its line, with spec-guard's reason. Nothing it states was run.
- `assertion-not-run`: an assertion in the brief spec-guard found and did not run, on its line, with the reason: inside code, raw HTML or front matter, which every supported spec-guard records, or in a comment never closed, which spec-guard records from 0.36.0. Close the comment with `-->`, or move it out of the code block; if it is an example, write it without the `<!--`, which spec-guard does not read as a directive.
- `assertion-unrecorded`: an `@assert` comment in the brief that spec-guard recorded nothing for, once for the brief, with the count and the line of the first. A comment an earlier comment that is not closed holds is recorded by no spec-guard, and one never closed by none before 0.36.0, so nothing it states was run. Close the comment, or the one before it, with `-->`; with spec-guard 0.30 to 0.35, upgrade it to 0.36.0 or later, which reports the first comment never closed. A quoted value of an `@assert` comment, as `pattern="<!-- @assert-count"`, is that assertion's text, and no comment of its own.
- `manifest-name-unread`: a name in `dependencies.manifests` that spec-core's glob cannot read, malformed or too large to compile, with the reason. The audit reads the manifests the other names name.
- `protection-rooted` and `ruling-path-rooted`: a pattern in `protectedFiles`, or a path of a signed ruling, that a leading `/` roots, alone or on a brace alternative, such as `/src/db/schema.ts`. It protects no path, so the round could change the file it meant to protect, or allows nothing, so the file is still refused. Write the protection without the slash; a ruling's path is fixed by a new ruling.
- `manifest-name-rooted`: a name a leading `/` roots at the filesystem's root, alone or on a brace alternative, such as `/package.json` or `{/Gemfile,Cargo.toml}`. Every path the audit reads is repository-relative, so the rooted part names no manifest; write the name without the slash, since a name is matched at any depth.

- `ruling-content-changed`: a file a verified ruling is [bound to](rulings.md#a-ruling-bound-to-content) that HEAD holds otherwise than the person ruled on, or holds no longer, with both blob ids: `ruling R-012-1 was signed for src/db/schema.ts as 9f2c..., and HEAD holds 41a0...`. The file changed after the person looked at it: have them rule on it again, or restore what they ruled on. The guard and the archive still read the ruling, since a hook cannot know a write's content before the write.

One is a note, which fails nothing: `history-shallow`, where the merge base was read in a history cut short, as a clone with `--depth` leaves it. git can find an older merge base there than the whole history has, and the round's changes then read as more than it made; fetch the whole history, as `fetch-depth: 0` or `GIT_DEPTH: 0` does in CI.

## What the round is measured by

What measures the round vouches for it, so the round does not choose it: the work tree's `.spec-harness.json` is the round's to edit. The base, the allowed-signers file, the section the rulings stand in and every other key a verdict reads, `branches`, `tools`, `dependencies` and `assertions`, are read from the configuration on a ref the round cannot move ([ADR-0006](https://github.com/spec-family/spec-harness/blob/main/docs/adr/0006-a-ruling-is-a-signed-commit.md), amended 2026-11-12 and 2026-12-24):

| Where | The base | The allowed signers, the section and the other keys |
| --- | --- | --- |
| `--base <ref>` | that commit | the file `rulings.allowedSigners` names, and the section `rulings.section` does, in the `.spec-harness.json` of that commit |
| the remote's default branch, `refs/remotes/origin/HEAD`, where git records one | what `base` says in the `.spec-harness.json` there, or that branch | as named there |
| neither | the base the work tree names, read again at the merge base of HEAD with it: what `base` says there, where it says one | as named there |

The third is weaker: where a round begins the branch its work tree names as the base, the merge base is the round's own commit. Pass `--base` in CI, where a fresh checkout records no default branch.

- A signer counts where the allowed-signers file lists it both on the base and at the merge base of HEAD with it. One added on the base while the round ran counts once the round is rebased onto it.
- `harness-config-changed`, an error, says where the work tree's file names another base, a branch that names another commit, another allowed-signers file or another section for the rulings: `the work tree's .spec-harness.json measures the round from evil, where origin/main has main: the round is measured from main`. The change counts once it is on the base. A round that has to change the file asks for a ruling on `.spec-harness.json`: where one a person signed, as [Rulings](rulings.md) has it, allows the file, the finding is a note that names it, `...; ruling R-001-1, signed by t@example.com, allows the change`, and fails nothing. A row no one signed, or one signed by a key the base's allowed signers do not list, allows nothing, and the error stands. Under `--allow-unmeasured` it is a warning.
- It says the same of `branches`, `tools`, `dependencies` and `assertions`, one finding for each key: `the work tree's .spec-harness.json sets "tools" to {"spec-brief":["node","x.mjs"]}, where origin/main has {}: a round is measured by what origin/main has`. A program that a round adds to `tools` is not run by its audit. Where it was the base that changed, take the base in. The keys that only the hook, a context packet or a probe reads, `outOfScope`, `context`, `probes`, `turnReport`, `protectHarness` and `writingTools`, are the work tree's own and are not compared.
- `brief-config-changed`, an error, says that spec-brief reads the round's briefs by another configuration than the base's: `.spec-brief.json says other than spec-brief's configuration on origin/main: the round changed it`. The configuration says which files are briefs, what their ids are and what the archive refuses, so all of it is compared, by what the JSON says: its layout, its line ends, the order of its keys and which of its two names it has make no difference; inside `plugins` the order of keys does. The finding says which side changed it.
  - `the base changed it after the round began`: take the base in.
  - `the round changed it`: merge the change to the base first, or take it out of the round. That holds for `init --write`, which adds the plugin, and for a repository that starts to use spec-brief: merge what `init` writes before the first round.
  - Or have a person rule on it with `spec-harness rule <id> --allow --bind`. Where the ruling is bound to what the file holds, the finding is a note; a ruling on the file that is bound to nothing, or to what the file held before, does not count here.
  - Under `--allow-unmeasured` it is a warning.
- A configuration of spec-brief's **above** the repository is not read. A checkout elsewhere, as CI's is, does not have it. Where the briefs cannot be listed without it, the message names the file: move it to the top of the repository.
- Where the base's `branches` read no brief in the branch's name and the round's do, the round's are read, so that the round is audited, and the change is reported.
- **Which brief is the round's, and what it allows, is asked of the base too.** The question is the same as for the work tree: the argument, `--brief` or `SPEC_BRIEF`, else the branch's name. The id and the file name that the round's own copy has are not asked by, since they are the round's to change. The base's briefs are listed in a temporary worktree, so the audit has to write to the repository's `.git` and to the temporary directory, and exits 2 where it cannot.

  | The briefs on the base | The audit |
  | --- | --- |
  | have the round's brief, the same id in the same file | decides by the base's copy |
  | have none that is named so | decides by the round's copy, with the note `brief-not-on-base`: `no brief of the round's name is on origin/main, so the round is measured by the brief it brings, 012`. Read the brief as a part of the round. |
  | have another that is named so, or have archived the brief the round works under | decides by the base's copy, with the error `brief-replaced`: `here the round's brief is 012, briefs/012_tokens.md, and it is 007, briefs/007_tokens.md, on origin/main` |
  | have more than one that is named so, or one by a later template of `branches` alone | exits 2: name the brief with `--brief` or `SPEC_BRIEF` |
  | cannot be listed | decides by the round's copy, with the error `brief-replaced` and spec-brief's reason |

- The brief that decides does so for every file changed between the merge base and HEAD, both names of a renamed one, and the pointer of a submodule. The pointer's path is the submodule's directory: to protect the submodule at `vendor/lib`, write `vendor/lib` or `vendor/**`, since `vendor/lib/**` alone does not match it. The change of a brief that is not on the base does not count yet.
  - A file it protects that no ruling allows is `archive/protected-file`, an error: `brief 001 does not empower this round to change src/db/schema.ts (protectedFiles: src/db/schema.ts), as the brief stands on origin/main, and the round changed it`. One that spec-brief's archive reports by the round's own copy is not said twice. A file that a spec-brief plugin of the project's own waives still needs a signed ruling here.
  - The files outside its scope are `archive/out-of-scope`, a warning.
  - The file of a brief that spec-brief lists in the round is left out: a round writes its own brief. One the round deleted is not.
  - Where the brief on the base cannot be read, every file is refused, for the round that repairs it too: mend it on the base first.
  - Where it names no affected and no protected file, the note `brief-names-no-file` says that no file is held to it.
- To widen what a round may change, merge the change of the brief to the base first, and take the base in. A renamed brief is the same: merge the new name first.
- **A base's name that is the name of two commits is refused**, exit 2, with `--allow-unmeasured` too: `git reads "main" as 1f0c..., and it is the name of refs/tags/main, 1f0c..., and of refs/heads/main, 88f1...: write in full the ref that is meant`. git reads a tag before a branch. No ruling counts under such a name either. Write `refs/remotes/origin/main`, or delete the tag. The name of a ref that leads to no commit, as a tag of a file's content or of a directory does, is refused in the same way: `git reads "main" as no commit, and it is the name of refs/heads/main, 88f1..., and of refs/tags/main, 5c2e...: write in full a ref that leads to a commit`.
- Where no commit is found for the base, as with a ref that was not fetched, or the round shares no commit with it, there is no base's copy to read, and the work tree's stands. Such a run is `unmeasured`, an error, and under `--allow-unmeasured` it passes with a round that wrote its own measure: fetch the base.
- What this does not cover is in [ADR-0006](https://github.com/spec-family/spec-harness/blob/main/docs/adr/0006-a-ruling-is-a-signed-commit.md): the text of a plugin or a script that the base's configuration names, what CI itself runs, a branch whose name names another brief or none, and a brief the round brings itself, among others.
- A `base` of `"main"` beside a remote whose default branch is `origin/main` names the same commit, and is no change.
- `doctor` reads the allowed-signers file the same way.

**The run fails, exit 1 and `ok: false`, where the round was not measured, or was measured by what it can change**, since 0.27.0: `unmeasured`, `archive/scope-unmeasured`, `harness-config-changed`, `brief-config-changed` and `brief-replaced` are errors, and `harness-config-unanchored`, an error, says where the base and the allowed signers were read at the merge base, as in a checkout that records no default branch of the remote: pass `--base origin/main`, or record it with `git remote set-head origin --auto`. **`--allow-unmeasured`** makes the first five warnings and leaves `harness-config-unanchored` out, so that nothing of this fails a run but under `--strict`. It lowers no `archive/protected-file`. `--require-measured`, the default, is still taken and changes nothing; the two together are refused, exit 2, since one of them would go unread. The MCP server's `audit_round` takes neither: it audits as the default does ([ADR-0005](https://github.com/spec-family/spec-harness/blob/main/docs/adr/0005-a-guard-is-a-guardrail.md)).

## What it measured

What was measured is said beside what was found, so an audit that found nothing can be told from one that checked nothing ([spec-core's nothing-measured-is-said](https://github.com/spec-family/spec-core/blob/main/docs/rules/tool-runs.md#nothing-measured-is-said)). It is the line above the counts, which stay the last line:

```text
measured: goals: 2 held, 0 failed · premises: 1 retired, 0 holding · archive: asked · rulings: none · dependencies: 3 changed, 0 unread
0 error(s), 0 warning(s), 1 note(s)
```

A brief that declares no assertion says `goals: none declared`, and draws no warning: a brief without assertions is a brief, and the archive still measures its round. An assertion spec-guard could not read, did not run or recorded nothing for is counted after the premises, `premises: 1 retired, 0 holding · unreadable assertions: 1 · assertions not run: 2 · unrecorded assertions: 1 · archive: asked`, and a count of none is left out. A round that changed an install-script policy has its entries counted at the end of the line, `· install scripts: 2 changed`; a round that changed none says nothing of them there.

`--format json` has the same as `measured`, beside `counts`, and `audit_round` says it too:

| Field | Holds |
| --- | --- |
| `changes` | `measured` or `unmeasured` |
| `archive` | `asked` or `unavailable` |
| `assertions` | `run` or `unavailable` |
| `goals` | counts: `held`, `failed` |
| `premises` | counts: `retired`, `holding` |
| `unreadableAssertions` | a count |
| `notRunAssertions` | a count |
| `unrecordedAssertions` | a count: the `@assert` comments recorded nothing for |
| `rulings` | counts: `verified`, `unverified`; of the verified, `bound` to content and `changed` since |
| `dependencies` | counts: `changed`, `unread` |
| `installScripts` | a count: `changed` |

## For a forge

`--format gitlab`, `sarif` or `github` prints the findings for a forge:

| Format | Prints | An error, a warning, a note |
| --- | --- | --- |
| `gitlab` | a GitLab Code Quality report | `major`, `minor`, `info` |
| `sarif` | SARIF 2.1.0 | levels `error`, `warning`, `note` |
| `github` | GitHub workflow commands | `error`, `warning`, `notice` |

- Each carries the finding's hint after its message.
- A finding with no file of its own is placed on the brief, and one with no line on line 1.
- The fingerprint is the SHA-256 of the rule, the file and the finding's `subject` - the assertion, ruling, dependency or name it is about - never of its message or line, so a reworded message or a line added above does not read as one problem fixed and another found.
- SARIF carries the fingerprint as `partialFingerprints.specHarnessFinding`, with what was measured as a note.

## In CI

A job that runs on every branch audits the round on a brief's branch, and on a branch that names no brief there is no round to audit. `--if-round` passes that run: where no argument, `--brief`, `SPEC_BRIEF` or branch names a brief ([Which brief](rounds.md#which-brief)), `audit` says so in one line and exits 0, where without the flag it exits 2. It asks spec-brief nothing then, so a repository with no `briefs/`, or without spec-brief installed, passes too.

- The branch that archived its brief is audited in part. A round archives its brief on its own branch before the branch merges, and the branch still names the brief, which spec-brief then lists as archived. Under `--if-round`, where the branch names a brief spec-brief has archived and git says this branch archived it, as [`doctor`](doctor.md) tells it, the archived file in HEAD and not at the merge base of the base and HEAD, `audit` says so in one line: `brief 020 was archived on this branch, which waits to merge: briefs/archive/020_compute.md is in HEAD and not at the merge base with main, 8835800a03b3, so its assertions and its open tasks are not looked at again; what the round changed was measured as a live round's is`. So the job checks out the whole history, with the base's branch in it, as one that runs `doctor` does.
  - What the round changed is then decided by the brief on the base ([What the round is measured by](#what-the-round-is-measured-by)), its rulings and dependencies are read, and the findings and their counts follow the line. The run exits as a live round's does: 1 for an error, or under `--strict` for a warning. Nothing in the repository says whether `spec-brief archive` ran or the file was moved by hand.
  - A link that `spec-brief archive` rewrote in a file the brief protects is a change of that file: rewrite it by a commit on the base after the archive, or have a ruling signed.
  - Rulings count as they did in the live brief before the commit that moved it, where the archived file holds their rows unchanged.
- A brief that is named and cannot be read fails as it does without the flag, exit 2: one spec-brief does not list; one spec-brief has archived that the flag, `SPEC_BRIEF` or the argument names; and spec-brief missing or unable to list the briefs where a brief is named. So does the branch's archived brief where the file is at the merge base already, a closed round's branch used again, and where git cannot say, as in a history that is shallow or where the base names no commit; the line then adds what `doctor` says of it: `the branch names brief 020, which is archived; a closed round writes nothing; whether brief 020 was archived on this branch, which waits to merge, cannot be told: the history is shallow, ...`.
- A round that is named is audited as it is without the flag.
- Where nothing names a brief, the line is `no brief is named by --brief, SPEC_BRIEF or the branch, so there is no round to audit, and --if-round passes the run`. Under `pretty` it is the output. The other formats print what a run that found nothing prints, and say the line on stderr, where a script or a forge reads none of it: `gitlab` an empty report; `sarif` a run with no result, the line as its note; `github` nothing.
- `--format json` says why a round was not audited in full, as `skipped`, which a run that audits one in full does not have:
  - `{ "reason": "no-brief-named", "brief": null }`, with `ok: true`, `brief`, `base` and `measured` `null`, every count 0 and no finding, dependency or install script;
  - `{ "reason": "archived-on-this-branch", "brief": "020" }` on the branch that archived brief 020, with `brief` and `measured` `null`, and `ok`, `base`, `counts`, `findings`, `dependencies` and `installScripts` as they were found. The other formats have its findings as a live round's.

On GitHub Actions, as a step of the [README's job](../../README.md#in-ci), which fetches the base with its history. `--base` names the branch the pull request merges into, or the repository's default branch on a push, as the forge has it, and the audit fails a run that could not measure the round ([What the round is measured by](#what-the-round-is-measured-by)); the branch name goes through `env`, never into the line itself, where a name could run as a command:

```yaml
      - if: ${{ !cancelled() }}
        env: # the branch the round merges into, as the forge names it, which the round cannot move
          BASE: origin/${{ github.base_ref || github.event.repository.default_branch }}
        run: npx --no-install @spec-family/spec-harness audit --if-round --base "$BASE" --format github
```

On Azure Pipelines and Jenkins the harness reads the branch from their own variables, since 0.27.0 ([Which brief](rounds.md#which-brief)), so the step needs no `SPEC_BRIEF`. On Azure Pipelines, with the whole history checked out and the base named as the pipeline has it:

```yaml
  - checkout: self
    fetchDepth: 0 # the base and its history
  - bash: npx --no-install @spec-family/spec-harness audit --if-round --base "origin/${SYSTEM_PULLREQUEST_TARGETBRANCHNAME:-main}" --format sarif > spec-harness.sarif
```

On Jenkins, in a multibranch pipeline, in an `sh` step: `npx --no-install @spec-family/spec-harness audit --if-round --base "origin/${CHANGE_TARGET:-main}"`. A tag build and Jenkins's `PR-12` name no brief. Where `SPEC_BRIEF` is set and the branch names another brief, `SPEC_BRIEF` wins.

In GitLab CI:

```yaml
spec-harness:
  image: node:22
  variables:
    GIT_DEPTH: 0 # the whole history, which the merge base is read from
  script:
    - git fetch origin main # the base's branch, read as remotes/origin/main
    - npm ci
    - npx --no-install @spec-family/spec-harness audit --if-round --base remotes/origin/main --format gitlab > gl-spec-harness.json
  artifacts:
    when: always
    reports:
      codequality: gl-spec-harness.json
```
