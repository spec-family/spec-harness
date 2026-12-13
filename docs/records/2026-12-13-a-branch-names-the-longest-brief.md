# A branch names the longest brief

**Decided:** 2026-12-13 by Norman Hsu, in his answer to the seven questions of the round-31 design for slug-named records

## Context

spec-harness reads the brief a round works on from the branch's name,
through templates such as `brief/{id}` and `*/brief-{id}` (ADR-0004). Up to
0.27.0 it read one id there: the letters and digits after the template's
prefix, up to the first separator. A numbered brief's branch,
`brief/012-rotate-tokens`, named 012, and the topic after the hyphen was the
branch's own.

spec-brief 0.17.0 names a brief by a slug where a repository asks it to,
`rotate-tokens`, as dev-method 1.10.0 names its records. A slug holds
hyphens, and a branch joins its topic to the id with one, so the old reading
cut a slug at its first word:

- **D10.** `brief/rotate-tokens` named `rotate`. With no brief `rotate`,
  every write of the round was held for a brief spec-brief does not know.
  With one, the round worked under the contract of a brief it was not on,
  and nothing said so.

The id cannot be told from the name's shape. `brief/rotate-tokens-fix` is
the brief `rotate-tokens` and its topic, or the brief `rotate-tokens-fix`,
and `brief/012-rotate` is the brief 012 or the brief `012-rotate`. Only
spec-brief's list says which briefs there are.

spec-core 0.2.0 reads a record's name once for the family, in its `records`
module, and its conformance vector lists, for a branch, the ids each
reading takes
([spec-core's record](https://github.com/spec-family/spec-core/blob/main/docs/records/2026-12-13-one-grammar-for-record-names.md)).

## Options

- **The longest run of letters, digits and hyphens.** `brief/rotate-tokens`
  is `rotate-tokens`, and `brief/012-rotate-tokens` is `012-rotate-tokens`,
  so every numbered branch with a topic loses its brief.
- **A slug where the name reads as one, a number where it does not.**
  `brief/rotate-tokens-fix` reads as the slug `rotate-tokens-fix`, which
  names no brief: the topic is spelled as the id is, so a grammar cannot
  find where the id ends.
- **Candidates, and spec-brief's list chooses.** The branch gives every id
  it can carry, each cut before a hyphen or at the run's end; the brief is
  the longest of them spec-brief lists; two listed are refused. A numbered
  branch reads as before, since its longer ids name no brief.

Where a template's `*` can end at more than one place, as `*-{id}` can in
`fix-012-rotate-tokens`, the design left two readings open: the ids of the
first place that gives any, or of every place.

- **The first place.** `fix-012-rotate-tokens` gives 012, `012-rotate` and
  `012-rotate-tokens`, and a brief `rotate-tokens` beside 012 is never
  considered: the reading chooses between two briefs the name could mean,
  and says nothing.
- **Every place.** It gives `rotate`, `rotate-tokens` and `tokens` as well,
  and with briefs 012 and `rotate-tokens` both listed the branch is
  refused. It fails closed.

Where a run ends at a character that is no separator, as in
`brief/001-rotate-tokens+fix`, the design said nothing either.

- **Its hyphen cuts alone**, as 0.27.0 read its one id up to the first
  separator. With briefs 001 and `001-rotate-tokens` both listed, the round
  runs as 001, and nothing says so: D10 again, behind a `+`.
- **Its whole as well, where it holds a hyphen.** That branch is refused,
  and a run of one word reads as 0.27.0 read it: `brief/001+fix` names no
  brief, and every write goes ahead unchecked, and under `*-{id}`,
  `fix-001+x-rotate-tokens` gives no id at its first place, so
  `rotate-tokens` is taken alone where 001 is listed beside it.
- **Its whole as well, always**, as `_` ends it. That branch is refused,
  `brief/001+fix` is 001, and `fix-001+x-rotate-tokens` carries 001 and is
  refused; `brief/012+x` is 012, where 0.27.0 read no id. It only adds
  candidates.

## Decision

Norman accepted the design's answers with 「全部照建議 (Recommended)」, "all
as recommended". By them, spec-harness reads a branch by candidates:

- **The ids a branch carries.** Where a template's prefix ends, the run of
  letters, digits and hyphens that opens with a letter or a digit gives an
  id before each of its hyphens, and its whole. `idFromBranch` returns them
  shortest first, `brief/012-rotate-tokens` as 012, `012-rotate` and
  `012-rotate-tokens`, and `briefIdFromBranch` the ids of the first
  template that gives any.
- **The brief is the longest id that spec-brief lists.** Where one id names
  a brief, that brief. Where two name briefs, `findActive` answers
  `{ kind: 'ambiguous', ids, source }`, each id as the branch spells it,
  and every command that acts on a brief refuses it: the hook holds every
  write, `doctor` says it on its `brief` line and exits 1, and the MCP
  server's tools refuse with it, `check_path` holding a path inside as the
  hook holds a write. Where none does, the branch names the shortest,
  `unknown`, in the words it was refused with before.
- **Rulings are unchanged.** They are counted within a brief, and a slug
  brief's are written as the brief spells its id, `R-rotate-tokens-1`: in
  capitals the id would read as a serial number to dev-method's
  no-serial-ids check.

The design left four questions open, so Norman's answer did not settle
them. They are the choices of this change's author, which the round's
Manager reviewed and accepted, but for (b), which the Manager decided:

- **(a) Every place a star ends counts.** The ids of each place are joined,
  each once, in the order of the places, so the first a place gives is
  the one id 0.27.0 read there, where it read one. The design left this
  open (its todo 10); every place is taken because it fails closed: two
  briefs the name could mean are refused, rather than the first place's
  taken without a word.
- **(b) A run is whole whatever follows it.** Any character that is
  neither a letter, a digit nor a hyphen ends the run as `_` does, whether
  the run is one word or several: `brief/001-rotate-tokens+fix` carries
  `001-rotate-tokens` beside 001, and with both listed it is refused, as
  `brief/001-rotate-tokens-fix` is; `brief/001+fix` is 001. The author
  first read the whole only where `_`, `/`, `.` or the end followed it,
  as 0.27.0 read its one id, and the review found the round running as
  001 there. The author's second answer read it whole where it held a
  hyphen, which left the two gaps the Options name. The Manager decided
  the rule here: it only adds candidates, so under one template it turns
  no brief into one, and one into a refusal, but never one brief into
  another.
- **(c) One number is one brief.** Ids that are one number written with
  more or fewer zeros, 012 and 12, which `*{id}` reads from `brief012`,
  name one brief and are not refused as two.
- **(d) The id a brief is said by.** `doctor` says a brief the branch named
  by the id that named it, `001-rotate` for `brief/001-rotate-tokens`;
  where the branch names two briefs, or spec-brief cannot be asked, by the
  shortest id, as before, `001` on `brief/001-rotate-tokens+fix`.

## Consequences

- A minor. A branch that read one brief through a template reads the same
  one, unless another id it carries names another brief, which is refused. spec-brief's
  `id-prefix` lint keeps a corpus it makes from holding such a pair, and
  spec-harness ships before spec-brief, so no slug brief exists while a
  released harness still reads `rotate` for `rotate-tokens`. A corpus
  spec-brief 0.15 or 0.16 made can hold a hyphenated pair, 001 beside
  `001-rotate-tokens`, and its branches that carry both are refused.
- A branch held before can find a brief now, and its writes are checked
  against that brief: `brief/BR-7` read `BR`, which no brief is, and is
  BR-7 where spec-brief lists it; under a template `feature/*-{id}`,
  `feature/login-page-012` read `page` and is 012.
- Under a template whose star can end at more than one place, a branch
  whose places give ids that name two briefs is refused, where 0.27.0 read
  the first place's. No default template has such a star: each of
  `brief/{id}`, `brief-{id}`, `*/brief/{id}` and `*/brief-{id}` ends its
  prefix at one place.
- A word that a character that is no separator ends is an id:
  `brief/012+x` names 012, and `brief/999+fix` names 999, where 0.27.0
  read no id and every write went ahead. The round's writes are checked
  against brief 012, or held where spec-brief does not list the brief.
- Templates are still read in order, and the first that gives an id is
  read, so a name two of them read can be read by an earlier one now:
  `brief-1+y/brief-5` is brief 1 under `brief-{id}`, as `brief-1_y/brief-5`
  was, where 0.27.0 passed it over for `*/brief-{id}` and read 5. This is
  the one way a branch can name another brief than 0.27.0 read.
- Under the default templates, a corpus of numbered briefs reads every
  other branch as 0.27.0 did: a branch's first id is the one 0.27.0 read,
  and every other holds a hyphen, which no number does.
- The programmatic API changes shape: `idFromBranch` and
  `briefIdFromBranch` return lists, `findActive` takes the list as
  `branch`, and `ActiveBrief` has the kind `ambiguous`. `doctor`'s JSON
  keeps its fields; `brief` is the id that named the brief, or the
  shortest where none or two did.
- A star right before `{id}` reads ids at every offset it reaches, so a
  name of n characters costs n² ids at most, and HEAD can name an unborn
  branch of any length. `findActive` looks each up once among the listed
  briefs, by the form `sameId` compares: `fix-` and 800 words, 3,167
  characters under `*-{id}`, give 320,400 ids, which compared with each of
  2,000 briefs took 48 seconds of the 60 Claude Code gives a hook, past
  which a write goes ahead, and looked up take well under one.
- What stays as it was: where spec-brief cannot be asked, the line that
  says so names the shortest id, `brief rotate` for `brief/rotate-tokens`;
  and a branch that carries no id, as one whose id opens with a letter of
  another script that looks like a Latin one, names no brief, and every
  write goes ahead, as ADR-0004 has it.
- Accepted: such a letter inside the topic, `brief/001-rotate-tоkens` with
  a Cyrillic о, ends the run there, so the branch carries 001, `001-rotate`
  and `001-rotate-t`, and is brief 001 where `001-rotate-tokens` is listed
  beside it, as `brief/001-rotate-tokenz` is: a misspelt topic is the
  branch's own.
- `premises` reads a branch that names two briefs as no round, as it reads
  one that names none: every premise is held to account.
- `tests/unit/branch.test.ts` runs spec-core's conformance vector's branch
  table through `idFromBranch` under `brief/{id}` and through
  `briefIdFromBranch` under the default templates, and fails on a
  disagreement the vector does not list for spec-harness. It lists none,
  and none is met. The same file holds every id of every short name under
  every short template to a reading written character by character, and
  to holding the one id 0.27.0 read, places generated record names where a
  template puts the id and where it does not, and times the long name
  above against 2,000 briefs.

## Rules changed

None: spec-harness keeps no `docs/rules/`. The decision it amends is
[ADR-0004](../adr/0004-the-active-brief-is-named-not-guessed.md), with an
amendment dated 2026-12-13 that links here.
