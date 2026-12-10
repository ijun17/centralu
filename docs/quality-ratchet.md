# The code-quality ratchet

`pnpm pre-pr`'s `quality` and `quality-baseline` checks (#2626). A pull request may not make the source harder to read, paste a block that is already
there, or write again a function, a helper or a sentence another file already has. The repository's numbers are kept in
`quality-baseline.json` and only go down: a pull request that raises one says why.

Reviewers caught some of this, late and unevenly; a ratchet catches it before the pull request opens, and leaves the
judgement calls (the reason for a raise) to the person who can make them, in **Verified**.

## What it reads

The source of the packages and the desktop app: `packages/*/src` and `apps/desktop/src`, `.ts` and `.tsx`. Tests, test
helpers, fixtures, recordings and generated code are not read (`isQualitySource` in `scripts/quality.mjs`).

The tools:
- [fta](https://ftaproject.dev) for a file's complexity score (`fta-cli`), and jscpd for copied blocks of 50 tokens or more.
  Both run through `npx` at the version `scripts/quality-tools.mjs` pins. Neither is a dependency, and neither needs an
  account. The first run fetches them. fta is one binary; jscpd's own dependencies resolve when it is fetched, so two machines,
  or one machine months apart, could count `clones` differently.
- jscpd reads every file, however long (by default it skips one over 1000 lines or 100 kB without a word, #2648). It reads no
  file of fewer than 50 tokens either, and then writes no report, so a missing report alone cannot tell a clean run from a
  broken one. Each run stages a canary pair of identical files beside the others: a run whose report is missing or lacks the
  pair's clone is an error, the check is not run, and pre-pr refuses unless it is exempted.
- fta leaves some folders out (`bin/`, `build/`, `dist/`) and a file its parser refuses, without a word. A touched file with no
  score is a note, not a pass: its complexity is not checked.
- The repository's own `typescript` for functions and literals (`scripts/quality-code.mjs`).

## The check, on the files a pull request touches

It fails when the change:

| What | Rule |
|---|---|
| Complexity | A touched file's fta score crosses 60 (fta's "needs improvement"), or rises by more than 2 in a file already over 60. |
| Copied block | jscpd finds a clone among the touched files with a side on lines the change added, and the base did not have that clone. A block moved, not copied, is not one. |
| Function written twice | A function the change wrote (half of its lines at least are added ones) is 75% alike or more to a function in another file. Alike means the Jaccard similarity of their 5-token shingles, with names, strings and numbers each made one token, so a copy with other names still matches. From 60% the nearest is shown as a note. |
| Helper written twice | A top-level helper the file did not have at the base has the name of one another file defines. The finding points at the [reuse index](reuse-index.md). |
| Sentence written twice | A string, template or JSX text of 8 words or more on an added line is 50% alike or more (word 3-grams) to one in another file. A CSS class list (every word looks like a class) is not prose, and is only counted. |

jscpd finds blocks whose tokens match. It does not find a function rewritten with other names and a line or two changed, or
the same message worded a little differently. The function and sentence rules exist for those, and run over the whole source
in about 5 s.

jscpd reads only the touched files in pre-pr. A block copied from a file the change does not touch is caught only as a function
written twice. The whole-repository run takes about 30 s, and belongs to `pnpm quality`.

## The baseline

`quality-baseline.json` holds, per package:
- `files`: the source files read;
- `ftaOver60`: the files scoring over 60;
- `clones`: the jscpd clones with a side in the package;
- `duplicatedPercent`: the share of its lines in a clone;
- `similarFunctions`: the clusters of functions 75% alike;
- `sameNameHelpers`: the helper names defined in two files or more;
- `prosePairs`: the pairs of sentences 50% alike;
- `classListPairs`: the pairs of class lists alike.

It also holds `hubs`, the 15 modules that import the most of the repository's modules (`fanOut`) and the 15 imported by the
most (`fanIn`), from dependency-cruiser.

A number shared by two packages (a clone, a cluster or a pair across both) counts in each.

pre-pr's `quality-baseline` check holds the change to these rules. It has a name of its own so that a raise, exempted with its
reason, leaves `quality`'s findings on the code:
- **A raise** of any number but `files`, `duplicatedPercent`, `classListPairs` and `fanIn` is a finding. Make it with the
  reason: exempt `quality-baseline` (the board's `prePrExempt`), and the reason goes into **Verified**.
- **A lower number** is written in the same pull request. pre-pr says which and to what:
  - `ftaOver60`, from the touched files that crossed back under 60 or were deleted;
  - `similarFunctions`, `sameNameHelpers` and `prosePairs`, measured over the whole source at the head for every package. A
    count over the file is a finding in a package the change touches, or reaches through a cluster or pair with a touched file
    (a pair across two packages counts in both), and a count under it is written in the same pull request. In any other package
    either is a note: the file fell behind main (two pull requests that lowered the same number merge into one), not this
    change's doing;
  - each hub's fan-out.
- **A hub gaining imports** fails: a hub may only shed them. Each hub the file keeps is read among every module, so one pushed out of the measured top still counts (#2752). Fan-in is recorded only: a module many files reuse is the point.

`clones` and `duplicatedPercent` need jscpd over the whole repository. They are written by `pnpm quality --baseline` (about a
minute), which rewrites the whole file. `pnpm quality` alone prints the numbers that differ from the file, and exits 1 when one it ratchets rises. CI's `verify` runs it on
every pull request and merge queue batch (#2747): pre-pr's check reads one branch, and two that each pass it can merge into a tree
over the file. A lowered number fails nothing there; the next `--tighten` writes it.
`pnpm quality --tighten` writes the file the same way unless a number it ratchets (not `files`, `duplicatedPercent` or `classListPairs`) rises, and then exits 1 and writes nothing: the
merge queue runs it on a conflict in the file (#2744), so two pull requests that each lower a number merge, and a raise stays
with its pull request's review.

`duplicatedPercent` is recorded only: it moves when lines are added anywhere in the package.

## The reuse index

[reuse-index.md](reuse-index.md) lists the functions `@cc/protocol`, `@cc/common` and `@cc/core` export from their entry. Each
row has the name, the signature as written, and the first sentence of its doc. Search it before writing a helper.

`pnpm quality --reuse-index` writes it, and `tooling/reuse-index.test.ts` fails while it is behind the code.
