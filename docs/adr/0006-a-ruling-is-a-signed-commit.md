---
status: accepted
date: 2026-09-26
---

# ADR-0006: A ruling is a row whose commit a person signed

## Context

When a round cannot finish without touching what its brief protects, a person
must decide. The plan recorded the decision with a SHA-256 of token, option,
time and actor. The agent can compute that hash as well as anyone, so it
proves nothing about who decided.

## Decision

- An agent **escalates**: `spec-harness escalate --path … --reason …`, or the
  `request_escalation` MCP tool, records the request under
  `<git-common-dir>/spec-harness/escalations/` and prints a memo: what, why,
  the options and what each costs, and the agent's recommendation.
- A person **rules**: `spec-harness rule <id> --allow|--deny --note …` writes
  one row into the brief's `## Rulings` table
  (`| Ruling | Paths | Decision | Note |`), and the person commits it
  **signed**.
- A row **counts** when the commit that last changed it - `git blame` of that
  line as the file on disk has it, so an uncommitted row has no commit and
  cannot borrow a signed line's - carries a good SSH signature by a principal
  in the allowed signers file **as the base branch has it**
  (`.github/allowed_signers` by default). The round's own tree cannot add a signer, and an edit to the row
  by anyone moves the blame to a commit that must be signed again.
- Verified `allow` rulings let the guard pass the paths they name, and let
  spec-brief's archive accept a protected file they cover, through the
  spec-brief plugin this package ships.

**A signature is only as strong as the key's isolation.** An agent running as
the person, with the key loaded where it can reach it, can sign. The
recommendation is a FIDO2 key (`sk-ssh-ed25519@openssh.com`), whose
signature needs a touch no process can supply, or a signing key the agent's
account cannot read.

*Amended 2026-09-30.* doctor notes each signer in the allowed-signers file on
the base whose key is not a FIDO2 key, `sk-ssh-ed25519@openssh.com` or
`sk-ecdsa-sha2-nistp256@openssh.com`, reading the file as OpenSSH does:
principals, any options, the key type and the key. It is a note, never a
failure. This decision accepts a key the agent's account cannot read as well
as a FIDO2 key, and a hardware key reached through PIV or PKCS#11 is written
as a plain `ssh-rsa` or `ecdsa` line, so a failure on the key type would
refuse keys this decision accepts. A `cert-authority` line holds a
certificate authority's key; the keys it certifies are not in the file, so
it is left out. init's advice names the file `rulings.allowedSigners`
names, where it named `.github/allowed_signers` whatever the configuration
said, and a FIDO2 key made with `ssh-keygen -t ed25519-sk`.

*Amended 2026-09-30.* The reader followed OpenSSH's fields but not its
quotes: it unquoted a field only when quoted whole, and read an option's
value quoted or not. OpenSSH's `strdelim` takes the first double quote of
the principals out with the next, wherever it opens, and the field ends at
that one, so `a@example.com,"b@example.com"` names both people and
`"a@example.com"b` ends at `a@example.com`; its `sshsigopt_parse` reads
only `cert-authority`, `namespaces`, `valid-after` and `valid-before`,
each value in double quotes with `\"` a quote inside, once each,
separated by commas, and refuses the line otherwise. The reader now does
the same, following those functions, and names a line OpenSSH refuses as
no signer with the reason, still as a note. It reads the times as
written, where OpenSSH also refuses one it cannot parse.

*Amended 2026-09-30.* A squash or a rebase writes new commits, on GitLab as
on GitHub: a squash, a fast-forward or semi-linear merge, and the *Rebase*
button, which rebases on the server. On the base branch a ruling's row then
blames to a commit no allowed signer signed, and the ruling no longer counts
there. Rulings are verified on the round's branch, before the merge, and a
merge commit keeps them verifiable after it: the README says how to set
that, on GitLab the merge method *Merge commit* with *Squash commits when
merging* set to *Do not allow*.

*Amended 2026-10-09.* A memo is never written with a part that says
nothing. A person rules on the memo, and cannot rule on a hole in it.
Measured on 0.11.1: `escalate --path "" --reason why` recorded a request
for a file named with two backticks and nothing between them;
`--reason ""` or `" "` one with an empty *Why*; `--option ""` wrote
`1. **** - `, a choice numbered and not named; `--recommend ""` a
recommendation of nothing. `request_escalation` refused an empty reason and
wrote the rest, and a test held an option with no label to be recorded
"rather than refuse to ask".

That is reversed. A request that is refused costs the agent one more call,
in the same turn, with the part filled in; a memo with a hole costs the
person a trip back to the agent to learn what was meant, and a ruling made
without it rules on something else.

- `escalate` refuses an empty `--path`, `--reason`, `--option` or
  `--recommend` by the option's name, and an option with a cost and no
  label, `--option ": a cost"`, the same way: exit 2, nothing recorded.
- `request_escalation` refuses an empty place in `paths`, an empty
  `recommendation` and an option whose `label` is empty or is not a
  string, with a tool error that names the argument, `"options[1].label"`.
- An option's cost may be left out, on the command line and in a tool call
  alike: a choice with a name is a choice. The memo then gives the choice
  alone, where it wrote the name and a dash that led nowhere.

*Amended 2026-10-11.* `escalate --list` and `--show` read nothing of a
request, and refuse what they do not read. `escalate` is three commands
under one name: it raises a request, lists what waits, or prints one memo.
The command line gave all three one set of options, so the parts of a
request were taken beside `--list` and `--show` and did nothing. Measured
on 0.12.0 through the launcher: `escalate --list` beside `--path`,
`--reason`, `--option`, `--recommend`, `--brief` or `--show`, and
`escalate --show <id>` beside the first five, each printed the list or the
memo, exit 0. `escalate --path src/x.ts --reason why --list` printed the
list, and the request it spells out was never raised: an agent that reads a
list and exit 0 has every reason to believe it asked.

Each is now exit 2 and one line, nothing printed: `escalate --list does not
take --path; beside --list its options are --root and --format`. `--brief`
is refused with the rest. What waits is kept for the repository, under the
git common directory, whichever round raised it, and neither option reads a
brief; a list that took `--brief 012` would pass for the list of brief 012.
`--list` decides over `--show`, as the command does. A request reads every
option but those two, as before, and `SPEC_BRIEF` set beside `--list` is
not a thing on the line: it is passed over. The server has no tool that
lists, so nothing changes there. Input refused that was accepted is a minor
release (spec-core's ADR-0009).

*Amended 2026-11-08.* **What a ruling proves, said where rulings are
described.** A ruling that counts proves that the agent did not sign it: a
key the base branch's allowed-signers file lists signed the commit that
last changed its row, and a FIDO2 key needs a person's touch. It does not
prove that a second person decided. Nothing reads who wrote the brief or
committed the round's work, so one person can write the brief, run the
round and sign its rulings, and a ruling is not two-person review or
separation of duties.

A check that the signer differs from the brief's author, or from the
author of the round's commits, was put to the maintainer in round 27, who
decided to say what a ruling proves and add no check for now. What such a
check would have to settle is left with that decision: git records an
author that the round's own commits can set to any name, so whose name
counts would need a rule of its own. The README's section on rulings says
what a ruling proves, and that a second person deciding is the forge's
review to require, as for any change.

*Amended 2026-11-12.* **Git's configuration in the checkout cannot vouch
for a ruling.** An agent with a shell in the checkout can write its
`.git/config`, and git believes what that configuration has it run. Three
settings each made an unsigned ruling count, measured with Git for Windows
2.56.0 in round 29:

- `gpg.ssh.program`, or `gpg.program` for a commit carrying an OpenPGP
  block, or `gpg.x509.program` for an X.509 one, set to a script that
  prints a good signature by any principal and exits 0. git runs the
  program the signature's own kind names, whatever `gpg.format` says.
- `blame.ignoreRevsFile` listing the unsigned commit that widened a signed
  row: blame passed the row to the signed commit before it.
- A textconv filter named for the brief in `.git/info/attributes` that
  reads the widened row as the row the person signed: blame followed it.

`verifyCommit` sets the three programs on the command line to the names git
uses where nothing is configured, `ssh-keygen`, `gpg` and `gpgsm`, which git
reads after every configuration file; `blameLine` passes
`--no-ignore-revs-file` and `--no-textconv`. `-c blame.ignoreRevsFile=`
does not empty the list as git-config(1) has an empty name do, because git
keeps the configured names sorted and reads the empty one first.

What this leaves trusted is said where rulings are described: the program
on PATH, which git finds by its name, and the host the check runs on. A
check in a fresh checkout in CI, where the agent had no shell, trusts no
configuration the round wrote.

*Amended 2026-11-12.* **The round does not choose its base or its signers.**
The decision says the round's tree cannot add a signer, and it could: the
base, and the name of the allowed-signers file, were read from the work
tree's `.spec-harness.json`, which the round edits. A round that set
`"base"` to a branch of the agent's own, listing the agent's key, had its
rulings count, and one that set it to its own branch had its audit pass
with two warnings, nothing measured (round 29's evaluation).

Both are now read from the configuration on a ref the round cannot move
from its branch: the commit `--base` names; else the remote's default
branch, where git records one, whose `.spec-harness.json` names the base,
or is the base where it names none; else the merge base of HEAD with the
base the work tree names, read again there. The last is weaker: a round
that begins the branch it names has its own commit as that merge base. A
fresh CI checkout records no default branch, so the README's CI job passes
`--base` from the forge's own variables.

- A signer counts where the file lists it both on the base and at the merge
  base of HEAD with it: added on the base while the round ran, it counts
  once the round begins after it.
- Where the work tree names another base, one that names another commit,
  or another file, `audit` reports `harness-config-changed`, a warning
  under the D4 freeze (round 29's D1); the round is measured by the
  anchored configuration whatever the finding's severity.
- `audit --require-measured` fails a run whose base was read at the merge
  base (`harness-config-unanchored`), and makes `unmeasured` and
  `archive/scope-unmeasured` errors. Opt-in now; the default after the
  freeze, announced a minor ahead.

*Amended 2026-12-05.* **The audit requires a measured round by default.**
After the D4 freeze, `unmeasured`, `archive/scope-unmeasured` and
`harness-config-changed` are errors, and `harness-config-unanchored` is
reported, without a flag. `--allow-unmeasured` makes the first three
warnings and leaves the fourth out, as `audit` was before; it is for a
CI job that cannot fetch the base first, and a person passes it, not the
round. `--require-measured`, the default now, is still taken and does
nothing, so a CI job that passes it keeps working; given beside
`--allow-unmeasured` it is refused, exit 2, since one of the two would go
unread.

- A round that has to change `.spec-harness.json` has a way through: a
  ruling a person signed that allows `.spec-harness.json`, as a ruling on
  a protected path or a widened scope does. Where one verifies, each
  `harness-config-changed` is a note that names the ruling and its
  signer, and fails nothing; the round is still measured by the anchored
  configuration, and the change counts once it is on the base. A row no
  one signed, or one signed by a key the base's allowed signers do not
  list, verifies as nothing, and the error stands.

*Amended 2026-12-06.* **A ruling can be bound to the content the person
approved.** A signed `allow` allowed its paths for the rest of the round,
so the agent could change a file again after the person looked at it, and
the ruling still counted. An optional fifth column, `Content`, holds one
git object id for each path, in the order of `Paths`: the blob of the file
as the person ruled on it. `rule <id> --allow --bind` fills it from the
work tree, and adds the column where a table has none.

- The id is the one git would store, `git hash-object --path`, so that a
  file's attributes, a clean filter or `text eol=crlf`, are applied as
  `git add` applies them: the bytes of a CRLF checkout would bind an id no
  commit holds. A git object id, not a digest of our own: no hashing code
  here, and the repository's object format, SHA-1 or SHA-256, chooses it.
- The signature on the row's commit covers the cell: an agent that rewrites
  it needs a new signature, as for any part of the row.
- Files alone: a ruling whose paths hold a pattern, or whose Content holds
  another count of ids than of paths, or an id that is not 40 or 64
  lower-case hex digits, is unreadable, and allows nothing. An empty cell,
  or no column, binds nothing.
- The audit reports a file a verified, bound ruling names that HEAD holds
  otherwise, or no longer, as `ruling-content-changed`, a **warning**, as a
  new rule starts. The guard keeps allowing the path, since a hook cannot
  know a write's content before the write; spec-brief's archive, through
  the plugin, waives the path as before. Having the waiver hold only for a
  matching blob is a later change of what fails a run.
- `measured.rulings` gains `bound` and `changed`; `rulings` lists the ids.
  A new table `rule` writes without `--bind` keeps four columns.

*Amended 2026-12-23.* **A ruling counts by the signed commit that holds it
and names it, not by the commit git names for its line.** This replaces the
third point of the decision. It credited a row to the commit `git blame`
names for its line in the file on disk. That joins a line number, counted by
the harness, to a commit, and nothing compared the ruling with what was
signed. Measured on 0.30.0, a ruling that no signer wrote could count, since
blame and a signature vouch for none of these:

- that the line git answers for is the row the harness reads: the two do not
  count lines alike;
- what a row means: that is read from the text around it and from the
  brief's name as well, and the row's own bytes stay as they were signed
  where those change;
- who wrote the words of a row: a signed commit that changed no more than
  their form is the last to have changed the line;
- that git answers from the history alone: an agent with a shell in the
  checkout can write what git reads beside it, and whoever makes a key
  writes the name that is printed for it.

A ruling now counts where a commit carries a good SSH signature by an allowed
signer, and the text that is signed says two things:

- **Its tree holds the ruling.** The brief at the same path, read by the same
  reader under the same section, has the row as it is written now, and all
  that is read from it is the same: its id, paths, decision, note and
  content.
- **Its message names the ruling.** A line of it begins with
  `ruling <id>: <decision>`, as the command that `rule` prints has it. Words
  may follow the decision. A line that is indented or quoted names nothing:
  `git merge --squash`, and a merge that lists what it brings, write the
  lines of other commits so. git can also write another's words at the start
  of a line: the message of an annotated tag that is merged, and those of the
  commits that a rebase squashes. The signer has them in the editor, and
  names what stays there.

So a signature under `ruling <id>: <decision>` vouches for the row as that
commit has it, whatever changed its letters: the signer, a formatter, a
filter of git's, or an agent whose row the commit took in. No comparison of
the row with the text before it is made, since none tells a person's words
from an agent's. A signature made for another reason names no ruling, and
vouches for none.

Blame, asked at the commit at HEAD, only says which commit to look at first,
and nothing counts by its answer. From there:

- A signed commit that does not name the ruling is passed over for those of
  its parents whose brief says the same in every part, the note included.
  One that pads the table or changes its line endings so leads back to the
  commit that named the ruling. The parents are the ones the signed text
  has.
- A commit that is not signed ends the search, and so does a signed one that
  changed any part and does not name the ruling. **Any unsigned edit of a
  row needs a new signature**, as before, one of the note alone among them,
  and also where a signed merge took that edit over.
- **An id that two rows have counts for neither**, at HEAD, in the work tree
  and in the commit that was signed: the message names an id, and says of
  neither row that it is the one that was read. A second row counts wherever
  it stands in the brief, in a comment, in a code fence and under another
  heading too: the reader has the tables of one section, and the person who
  signs sees the whole text. So the id is counted over the text, before the
  text is read as Markdown: a line stands for it that holds a `|` and has it
  as the whole of a cell, and another table with such a cell is enough. A
  cell ends at a `|` and at whatever ends a line for git, for the reader or
  for an editor. Ids are compared as they are read, in capitals, from the
  first letter or digit to the last, and one that has neither, or holds a
  `|`, counts for nothing. A mention in a longer cell or in prose is no
  second row. `rule` gives no id that stands so already.
- **An id that names a brief counts in that brief alone.** The message says
  an id and no brief, and a commit can hold two briefs. An id of the form
  that `rule` gives, `R-<brief>-<number>`, so counts only where `<brief>` is
  the id of the brief the row stands in, spelled as `rule` spells it:
  `R-2-1` is no ruling of brief 002. That is asked of the brief on disk and
  of no other version, since every version that is looked at must hold the
  row with the id it has there. A brief whose own id cannot be read has no
  ruling under such an id. A row that decides `deny` is read whatever its id:
  it allows nothing.
- **The `id` in the brief's front matter is a part of such a ruling**, as its
  paths are, since it can say which brief the row stands in. It is compared
  then with now, at HEAD, in the signed tree and in each parent, and not with
  the brief's id: a repository whose briefs take theirs from the file name
  may have an `id` line for another use, and loses nothing while that line
  stays.
- **A commit of another history counts for nothing.** One person signs for
  several repositories with one key, and the paths and the ids of briefs are
  alike in all of them, so a merge of another one's history brought rulings
  that were signed there. A signed commit that names the ruling has to share
  a commit with the base, which every one made on a branch of the base does.
  `git merge-base` is asked once for each such commit. Where the clone is cut
  short the reason says so, and where git cannot tell, it is in git's words.
- Whatever git does not answer, a parent a shallow clone leaves out among
  it, leaves the ruling unverified, with the reason. Each reason says how a
  person has a genuine ruling count again.
- The work tree is read for the rows and never given to git, so a row that
  is not committed still has no commit. git runs with replacement objects
  off and no graft file.

**A hook that takes too long does not hold a write.** Claude Code cancels one
after a minute and lets the write go ahead, and the limit on git's time does
not stop the harness's own reading, which a brief could make last longer than
that. A run of an agent's hook now ends by a limit that nothing it reads can
delay, and holds the write there
([ADR-0002](0002-siblings-through-their-command-lines.md), amended
2026-12-24). A brief longer than 1,000,000 characters has none of its rulings
looked for, and the time left is asked before each version is read, so that a
run which is short of it says what was not read.

**`rulings.section` is read from the configuration the round is measured
by**, as the base and the allowed-signers file are, and a work tree that
names another is `harness-config-changed`. A row signed under another
heading was signed as an example, or as a ruling taken back. `rule` writes
its row under the section that is read, and says so where the work tree names
another: under the round's own heading a ruling would count for nothing,
however it is signed. Whatever it has to ask git it asks before the row is
written, so that a failure leaves the brief and the request as they were.

**`rule --bind` widens the header the reader finds**, where it took the
topmost of the lines with a pipe that led to the rows, and it reads the row
back before it writes it: one that would not hold its binding is refused, and
nothing is written.

What this costs a genuine ruling is that a person signs it again, by a
changed word of the note and the line in the message: where the message of
its commit does not name it, where the brief was renamed since, where the
header or the section it is read under says something else than when it was
signed, where the `id` in the brief's front matter was added or changed
since, where it was signed in a history that was merged in from elsewhere,
and where a signed commit changed any part of it without naming it.
Two rows of one id each need an id of their own, and so does a ruling whose
id is a cell of another table, as a short one such as `1` soon is. One that a
person wrote by hand as `R-AUTH-1`, in a brief whose id is not `AUTH`, needs
an id of its brief, and so does every ruling of a brief that has another id
since.

What this does not prove:

- **That the signer read the ruling.** A signed commit vouches for every
  ruling it names that its brief holds, whoever wrote the message. A commit
  or a tag of an agent's brings its own: a person who signs the commit again,
  by a rebase, a cherry-pick or an amendment, or merges the tag, signs that
  message unless they change it. `git show --text` says what a commit
  changes, and `spec-harness rulings` after it says what counts.
- **That nothing else in the brief speaks of the ruling.** A second text
  about it that is no table row, or whose id is spelled with other
  characters, is not seen: the person who signs reads the diff.
- **That a ruling was not taken back.** A row that a signer removed or
  narrowed counts again after an unsigned merge of an older commit, where the
  branch is set back, and after any unsigned commit that undoes the change
  where the row's line was left in the brief, under another heading or in a
  comment for example. A signer takes a ruling back by deleting its row, and
  `spec-harness rulings` on the round's final commit says whether it stayed
  away. A search for the removal in the history since the signing was
  designed and is not part of this: it did not hold in every history it was
  tried on.
- **What the rest of the brief says.** Of the text around the row, the
  heading, the table's header, a second row of its id and the `id` in the
  front matter are read: an unsigned commit can change every other line of a
  brief that keeps its name.
- **Which brief was meant, where the id names none.** A signature vouches
  for a row of a short id, such as `1`, in every brief that its commit
  changed, so the id that `rule` gives is the one to use. Counting an id
  over all briefs would refuse two genuine rulings `1` of two briefs. Ids are
  compared without marks and capitals, so two briefs whose ids differ only
  so are one here.
- **Which of two repositories was meant, where one was made from the
  other.** They have commits in common, so a commit signed in one counts in
  the other once it is merged there.
- **Anything against an agent that owns the checkout or the environment**:
  its object store, its local refs, the hooks git runs as a person commits,
  the programs on PATH, or variables such as `GIT_DIR` and
  `GIT_OBJECT_DIRECTORY`. A fresh checkout in CI holds against the first two,
  and against the last two on a host where the agent has no shell. Against
  the hooks, look at the commit after signing it.

*Amended 2026-12-24.* **What chooses the measure is the base's.** The
amendment of 2026-11-12 took the base, the allowed signers and the rulings'
section from the anchored commit, the tip of the base where one is named and
the merge base where none is. The round's own copy still chose the rest: a
round that wrote another `branches` was no round to audit, one that named a
program under `tools` had its own answer read as spec-brief's, and one that
emptied `dependencies.manifests` or named another section for its premises
was measured by less. spec-brief's own configuration was the round's too,
and it says which files are briefs, what their ids are and what the archive
refuses. A list of the keys to protect has to be extended by whoever adds
one, so it is turned round:

- Every key of `.spec-harness.json` is the anchored configuration's, and
  `harness-config-changed` where the work tree says otherwise, but those that
  the audit reads nothing of: `outOfScope`, `context`, `probes`,
  `turnReport`, `protectHarness` and `writingTools`. A key added later is
  the base's until it is named here.
- The round's own `branches` are read where the base's read no brief in the
  branch's name and the round's do: a round that adds the template its branch
  needs is told so, and does not pass as no round.
- `audit_round` opens a round by the same function as `audit`.
- The whole of spec-brief's configuration is compared with the one at the
  anchored commit, by what the JSON says, and a difference is
  `brief-config-changed`, which also says which side changed. No key of it is
  named, since a list would be wrong with spec-brief's next release. A
  symbolic link is compared as what it leads to in the commit, and one that
  leads to nothing there is the finding too. The round is still read by its
  own copy, so a ruling on the file counts only where it is bound to what the
  file holds: a ruling on the name alone would allow any configuration.
- spec-brief is given `--no-config` where the top of the work tree has no
  configuration of its. Without it, spec-brief reads the nearest one above,
  which no commit of the repository holds and no comparison can see.
- What git is asked of a round's changes names `--ignore-submodules=none`.
  `.gitmodules` is the round's to edit too, and `ignore = all` there has git
  leave a submodule's pointer that moved out of a diff.

**Which brief measures the round is asked of the base.** The audit found the
brief in the round's own list and read the base's copy of that file, and both
the file's name and its id are the round's to write. A round that renamed its
brief, gave it another number, added one its branch names instead or moved it
to the archive by hand was measured by what it had written. The question is
now put twice in the same words, to the round's list of briefs and to the
list at the anchored commit, and nothing the round wrote is in the words: the
argument, `--brief` or `SPEC_BRIEF` where one is given, else the branch's
name, read by the base's `branches`.

| The list at the anchored commit | The run |
| --- | --- |
| has this brief, the same id in the same file, or in a round that archived it the same id and file name | goes on; the base's copy decides |
| names none | goes on, with the note `brief-not-on-base`; the round's own copy decides, since a round may bring its brief |
| names another, or this one as archived while the round works under it | `brief-replaced`, an error; the base's copy decides |
| names more than one, or one by a later template alone | exit 2, as where the round's own list does |
| cannot be read | `brief-replaced`, an error; the round's own copy decides |

- **The brief that decides does so for every file** changed between the merge
  base and HEAD, both names of a renamed one, with the rulings that count, for
  a live round and for one that archived its brief. A protected file that no
  ruling allows is `archive/protected-file`, which `--allow-unmeasured`
  does not lower, and one outside the scope is `archive/out-of-scope`. What
  spec-brief's archive says already, by the round's copy, is not said twice.
- **Two kinds of path are left out**: a file that spec-brief lists as a brief
  in the round, and the two ends of the brief's own move to the archive. A
  brief that the round deleted is in no list of the round's, and is decided as
  any file is. So is a link in a protected file that `spec-brief archive`
  rewrote: the file changed.
- **The base's list is asked every time**, whether or not the brief's text
  changed, since a second brief leaves the first as it was. spec-brief lists
  it in a temporary worktree that holds the commit's directories of briefs and
  its configuration, less its `plugins` and `rules`, which a list runs
  nothing of ([ADR-0003](0003-state-outside-the-work-tree.md), amended
  2026-12-24).
- **Only the harness's rulings allow a file here.** One that a plugin of the
  project's own waives in spec-brief's archive needs a signed ruling.
- **The rulings of a round that archived its brief** count where they counted
  in the live file before the commit that moved it, and the archived file
  holds their rows with the same paths, decision and content. One that was
  taken back before the move stays so.
- A brief that names no affected and no protected file holds the round to
  nothing, and the note `brief-names-no-file` says it.
- **A base's name that is the name of two commits is refused**, exit 2, with
  `--allow-unmeasured` too: where a tag and a branch, or a branch here and
  the remote's, are called so and lead to different commits, and where git
  reads a ref whose name differs in case. So is the name of a ref that leads
  to no commit, as a tag of a file's content does: a branch of that name is
  not read past it, and it is no base that was not fetched. git reads a tag
  first, and anyone who may push can push one. After that the run asks by the
  commit and never by the name again. A local branch that a configuration
  names may be behind the remote's, as before.

What this does not prove:

- **What a round brings itself.** Where the tip of the base names no brief,
  the round's own decides, by its own words. That is so too where the merge
  base still holds a brief that the base has deleted or given another number
  since: the tip decides. The note says it, and a person reads the brief as a
  part of the round.
- **Which round a branch is.** Its name says so
  ([ADR-0004](0004-the-active-brief-is-named-not-guessed.md)). A name that
  names another brief is measured by that one, a new one is the point above,
  and one that names none is no round under `--if-round`.
- **A base that could not be read**: a `base` of the round's own, whatever it
  names, where no `--base` is given and git records no default branch of the
  remote; or a branch that CI did not fetch. The run is `unmeasured` or
  `harness-config-unanchored`, an error, as long as the branch names a
  brief, and the round's own `branches` say whether it does. The job names
  `--base`, and fetches it.
- **What the base's configuration runs**: the text of a plugin or a script it
  names is the round's to change. Put such files under the brief's protected
  files.
- **What CI runs**: the workflow, `package.json` and the lock file, and with
  them `--brief`, `--base` and `SPEC_BRIEF`.
- **A brief that another brief protects.** The audit does not refuse a change
  of it, and warns of it at most. A later round is measured by what the base
  holds, so a person reads each change of a brief in the diff.
- **The open tasks and the assertions** of a round that archived its brief by
  hand.
- **Directories of briefs spelled in another case than git holds them.** On a
  file system that ignores case the base's list is then empty, and the round
  is measured by the brief it brings, with the note.

## Consequences

No new format, service or network: git, OpenSSH 8.1 or later (2019), and an
allowed-signers file the forge's branch protection already guards. A forge
that squash-merges re-signs with its own key, so rulings are verified on the
branch, before the merge.
