# `escalate`, `rule`, `rulings`

```bash
# the agent, when the round cannot be done without a protected file
npx --no-install @spec-family/spec-harness escalate --path src/db/schema.ts \
  --reason "Rotation needs a rotated_at column." \
  --option "Allow: one additive column" --option "Refuse: rotation keeps no timestamp" \
  --recommend "Allow; the column is additive."

# the person
npx --no-install @spec-family/spec-harness escalate --show E-012-1
npx --no-install @spec-family/spec-harness rule E-012-1 --allow --note "Add rotated_at only."
git commit -S -m "ruling R-012-1: allow" -- briefs/012_rotate-tokens.md
```

A memo is what a person rules on, so none is written with a part that says nothing: a path, the reason, a recommendation or an option that is empty is [refused](command-line.md#an-input-that-names-nothing), by `escalate` and by the server's `request_escalation` alike. An option is `"<label>: <cost>"`: the label names the choice and may not be empty, and the cost may be left out, the memo then giving the choice alone.

Requests wait under git's directory, in `spec-harness/escalations` (ADR-0003). Where something that is no directory stands at either path, `escalate` and `rule` say which, exit 2, in a line: `.git/spec-harness is not a directory, where spec-harness keeps its state in one: move it away, and run the command again`.

`escalate --list` prints every request that waits, whichever round raised it, and `escalate --show <id>` one memo. Neither raises a request, so neither reads `--path`, `--reason`, `--option`, `--recommend` or `--brief`, and either beside one of them is [refused](command-line.md#an-input-that-names-nothing): the request was never raised, and the list looked like an answer to it.

A ruling is a row in the brief's `## Rulings` table. It **counts** when the commit that last changed the row is signed by a key the **base branch's** `.github/allowed_signers` lists. The file is `rulings.allowedSigners` in `.spec-harness.json`, `.github/allowed_signers` by default.

- An agent can write a row and compute any hash; it cannot produce the person's signature, and an edit to the row moves it to a commit that must be signed again ([ADR-0006](https://github.com/spec-family/spec-harness/blob/main/docs/adr/0006-a-ruling-is-a-signed-commit.md)).
- Use a FIDO2 key (`ssh-keygen -t ed25519-sk`) where the agent runs as you: its signature needs a touch no process can supply.
- Where git signs every commit with a key the allowed signers list (`commit.gpgsign` and an SSH `user.signingkey` that is no FIDO2 key), every commit an agent makes under your account is signed by a signer, and a ruling row it writes and commits counts: `doctor` notes it. Sign rulings with a FIDO2 key, or keep the key git signs every commit with out of the allowed signers.
- A row signed with a key no allowed signer is does not count, and says so: `commit 0123456789ab last changed its row, and it is signed with ED25519 key SHA256:..., which no allowed signer is`. git's own first line says the signature is good, which read as one that counts.

**What a ruling proves** is that the agent did not sign it: a key the base branch's allowed-signers file lists signed the row's commit, and a FIDO2 key needs a person's touch. It is not two-person review or separation of duties. Nothing checks that the signer is someone other than the brief's author or whoever committed the round's work, so one person can write the brief, run the round and sign the ruling. Where a second person must decide, that is the forge's review to require, as for any change ([ADR-0006](https://github.com/spec-family/spec-harness/blob/main/docs/adr/0006-a-ruling-is-a-signed-commit.md), amended 2026-11-08).

**What the check trusts.** The checkout's git configuration is not trusted to verify a ruling: an agent with a shell can write `.git/config`. The harness runs `git verify-commit` with `gpg.ssh.program`, `gpg.program` and `gpg.x509.program` set to `ssh-keygen`, `gpg` and `gpgsm`, the programs git runs where nothing is configured, and `git blame` with `--no-ignore-revs-file` and `--no-textconv`, so a program the checkout names, an ignore-revs file or a textconv filter cannot make an unsigned row count. It does trust the `ssh-keygen` on PATH and the host it runs on: where the agent can change either, as where it runs as you on your workstation, the check that holds is the one in CI, on a fresh checkout ([ADR-0006](https://github.com/spec-family/spec-harness/blob/main/docs/adr/0006-a-ruling-is-a-signed-commit.md), amended 2026-11-12). A `gpg.ssh.program` you set yourself, such as a path to Windows' OpenSSH, is not read for a ruling either: verifying needs `ssh-keygen` on PATH.

**The spec-brief plugin.** spec-brief's archive refuses a round that changed a protected file, and learns that a signed ruling allows it only from this package's spec-brief plugin: `init` adds `"plugins": ["@spec-family/spec-harness/spec-brief-plugin"]` to spec-brief's configuration.

- Without it, the archive refuses the file whatever was signed.
- spec-brief 0.15.0's `scope-changed`, a warning where the round dropped a pattern from its brief's `protectedFiles` or added one to its `affectedFiles`, is waived through it too: where a signed ruling names the pattern itself, or signed rulings allow every file the change let through. A change that let no file through yet, and an `affectedFiles` emptied (`**`), stay warnings: no ruling has spoken to them.
- `doctor` says whether spec-brief loads the spec-brief plugin, and `audit` names it as the reason for such a refusal.
- spec-brief loads a plugin by a path as well, one that starts with `.` or is absolute: a path to this package's spec-brief plugin file counts as loading it.

## A ruling bound to content

A signed `allow` allows its paths for the rest of the round, so the agent may change a file again after the person looked at it. `rule <id> --allow --bind` binds the ruling to the files as the work tree holds them when the person rules: it writes a fifth cell, `Content`, with one git object id for each path, in the order of `Paths`, and adds the column to a table that has none.

```markdown
| Ruling | Paths | Decision | Note | Content |
| --- | --- | --- | --- | --- |
| R-012-1 | `src/db/schema.ts` | allow | Add rotated_at only. | `9f2c1e...` |
```

- Each id is the blob git would store for the file, `git hash-object --path`: its attributes, a clean filter or `text eol=crlf` among them, are applied as `git add` applies them, so a CRLF checkout binds the id the commit of the file holds.
- The signature on the row's commit covers the cell, as it covers the rest of the row: an agent that rewrites it moves the row to a commit that must be signed again.
- `--bind` binds files alone: a pattern in the paths, a path the work tree holds no file at, and `--deny` are refused, exit 2, and nothing is written.
- The audit compares each id with the blob HEAD holds at the path, and reports one that differs, or a file HEAD holds no longer, as `ruling-content-changed`, a warning ([`audit`](audit.md#what-it-could-not-measure)). The guard and the archive still read the ruling.
- A Content cell that cannot be read is `ruling-unreadable`, and the row allows nothing: beside a pattern in `Paths`, with another count of ids than of paths, or with an id that is not 40 or 64 lower-case hex digits. An empty cell, and a table without the column, bind nothing, as before.
- `rulings` lists each id after the signer, `bound to 9f2c1e...`, and `--format json` has `content` on each row, `null` where it is bound to none ([ADR-0006](https://github.com/spec-family/spec-harness/blob/main/docs/adr/0006-a-ruling-is-a-signed-commit.md), amended 2026-12-06).

## Merge a round with a merge commit

A squash or a rebase writes new commits: the forge signs them with its own key or not at all, so on the base branch a ruling's row blames to a commit no allowed signer signed, and it no longer counts. Rulings are verified on the round's branch, before the merge; keep them verifiable after it:

- GitHub: allow merge commits for the repository, and turn off *Allow squash merging* and *Allow rebase merging* in its settings, or in the rules for the branch rounds merge into.
- GitLab: in *Settings > Merge requests*, set *Merge method* to *Merge commit* and *Squash commits when merging* to *Do not allow*. *Merge commit with semi-linear history* and *Fast-forward merge* need the branch rebased, which the *Rebase* button does on the server, writing new commits.
