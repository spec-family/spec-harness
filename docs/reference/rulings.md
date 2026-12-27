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

The message is part of the ruling: a line of it begins with `ruling <id>: allow` or `ruling <id>: deny`, and a signed commit without that line has no ruling count. `rule` prints the command with it.

git commits the brief whole, so that commit also signs every other row HEAD does not hold, any an agent wrote among them. `rule` names them after the command: `That commit signs every other row HEAD does not hold as well: R-012-2. Read them first, in git diff HEAD -- briefs/012_rotate-tokens.md`. It refuses nothing. One of them counts only where the message has its line too: to sign several rulings in one commit, add `-m "ruling <id>: allow"` for each.

A memo is what a person rules on, so none is written with a part that says nothing: a path, the reason, a recommendation or an option that is empty is [refused](command-line.md#an-input-that-names-nothing), by `escalate` and by the server's `request_escalation` alike. An option is `"<label>: <cost>"`: the label names the choice and may not be empty, and the cost may be left out, the memo then giving the choice alone.

Requests wait under git's directory, in `spec-harness/escalations` (ADR-0003). Where something that is no directory stands at either path, `escalate` and `rule` say which, exit 2, in a line: `.git/spec-harness is not a directory, where spec-harness keeps its state in one: move it away, and run the command again`.

`escalate --list` prints every request that waits, whichever round raised it, and `escalate --show <id>` one memo. Neither raises a request, so neither reads `--path`, `--reason`, `--option`, `--recommend` or `--brief`, and either beside one of them is [refused](command-line.md#an-input-that-names-nothing): the request was never raised, and the list looked like an answer to it.

A ruling is a row in the brief's `## Rulings` table. It **counts** when a commit signed by a key the **base branch's** `.github/allowed_signers` lists holds the row and names the ruling: a line of its message begins with `ruling <id>: allow`. Words may follow; a line that is indented or quoted names nothing. The file is `rulings.allowedSigners` in `.spec-harness.json`, `.github/allowed_signers` by default. The section is the one `rulings.section` names, `Rulings` by default. Both names are read from the configuration [the round is measured by](audit.md#what-the-round-is-measured-by): where the work tree's file names another section, `rulings` says `rulings are read from the section "Rulings", as origin/main has it, and not from "Examples", as the work tree's .spec-harness.json has it`. `rule` writes its row under the section that is read, and says the same first; where there is no base, both take the one the work tree's file names.

- An agent can write a row and compute any hash; it cannot produce the person's signature, and an edit of any part of the row, the note among them, needs a commit that is signed again and names the ruling ([ADR-0006](https://github.com/spec-family/spec-harness/blob/main/docs/adr/0006-a-ruling-is-a-signed-commit.md)).
- The row is compared with the one that was signed: the brief at the same path in that commit, read under the same section, has the row as it is written now, with the same id, paths, decision, note and content. A signed commit that only pads the table or changes its line endings needs no line in its message: the ruling still counts by the one before it.
- An id that two rows of the brief have counts for neither, now or in the commit that was signed: the message names an id, and not which row was read. A second row counts wherever it stands in the brief, in a comment or a code fence too, and another table that has the id as a whole cell is enough. A mention in prose, or in a longer cell such as `replaces R-012-1`, is no second row. `rulings` names both lines. Give each an id of its own; `rule` gives none that stands anywhere in the brief.
- The commit has to share a commit with the base, as every one made on a branch of the base does. One that a merge brought from another repository has no ruling count, whoever signed it there.
- An id of the form that `rule` gives, `R-<brief>-<number>`, counts only in the brief whose id is `<brief>`, as spec-brief reads it, and spelled as `rule` spells it: `R-002-1` counts for nothing in brief 001, and neither does `R-2-1` in brief 002 or `R-AUTH-1` in a brief whose id is not `auth`. Use the id that `rule` gives: a signature vouches for a row of a short id, such as `1`, in every brief that its commit changed. `rulings`, `audit` and the reason a write is held for say which id is of another brief, and give a free one of this brief. The `id` in the front matter of the brief is a part of such a ruling, as its paths are: where it was added or changed since the ruling was signed, the ruling counts for nothing. A row that decides `deny` is read whatever its id.
- An id is compared in capitals, from its first letter or digit to its last. One that has neither, or holds a `|`, counts for nothing.
- Use a FIDO2 key (`ssh-keygen -t ed25519-sk`) where the agent runs as you: its signature needs a touch no process can supply.
- Where git signs every commit with a key the allowed signers list (`commit.gpgsign` and an SSH `user.signingkey` that is no FIDO2 key), every commit an agent makes under your account is signed by a signer, and a ruling row it writes, commits and names in the message counts: `doctor` notes it. Sign rulings with a FIDO2 key, or keep the key git signs every commit with out of the allowed signers.
- A row signed with a key no allowed signer is does not count, and says so: `commit 0123456789ab last changed its row, and it is signed with ED25519 key SHA256:..., which no allowed signer is`, and then how to have it count. git's own first line says the signature is good, which read as one that counts.
- Only an SSH signature counts. A row whose commit is signed with OpenPGP or X.509 says `commit 0123456789ab last changed its row, and it is signed with OpenPGP or X.509, where only an SSH signature counts`, and then how to have it count: what git prints of those names the user id of the key, which its maker writes.

**To have a genuine ruling count again**, change a word of its note and commit the brief signed, with the line `ruling <id>: allow` in the message. `rulings` gives the reason and this mend for each ruling that does not count:

- its commit is not signed, or no line of its message names the ruling, as in the message that git writes for `git merge --squash`, where the line is indented;
- a later commit changed a part of the row and does not name it, or is not signed;
- the brief was renamed after it was signed, into an archive for one, or the header or the heading the row is read under says something else since. The audit of the branch that archived the brief still counts it, by the brief before the move;
- the `id` in the front matter of the brief was added or changed since, and the ruling's id is one of this brief all the same;
- its commit shares no commit with the base: it was signed in another repository, whose history was merged into this one;
- its id stands twice in the brief: give each row an id of its own first;
- its id names another brief, or the brief has another id since: give the row an id of this brief first, such as the one the reason names;
- the commit before a signed one, or the one that a signed one shares with the base, is not in this clone: fetch the whole history, with `git fetch --unshallow`, or `fetch-depth: 0` in CI;
- the brief is longer than 1,000,000 characters, and none of its rulings are looked for: shorten it, and sign again each ruling that was signed while it was longer.

**What a ruling proves** is that the agent did not sign it: a key the base branch's allowed-signers file lists signed the commit that holds and names it, and a FIDO2 key needs a person's touch. It is not two-person review or separation of duties. Nothing checks that the signer is someone other than the brief's author or whoever committed the round's work, so one person can write the brief, run the round and sign the ruling. Where a second person must decide, that is the forge's review to require, as for any change ([ADR-0006](https://github.com/spec-family/spec-harness/blob/main/docs/adr/0006-a-ruling-is-a-signed-commit.md), amended 2026-11-08).

**What the check trusts.** The checkout's git configuration is not trusted to verify a ruling: an agent with a shell can write `.git/config`. The harness runs `git verify-commit` with `gpg.ssh.program`, `gpg.program` and `gpg.x509.program` set to `ssh-keygen`, `gpg` and `gpgsm`, the programs git runs where nothing is configured, so a program the checkout names cannot make an unsigned row count. `git blame` only finds the commit to look at: what counts is read from the message and the brief that commit's signature covers. Whatever it asks git, git reads no replacement object (`git replace`) and no graft (`.git/info/grafts`), which could give a commit another brief, another parent or another list of signers than was committed. It does trust the `ssh-keygen` on PATH, variables such as `GIT_DIR`, the objects and the local branches of the checkout, and the host it runs on: where the agent can change any of them, as where it runs as you on your workstation, the check that holds is the one in CI, on a fresh checkout ([ADR-0006](https://github.com/spec-family/spec-harness/blob/main/docs/adr/0006-a-ruling-is-a-signed-commit.md), amended 2026-11-12). A `gpg.ssh.program` you set yourself, such as a path to Windows' OpenSSH, is not read for a ruling either: verifying needs `ssh-keygen` on PATH.

**What this does not prove** ([ADR-0006](https://github.com/spec-family/spec-harness/blob/main/docs/adr/0006-a-ruling-is-a-signed-commit.md), amended 2026-12-23):

- That the signer read the ruling. A signed commit vouches for every ruling it names that its brief holds, whoever wrote the message: an agent's commit that a person signs again by a rebase, a cherry-pick or an amendment keeps its own, and a merge of an annotated tag takes the tag's. Read `git show --text` of the commit once you have signed it, since a hook in the checkout can add to what you sign, and `rulings` after it: it lists what counts, with the paths.
- That a ruling was not taken back. A row that a signer removed or narrowed counts again after an unsigned merge of an older commit, where the branch is set back to before the change, and after any unsigned commit that undoes the change where the row's line was left in the brief, under another heading or in a comment for example. To take a ruling back, delete its row. Before you accept a round in which one was taken back, run `spec-harness rulings` on its final commit, and check that it lists no ruling that was withdrawn.
- What the rest of the brief says, which an unsigned commit can change.
- Which of two repositories was meant, where one was made from the other. They have commits in common, so a commit signed in one counts in the other once it is merged there.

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
- The signature on the row's commit covers the cell, as it covers the rest of the row: where an agent rewrites it, the ruling has to be signed again.
- `--bind` binds files alone: a pattern in the paths, a path the work tree holds no file at, and `--deny` are refused, exit 2, and nothing is written. So is a brief whose last table under the heading would not hold the row as it was ruled, with the reason.
- The audit compares each id with the blob HEAD holds at the path, and reports one that differs, or a file HEAD holds no longer, as `ruling-content-changed`, a warning ([`audit`](audit.md#what-it-could-not-measure)). The guard and the archive still read the ruling.
- A Content cell that cannot be read is `ruling-unreadable`, and the row allows nothing: beside a pattern in `Paths`, with another count of ids than of paths, or with an id that is not 40 or 64 lower-case hex digits. An empty cell, and a table without the column, bind nothing, as before.
- `rulings` lists each id after the signer, `bound to 9f2c1e...`, and `--format json` has `content` on each row, `null` where it is bound to none ([ADR-0006](https://github.com/spec-family/spec-harness/blob/main/docs/adr/0006-a-ruling-is-a-signed-commit.md), amended 2026-12-06).

## Merge a round with a merge commit

A squash or a rebase writes new commits: the forge signs them with its own key or not at all, so on the base branch no commit that an allowed signer signed holds the ruling, and it no longer counts. Rulings are verified on the round's branch, before the merge; keep them verifiable after it:

- GitHub: allow merge commits for the repository, and turn off *Allow squash merging* and *Allow rebase merging* in its settings, or in the rules for the branch rounds merge into.
- GitLab: in *Settings > Merge requests*, set *Merge method* to *Merge commit* and *Squash commits when merging* to *Do not allow*. *Merge commit with semi-linear history* and *Fast-forward merge* need the branch rebased, which the *Rebase* button does on the server, writing new commits.
