# Contributing

## Getting started

```bash
npm ci
npm run lint      # tsc --noEmit, strict
npm run build     # emits dist/; a few integration tests run bin/spec-harness.js
npm test          # vitest: the unit suite and the integration suite
```

Node 22 or later. There are no runtime dependencies. The working agreements
and the module layout are in [`AGENTS.md`](AGENTS.md); the decisions and what
they cost are in [`docs/adr/`](docs/adr/README.md). Mutation testing runs in
GitHub Actions, not on a workstation: a pull request runs the mutants of the
lines it changes (below), and every mutant runs weekly, before each release
and on request (Actions, Mutation, Run workflow).

npm 10, 11 and 12 install the same tree from the lockfile and run the same
suite. `npm ci` leaves the lockfile as it is under each of them; npm 10's
`npm install` writes it back without the `libc` fields npm 11 and 12 keep, so
a change to the lockfile is made with npm 11 or later.

A run of the suite works in one directory of its own in the system's
temporary directory, `spec-harness-test-*`, and removes it when it ends. A
run that is ended early leaves that directory, and a later run removes it
once a day has passed, with any other of that name
([ADR-0010](docs/adr/0010-toolchain-and-verification.md)).

`src/vendor/spec-core/` is spec-core's, copied by its `scripts/vendor.mjs` and
verified by hash. It is never edited here.

## A pull request and the mutation gate

Every pull request runs the mutants of the lines it adds or changes, on its
merge into main, from the merge base, against the whole suite: the
`mutation` job in `ci.yml`, which `all green` requires (spec-core's
[rules for the mutation gate](https://github.com/spec-family/spec-core/blob/main/docs/rules/mutation-gate.md);
[ADR-0010](docs/adr/0010-toolchain-and-verification.md), amended
2026-12-06). It runs in CI and not on a workstation, and it costs in
proportion to the change: a plan, one start of Stryker after a build, and
the shards the mutants need. A pull request that changes no mutated line
still starts Stryker once, so an update of Stryker or vitest that breaks it
fails its own pull request. Every push to a pull request runs it again and
ends the run before it.

It fails on a mutant of a changed line that no test detects (Survived or
NoCoverage) and nothing explains, and on a Timeout of Stryker's clock. A
Timeout of Stryker's hit counter, a mutant that looped, is caught. The
job's summary names each mutant that failed it, by file, line, mutator and
replacement. Answer each one in the pull request:

- kill it, with a test the pull request adds;
- or, where no test can tell it from the code, explain it beside its line,
  one mutant at a time, as
  ``// mutation-equivalent next-line <Mutator> `<original>` -> `<replacement>`: <reason>``.
  The mutant still runs, and a test that kills it later fails the run
  until the comment goes. A `// Stryker disable next-line <Mutator>: <reason>`
  is only for a mutant that cannot run: one mutator, directly above its line.

Every mutant runs weekly, Monday 06:00 UTC, and before each release,
against `mutation-baseline.json`, the record of the undetected mutants
known when it was written, each by file, mutator, text and replacement. A
run with one undetected and not in the record is red; the run's
`mutation-report` artifact has `summary.json`, `survivors.txt` and
`baseline.next.json`, the record it makes. A pull request kills, explains
or records each new one; a mutant gone from the record goes from the next.
To run every mutant of a branch before then, dispatch it there (Actions,
Mutation, Run workflow): a bump of spec-brief or spec-guard, which the
integration suite runs, moves verdicts on lines no pull request changed.

A source added under `src/` is mutated without anything being written. A
file left out of the list fails `tests/mutation-gate.test.ts` unless
Stryker makes no mutant of it.

## Sibling minimums

The oldest release of each sibling this one runs is `MINIMUM_VERSIONS` in
`src/versions.ts`, and the same minimums are `peerDependencies` in
`package.json`. A test fails when the two disagree, so a change to one is a
change to both. Raising a minimum asks every repository with the older
sibling to upgrade it; say so in the changelog, and why
([ADR-0011](docs/adr/0011-releases-are-staged-by-ci.md)).

`devDependencies` and the lockfile hold spec-brief and spec-guard at their
newest releases, so `npm test` runs what a user installs today. CI's
`test (minimum siblings)` job runs the suite again at the minimums. To do the
same here:

```bash
npm install --no-save $(node scripts/minimum-siblings.ts)
node scripts/minimum-siblings.ts --installed   # exits 1 unless those are installed
npm test
npm ci                                         # the newest again
```

When the suite fails at the minimums and passes at the newest, the harness
relies on something the minimum lacks: change the harness, or raise the
minimum.

## Releasing

Versions are staged by CI from a tag and released by a maintainer with a
second factor, never published from a workstation
([ADR-0011](docs/adr/0011-releases-are-staged-by-ci.md)).

1. On a branch, set the version and give it notes:
   `npm version <x.y.z> --no-git-tag-version`, set the same version in
   `.claude-plugin/plugin.json` and twice in `server.json` (`version`, and
   the package's `version`), then move the changelog's `## Unreleased`
   entries under `## <x.y.z>`. The test suite fails until the changelog has
   a section for the version and the manifest and `server.json` carry it.
   The plugin's entry
   in `.claude-plugin/marketplace.json` names no version: Claude Code reads
   the manifest's first, and `claude plugin validate` warns where both do.
2. Merge to main.
3. Tag the merge commit and push the tag:

   ```bash
   git tag -a v<x.y.z> -m "spec-harness <x.y.z>"
   git push origin v<x.y.z>
   ```

The release workflow waits for main's CI of the tagged commit and runs every
mutant of it, and packs nothing until that CI has passed and no undetected
mutant is missing from `mutation-baseline.json`. Where main's run of the
commit failed on a runner or was cancelled, re-run that run (Actions, CI,
the run, Re-run jobs) and then the release's `ci` job. A tag pushed before
main's run of its commit is listed waits ten minutes for it. Then it packs,
stages the version on npm with provenance and makes the GitHub release.
Then a maintainer releases it with a second factor:
`npm stage list @spec-family/spec-harness`,
`npm stage view <id>`, `npm stage approve <id>`. A prerelease (`0.2.0-rc.1`)
is staged under the `next` dist-tag. To try the workflow without publishing,
run it by hand from main (Actions, Release, Run workflow): it does everything
but the signing, the upload and the GitHub release, and reads main's CI of
main's head, so a rehearsal from another branch fails at `ci`. It can try
another npm than the one the release pins, without moving the pin: name one
exact version in its `npm_version` input, as in
`gh workflow run release.yml --ref main -f npm_version=12.2.0`. A tag stages
with the pin whatever was rehearsed, and ADR-0011 says what a rehearsal does
and does not show.

4. Once npm serves the version, list it in the official MCP Registry:

   ```bash
   gh workflow run mcp-registry.yml --ref main -f version=<x.y.z>
   ```

   or Actions, MCP Registry, Run workflow, with the version.
   [`mcp-registry.yml`](.github/workflows/mcp-registry.yml) lists the server
   as `io.github.spec-family/spec-harness`. The registry reads the package
   from npm, so the listing waits for the approval, which GitHub never hears
   of. The workflow checks out the version's tag; stops unless `server.json`,
   `package.json` and npm all name the version, and npm serves it with
   `server.json`'s name as its `mcpName`; downloads `mcp-publisher` at one
   version and checks its SHA-256; logs in with the run's GitHub OIDC token,
   which needs no secret; and publishes `server.json`. A run before the
   approval stops at npm, and says so.

### Once, before the first release under a name

npm attaches a trusted publisher only to a package that exists, so the name is
claimed by hand with a placeholder that has no code in it, and every version
with code comes from the workflow. `@descent-vtt/spec-harness` was set up so
before 0.1.0, and `@spec-family/spec-harness`, the name from 2026-10-26,
before 0.22.0.

1. **Publish the placeholder.** In an empty directory outside the repository,
   so that nothing of the work tree can be packed, write this `package.json`
   and publish it with your second factor:

   ```json
   {
     "name": "@spec-family/spec-harness",
     "version": "0.0.0",
     "description": "A placeholder that claims the name for spec-harness. It contains no code; install 0.22.0 or later.",
     "license": "MIT",
     "repository": {
       "type": "git",
       "url": "git+https://github.com/spec-family/spec-harness.git"
     }
   }
   ```

   ```bash
   npm pack --dry-run                    # one file: package.json
   npm publish --access public
   npm view @spec-family/spec-harness    # 0.0.0, the latest
   ```

2. **Attach the trusted publisher.** On npmjs.com, in the package's settings,
   add a trusted publisher: GitHub Actions, repository
   `spec-family/spec-harness`, workflow `release.yml`, environment `npm`.
3. **Close every other way in.** In the same settings, set publishing access
   to require two-factor authentication and disallow tokens. The workflow and
   a person with a second factor are then the only ways to publish.
4. **Release 0.22.0** as above: tag the commit on main that carries it, wait
   for the run to stage it, and approve it. The `npm` environment is the one
   0.1.0's run created, which came with the repository when it moved; a
   required reviewer, if a release should wait for one, goes on it.
5. **Deprecate the placeholder** once a version with code is installable:

   ```bash
   npm deprecate @spec-family/spec-harness@0.0.0 "A placeholder without code; install 0.22.0 or later."
   ```

## Commits

A subject that says what changed, in the imperative, and a body that says
why. Changes reach main through pull requests.
