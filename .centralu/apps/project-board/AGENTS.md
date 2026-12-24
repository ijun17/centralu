# Project board — a Centralu app

This folder is one app. Centralu runs `server.mjs` as an MCP server; people use it through its
screen (`ui/index.html`) and agents call the same tools as functions. Same tools, one code path.

## This app

The board is the GitHub Project named in `project.json` (owner, number, the repository a bare
issue number refers to, the three single-select field names, the decision status, the cache
length). Those are plain, non-secret values; change them there, not in code.

- **GitHub is the only copy.** `github.mjs` reaches GitHub only through the person's own `gh` CLI
  (`gh api graphql` for the board, `gh api repos/…`, `gh pr` and `gh issue` for CI, run with
  `execFile`, never a shell). An app server runs as the person, with
  their processes and network (docs/security-known-gaps.md §1.1), so no Centralu
  capability is declared: `uses` and `secrets` stay empty, and no token is read, stored or
  printed. `gh` keeps its own login in the system keychain.
- **Cache:** one board in memory for `cacheSeconds`; a write forgets it, and a read that started
  before a write never refills it (`freshCache` in `cache.mjs`, which the reader's threads use too).
  Nothing about the board is written to disk.
- **Failures are stated, never an empty board.** `gh` missing, not logged in, missing the
  `project` scope, GitHub unreachable, or the project not found each become one plain sentence
  with the fix (`classify` in `github.mjs`). Agent tools answer them with `isError`; `show`
  answers them as data (`ok: false`) so the screen can say why there is no board.
- **Agents read short answers.** Claude Code hands the model a result's `structuredContent`, not
  its text (packages/agent-host/app-template/AGENTS.md "Asking, results, secrets and long calls"), so the agent tools answer `{ summary, items }` (or `results` and
  `failed` for writes) as one line per item, `#113 Title — Status · Priority · Area`, and the text
  is the same lines. URLs, ids and whole item objects only with `detail: "full"`. `get_items` (or
  `list_items` with `numbers`) reads a few items in the order asked and names the ones not in the
  project.
- **Writes say what changed.** `set_item_fields` and `add_item` take one `item` or a list of
  `items` (each a reference or `{ item, status?, priority?, area? }`; top-level fields apply to
  entries without their own). Every reference and option name is checked before the first write,
  so one wrong name changes nothing. `set_item_fields` adds a visible issue or pull request if it
  is not on the project yet. Items run in order inside one `oneAtATime` call, one line each
  (`#297 Status Needs decision → Ready`); an item that fails is listed under `failed` and the
  batch carries on, unless the failure would repeat for every item (network, login, scope, write
  access), where it stops and names the items not tried. The batch is read back from GitHub once
  at the end, and a line says so when GitHub shows something else. `isError` only when nothing
  worked.
- Tests: `tooling/project-board-app.test.ts`, `tooling/project-board-ci.test.ts` and
  `tooling/project-board-reader.test.ts` run this server with a fake `gh` on PATH; the second also
  tests `ci.mjs` directly, the third `markdown.mjs` and the owner's saved answers (in a temporary
  data folder). `e2e/fixtures/board-reader.ts` drives the screen's reader and answer box in
  Chromium and WebKit. The merge queue and release tests answer their fake `gh` in this server's own process
  instead (`system.mjs`, below): the same script, without a process start per call. A test that ends the app's tree while it is starting a `gh` leaves that fake suspended for ever on Windows (the parent was
  gone before it was resumed); each of these files ends with `endLeftoverFakes()` (the queue files through `project-board-queue.test-helpers.ts`; `tooling/fake-gh.test-helpers.ts`), which ends
  any process still running a script of its fakes and nothing else.
  The merge queue's tests are split by what they cover so no one file is the tail of a run: `project-board-queue.test.ts` (the decisions as pure functions, then the app's queue), `-conflicts`, `-integrate`, `-batches` (batches, tiers, messages kept until acknowledged, what the queue does by itself) and `-guard` (the watch command, the board tool help and the main guard). They share `project-board-queue.test-helpers.ts` (the fake `gh`'s fixtures and the app harness). Each test starts its own app: the app keeps state in memory that only a restart clears (the permission cache, tries to tell a session, the driver's pause and failure count, the clock's steps, the board and thread caches), so a running app is not shared between tests.

## Statuses follow the work (#2899)

The board drifted when Status was set by hand (open issues missing from it, closed ones left in
Ready). The board's own tools now move it, through `set_item_fields`'s code (`moveStatuses`,
`statuses.mjs`), for issues of `project.json` `repository` only. The names are `project.json`
`statuses` (`filed`, `inReview`, `done`, `proposalLabel`) and `decisionStatus`.

- `file_issue` puts the new issue on the board as Ready, or the decision status with the `proposal` label.
- `queue_merge` and `integrate` move the issues the pull request closes (`closedIssues` of its description) to In
  review, except one closed, and keep each one's Status from before on the queue item
  (`statusBefore`, per issue: a re-queue adds the issues not yet in it; a failed board read records nothing; a queue file
  from before has none, and those issues are left as they are).
- A landing into the default branch (`afterMerge`) moves the issues the landed description closes to Done; `unqueue`,
  the pull request closed unmerged while queued, or merged into another branch, moves each back to its Status from before (Ready when it had none), only
  while it is still In review: a person's change since wins. `close_issue` moves the issue to Done (as not planned too).
- The queue driver does not import the board's tools: `startQueue` hands it the two moves (`onBoardMoves`), so the
  watch command, which has no Centralu runtime (whose import sends `console.log` to stderr), drives landings without
  moving Status; the daily sweep catches up.
- **`sweep_board`** (`dryRun?`; `sweep-tools.mjs`): every open issue of the repository not on the board, archived
  items counting as on it, is added as Ready (the decision status with `proposal`), and every closed issue or merged
  pull request on it that is not Done goes to Done (a pull request closed unmerged stays as it is). The server runs it
  once a day while it runs (`sweepWhenDue` from the queue's tick, one at a time with the tools' writes, the last run
  kept in `board-sweep.json` in the data folder; the first start only writes that down).
- A move that fails is one line in the answer ("The board's Status was not set: …"), never a refusal, and never stops
  the queue. An archived item stays as it is (`set_item_fields` answers "is archived on the board: left as it is"). `PROJECT_BOARD_STATUSES=off` and `PROJECT_BOARD_SWEEP_MS` are for tests only (the queue's and the
  contribution tests run with moves off; `tooling/project-board-statuses.test.ts` turns them on against the queue's
  fake board).

## Reading and answering in the view

The owner reads an issue or pull request in the board instead of the browser, and answers a
"Needs decision" item from it. All of it is screen-only (`visibility: ['app']`), except the two
tools agents use to record the owner's answers.

- **The reader.** A card's title or number opens it in a modal dialog over the board (with ⌘ or
  Ctrl, on GitHub as before): kind, state, labels, Status/Priority/Area, the body, and the comments
  oldest first with the newest last, "Open on GitHub" beside them. A `#123` inside opens that item in
  the same reader. Esc closes it and the keyboard goes back to the card it came from, found again by
  its item if the board re-rendered meanwhile. `read_item` answers it.
- **Threads** are read by `readThread` (github.mjs) in one GraphQL query per page of 100 comments,
  newest page first, up to 1,000 (`THREAD_MAX_COMMENTS`): a longer thread keeps its latest 1,000 and
  says how many there are. The view gets the latest 50 and a "Show earlier" button. Cached like the
  board: in memory for `cacheSeconds`, at most 40 threads; a posted comment forgets its thread, and
  a read that started before the post never refills the cache.
- **Markdown** is rendered on the server by `markdown.mjs` (GitHub's flavour: tables, task lists,
  code, images, `#123`, `@name`; a newline is a line break, as in comments). It is safe by
  construction: every character is escaped text or inside a tag the renderer writes itself from the
  list in `ALLOWED`, with attributes built from checked values; raw HTML is text, except a few tags
  GitHub allows, written anew. Links go only to http, https and mailto. The view puts the HTML in
  through an inert `<template>` and removes anything outside the same list before it reaches the
  page, because the view's CSP allows inline script (docs/security.md §6.6).
- **Images** load only from GitHub (`github.com`, `*.githubusercontent.com`): the view's resource
  declares those two as `resourceDomains` in `_meta.ui.csp` on its contents (`viewResource` in
  view-tools.mjs; the runtime's `uiResource` puts nothing there), and markdown.mjs turns an image on any
  other host into a link. An image GitHub will not hand the view (a private repository's upload)
  becomes a link too.
- **"Needs decision"** (the header's second button) lists the items with that Status, each with the
  Question and Recommendation of its latest `## Decision needed (summary, …)` comment, and
  "Answered" when a `Decision (owner, …)` comment came after it (`decisionSummary` in markdown.mjs,
  `list_owner_answers` with `view: "summaries"` in decision-tools.mjs, which the screen calls).
- **The owner's answer never goes to GitHub as written** (owner decision, 2026-10-12: the
  repository is public, and the owner answers in their own words and language). The answer box
  under an item whose Status is the decision status saves it with `save_answer` ("Save answer" or
  ⌘/Ctrl+Enter) in this app's data folder, `owner-answers.json` through
  `centralu.readJson`/`writeJson`: the per-user app data Centralu gives the app, outside the
  repository (`answers.mjs` holds the rules, pure). The screen then says plainly that nothing was
  posted and that the agent records the decision in English, and shows the answer on the item
  ("saved …, not recorded yet") with Edit and Delete (`save_answer` with `remove: true`) until it is recorded. Edit
  opens it in the box; Esc steps back out of the change. Saving again replaces the answer waiting;
  a recorded answer is history and shows with its decision comment ("recorded in English"). A
  failed save says why and keeps the text. Drafts live in the screen's memory only. `save_answer` is
  screen-only; nothing on the screen posts to GitHub.
- **Agents record it**: `list_owner_answers` (read-only, agents and the screen; `view?` is `answers` by default) lists the
  answers not recorded yet (`all?` adds the recorded ones) with the item's title and the owner's text, which agents never post as
  written. The agent posts the decision on the issue in English with `comment`, in CONTRIBUTING.md's
  form `**Decision (owner, YYYY-MM-DD):** …`, then calls `mark_answer_recorded` (`item`, `url`) with
  that comment's address. It reads the comment back from GitHub and refuses unless it is on that
  item, holds "Decision (owner, YYYY-MM-DD)" and is in English. `list_owner_answers` with `view: "items"` (`area?`, `detail?`: the "Needs decision" items, one line each) marks an item
  with an answer waiting "· answered, not recorded yet" (and counts them in its summary), the
  screen's "Needs decision" cards say "Answered, not recorded yet", and `read_item` and
  the `summaries` view carry `ownerAnswer`.
- **Input methods.** An Enter or Esc the input method took (ending or cancelling a Korean syllable)
  neither reviews, steps back nor closes: `composing` in the screen, the same three signs as
  Centralu's `composingKey` (docs/usability.md).

## CI and merging (#386)

The repository's contribution procedure, kept as code so every agent follows it the same way. The
decisions are pure functions in `ci.mjs`; `github.mjs` reads GitHub; `ci-tools.mjs` puts them together.
`project.json` `ci` names the workflows that hold the required checks, the issue listing known
intermittent failures (#368).

- **Green means every required check is reported and passed.** No checks reported, a required check
  not reported yet, or one still running is not green (on 2026-10-05 a script read "no checks yet"
  as green and merged #380 before CI started). Skipped and neutral count as passed, as on GitHub.
- **Cancelled is neither failed nor passed** (`evaluateChecks`, ci.mjs; #2311, #2257). A cancelled check ran to no result
  (a draft flip, a duplicate run cancelled by hand, a batch, a job past its time limit): the verdict is `cancelled` when no
  required check failed. Where several runs report one check on a head, the newest report counts; when it is cancelled, the
  newest that ran to a result counts instead (a skip is none), so a cancelled duplicate does not hide the pull request's own
  green run. The choice is made from all of a check's reports at once, never in the order GitHub lists them.
  `mark_ready` refuses only on `failing`; the queue reruns a run whose required check was cancelled as it does a failed one
  (`decideRun`, Reruns below).
- **The required set** comes from branch protection and rulesets on the base branch when there are
  any, else from the jobs of the `ci.workflows` files read from the base branch (so a PR cannot make
  its own checks optional), with `${{ matrix.x }}` names filled in. A pull request's head adds the jobs it adds, and a job it still
  has under the same id replaces the base's names for that job (a renamed matrix value, #1729); a job it deletes keeps its names. A job whose check name cannot be
  worked out makes every reported check count. With no set at all, every reported check counts.
  This repository's build.yml leaves jobs out of a pull request by its files (`changes`); a left-out
  job reports `skipped` or a stand-in under the same name, and a set written into branch protection
  must name `changes` too (docs/releasing.md, "What CI does").
- **`ci_status`** (`pr`, or `ref` and optional `repo`; read-only): short by default: the verdict,
  `passed/total`, and only failed or pending checks. `detail: "full"` also lists passed and
  non-required checks. Compact output still says when the PR adds required jobs (#445).
  `read_failed_job` reads at most 40 lines around a job failure, without timestamps or colour codes.
- **`mark_ready`** (`pr`, `note?`, `detail?`): the end of a contributor's flow (#386 merge policy:
  merging is the maintainer's act, and `queue_merge` refuses without maintain or
  admin). Marks a draft ready for review (`gh pr ready`) unless a required check failed, which it
  names as `ci_status` does; pending or cancelled checks do not stop it, and the answer says CI goes on
  (or, for a cancelled one, that it runs again: build.yml runs on `ready_for_review`). `note`
  becomes a comment for the maintainer under the public text rules (checked before anything is
  written), ending with the CI line. No permission check: anyone who may push to the pull request
  may mark it ready.
- **Never call `mark_ready` against a real PR in a test**; the tests use a fake `gh`.

### Waiting without blocking

To wait for a pull request's checks, or a branch's or commit's in the configured repository, start
`node .centralu/apps/project-board/bin/wait-checks.mjs --ref <branch|sha>` in the background (for a pull request, its head
branch) instead of holding an MCP call open; the ref is resolved once and its pinned SHA is printed with the label.
It allows two minutes for workflow registration and waits for active workflows before deciding
on checks. `--timeout-minutes <minutes>` sets the overall deadline (default 90 minutes), including
polling, retries, and hung `gh` subprocesses. Failed `gh` calls retry three times, after 1/2/4 seconds.
Exit codes: 0 passed, 1 failed, 2 argument/GitHub error, 3 approval/action required, 4 no workflows
or checks after the grace period, 5 cancelled (supersession named only when confirmed by a newer
run on the same workflow/branch/event/repository), 6 timed out. `waiting`/`action_required` stop
with an action-needed message. The policy is in `wait-checks.mjs`, tested with a simulated clock
in `tooling/project-board-wait-policy.test.ts`; the executable CLI and fake `gh` are tested in
`tooling/project-board-wait-checks.test.ts`. `PROJECT_BOARD_WAIT_POLL_MS` changes the 30-second
poll only for tests.

## The merge queue (#956)

Many pull requests, or a stack, landed without anyone holding a call open. A detached shell loop did
this before and could only write a log line when a pull request went DIRTY; nothing moved for three
and a half hours. The decisions are pure functions in `queue.mjs`; `queue-driver.mjs` keeps the queue
file and polls; `queue-tools.mjs` has the tools; `bin/merge-queue.mjs` is the watch command.

- **Risk tiers (#1259 step 2), not read by the queue yet.** `open_pr` writes pre-pr's tier into Verified
  and labels the pull request `tier:auto|light|deep|person` (a person may raise it by hand). The label is
  what the paths said when it opened, so commits pushed later leave it stale. A `skipPrePr` (a fork's pull
  request) or a pre-pr that answers no tier labels `tier:deep`. The hook for the queue: the tier of what it
  is about to land is the higher of `tierOfChange` (`scripts/tier.mjs`) at that head over main and
  `tierOfLabels` of its labels; no label, rules missing or unreadable, or any failure, is deep. `pre_pr` on a later
  head raises the label when its paths call for more (below, "pre-pr's status").

- **`queue_merge`** (`pr`, `lowers?`, `owner?`, `author?`, `deleteBranch?`; model only): one pull request, or a
  stack as `pr` (its top) and `lowers` (the ones under it), which land as one squash through the top
  after its base is moved to the default branch; the lowers are then closed with "Landed in #N".
  Refuses at once, without maintain or admin, for a draft or a closed pull
  request, for a top based on a branch none of its lowers has, for a top whose head has no `pre-pr` status (below,
  "pre-pr's status"), for a top that changes code whose Verified has no vitest count at its head, when the template has a Verified heading (#2900: `vitestCounts`, rules.mjs, reads a line of files and tests passed, without open_pr's own pre-pr line, with the sha on it or on the nearest line above it in its paragraph that ends in ":"; the sha of the head, or of a commit with the head's tree (`readCommit`); "code" is what main's `scripts/tier.mjs` lists under `code` (`isCode`), read by `judgeBranch` only when no count is at the head, and a change it cannot judge counts as code; the fix is an edit of the description), for a top whose Closes section (when the template has that heading) neither closes an issue with a keyword nor says `None: <why>`
  (`closesProblems`, rules.mjs, #2449; the fix is an edit of the description), for a stack whose top's description does not
  close an issue that a lower's does (the lowers close as landed, so only the top's keywords close anything; read anywhere in the
  descriptions, as GitHub reads them), and for a top whose squash subject (`Title (#N)`,
  the stack lands through its top) is over 72 characters (`kind: 'subject'`, "Shorten the title", nothing
  queued: #1593, as `integrate` does, #1222). A keyword before several references (`Closes #a #b`, which closes #a only,
  #2194) is a warning (`multiClosingWarnings`). A pull request is in one item only.
  `owner` names the queuing session (default a new id); the answer gives the watch command. `author`
  names the PR's author session, the one that opened or owns it and that a conflict is handed to
  (#1182): default the caller's own, which is the `owner` it gives (an app server cannot tell which
  session called it), else the one recorded before, else none (a generated owner
  id is no session); `merge_queue` lists it on each item. Queued
  again (what an attention message may ask for), an item is looked at afresh: its clocks and failure
  count start over, a merge GitHub refused is tried again, reruns spent on its head stay spent, and
  without a new `owner` it stays the first session's, whose watch command listens for that owner (and
  without a new `author`, the first author's).
- **`merge_queue`** (`all?`; read-only, agents and the screen) and **`unqueue`** (`pr`; changes nothing
  on GitHub but the board's Status of the issues it closes, "Statuses follow the work" above).
- **A draft the queuing session opened** (#1509 item 4): a pull request found a draft that `open_pr` opened
  **as a draft** for the same session that queued it (`opened-prs.json`: the notice address on both, and
  `draft`), with no open pull request based on its branch, is marked ready by the queue, as that session
  would have, instead of needing attention. A draft another session opened, one opened ready and made a draft
  since (a person's hold, or `open_pr` making a stack's lower one a draft), one that was ready once since
  (seen ready by the queue's poll or marked by the queue: the record gets `readied`, so a person who turns it
  back into a draft is not undone), a stack lower, or one `open_pr` did not open still needs attention (`draft`), and so does a record handed over with `integrate` when found
  ready (it is turned back into a draft, below).
- **Each poll** reads one item (`decideBefore`, `decideCi`): no maintain or admin, a draft, DIRTY
  (which the queue first tries to resolve itself, below), BEHIND, BLOCKED, a squash subject over 72 characters, a base that is not the default branch or a
  lower's branch, or a head pushed since it was queued without the `pre-pr` status (below) → attention. The subject is judged **before a batch can take the item** (#1593: #1586's quick tier passed,
  batch-225 ran the full tier for 30 minutes, and landing refused it): `decideCi` answers attention `subject` first of all (after
  a failure alone in a batch on this head), whatever CI says yet: a quick run still going, not reported, failed or green, a record handed
  over with integrate, or a full run. A batch takes an item whose quick run is still going too, so the item must not be in `ci`:
  it is no candidate. It is polled again
  like any attention, and once the title is shortened the next poll carries on, with no new push. To make that true, the board
  app is kept running for it (`queueBusy`, `holdsApp`): an item in attention `subject` counts as work for `SUBJECT_HOLD_MS` (6 hours)
  from when it began (`attentionAt`, set with the notice and cleared when it leaves attention), where every other attention waits for a
  push or a person and holds nothing. The bound is the cost: a pull request nobody shortens would otherwise keep the app polling for
  good; after it the item is still polled whenever the app runs for another reason. The watch command exits once with the
  notice, as for any attention (that is how a session without the posted notice hears it), and run again (`--after` the seq it
  names) it waits and drives the queue, since an item in attention is still left. The length is counted in
  characters (code points) of `squashSubject` (queue.mjs, with `SUBJECT_MAX` and `longSubject`: the one definition that
  `queue_merge`, the poll, a batch's build and landing all read). Only the CI workflows' own checks count (`readWorkflowChecks`, their
  check suites: a release job of the same name is not CI, #624), and the run to rerun is the PR's own
  pull_request run when a push run shares the commit (`latestRuns`). **Only an infrastructure failure
  is rerun** (below, "Reruns"): a cancelled run once per head and failed jobs once per head (`gh api
  …/rerun`, `…/rerun-failed-jobs`), written down before asking and counted as done only once its
  attempt number moves; a test or build failure, GitHub refusing the rerun, failing again or cancelled
  again → attention, naming the job and its first failing line. A run the queue cancelled itself
  for a batch (written on the item as `queueCancelled`, that run at that attempt, when the batch
  builds) is no failure: back on its own CI it is rerun every time, under its own `reruns.queue`,
  and uses up none of the head's reruns (#1527). No run on a head
  for 15 minutes, or a required check never reported for 20 minutes while nothing else runs (a renamed
  job, a path-filtered workflow), or one still pending 20 minutes after its own run finished (GitHub
  left a job `in_progress` with no end, batch 792) → attention; a batch is dropped to its members' own CI.
  A check run, job or workflow run that has a conclusion is completed whatever its status says
  (`doneStatus`, ci.mjs: GitHub sets a conclusion only then, and has kept `in_progress` beside a
  `success`); a run that never gets one is ended by GitHub's own job time limit, so there is no run clock. A head that moved starts over (reruns, required set,
  clocks, attention). Green and **CLEAN only** (an unattended queue is strict: UNSTABLE, HAS_HOOKS and
  UNKNOWN wait, and after 30 minutes → attention; one exception, #1015: UNSTABLE when every check on
  the head passed or belongs to a run of a CI workflow that a successful run on the same head made
  moot, cancelled or older, and every commit status succeeded, as a cancelled duplicate pull_request
  run left #971 UNSTABLE for good; `onlySupersededFailures`. Also a duplicate run whose every failed
  job succeeded in a twin, another completed run of that workflow on the head, whatever their ids,
  times or attempts (a skipped job is no twin; #1346: the newer of two same-second runs failed a job on
  a flake that the other passed on a rerun; `twinPassedSuites`, read by a batch's landing too). Landed as usual, nothing rerun: a rerun
  of the duplicate would spend a whole CI run to change nothing) → every open lower must be inside the top's head
  (compare: the green run, read on that head, ran on all of them) and no lower's own latest CI run on
  its head may have failed at or after the run that proved the top was created, its own or its batch's
  (`lowerFailureCounts`, → attention `lower-failed`). A later failure is evidence the top's run
  missed (#1072 under #1075: a runner-dependent Windows bug); an earlier one is outlived by the top's
  run on a newer main (#1039 under #1040: a test main had since fixed). Then squash with `--match-head-commit` on the head read, subject `Title (#N)` without
  attribution lines (`squashMessage`). Only GitHub's word that it merged counts, read back after every
  `gh pr merge`: it can exit 0 under GitHub's own merge queue without merging (→ attention, not asked again
  on that head), and it can fail on the connection ("EOF") after GitHub merged (#1958): merged at the head
  that was read is a landing, not a refusal (and when GitHub cannot be asked afterwards, whatever gh said, a failed poll, tried again). GitHub failing the merge call itself (a 5xx, or GraphQL's "Something went wrong while executing your query", which carries no status and reads as one, #2758) is an outage, not a refusal: the queue pauses, backs off and asks again on the same head, and finds it merged if it was. A status is read from gh's own words (stderr), never from the command line, which carries the pull request's text. Closing a lower is read back the same way. A stack lands only when the top merged into the default branch, here or found merged
  (a driver stopped between the merge and writing it down, or by hand): then each head branch is
  deleted and the lowers closed, a branch kept when another open pull request is based on it (deleting
  it would close that one). Found merged into another branch, nothing is closed or deleted. Never
  `--auto`, never `--delete-branch`, never a force push but one: the lease after a restack (Conflicts, below).
- **Failures on one item** that are not an outage (a pull request gone, a write GitHub refuses) are
  counted; three in a row → attention, once.
- **Gentle on GitHub**: one item per tick (5 s), each item again after its own wait (90 s while CI
  runs, 2 min while it needs attention), the required set read once per head, the permission once per
  10 minutes. A rate limit (`rate`, now in `FATAL`), no network or no login pauses the whole queue,
  from 1 minute doubling to 15, shown in `merge_queue`.
- **Where it lives**: `merge-queue.json` in the app's data folder, read and written whole and
  synchronously for each change, so it survives the server restarting. A file that does not read
  stops the driver, said once in the app's log, then tried again with a growing wait. Centralu stops an app with no
  open screen and no call after 5 minutes unless it says it is busy (packages/agent-host/app-template/AGENTS.md "Background work"): the manifest declares
  `uses.background`, and this server holds busy exactly while the queue has an item waiting or in CI, or a batch
  with its end to do (not one needing attention: it waits on a session, and one forgotten would keep the app polling
  for good; except one in attention `subject`, for 6 hours: it waits on a title edit only a poll sees, #1593) (`queueBusy`, after every tick and every change a tool makes; the row's Stop icon says "Running: merge queue, N
  items"), so the queue carries on overnight with nothing open (#1236). The queue has two drivers: this server, and
  the **watch command** a session runs in the background. One drives at a time through `merge-queue.lease.json` (renewed
  every tick and before every write, free after 3 minutes of silence or as soon as its process is gone,
  let go on exit).
- **Telling the session**: every change worth a message is an event with a sequence number and the
  item's owner. Attention is one event per change (`noticeKey`: the reason, the head and the job), not
  one per poll; a merge or a close is one too. The manifest declares `uses.notices`, so `queue_merge`
  keeps the calling session's notice address on the item (`centralu.noticeAddress()`, packages/agent-host/app-template/AGENTS.md "Telling a session later"),
  each message event carries it (`to`), and this server posts it into that session after every
  tick (`tellSessions`, #1161 item 1): it arrives as a report does, with the relay text in an
  attention message, and the event is marked `told` (or `failed` after 6 tries 30 s apart: the
  session is gone, or the Centralu cannot post). `merge_queue` never shows the address. An item
  queued from an older Centralu has no address, and the watch command still works for every item:
  `node .centralu/apps/project-board/bin/merge-queue.mjs
  watch --data <folder> --owner <name> --after <seq>` (queue_merge answers it whole) drives the queue
  while it waits and exits with that owner's messages: 3 when one needs attention, 0 for a merge or
  when nothing is left, 6 at its deadline (`--minutes`, default 100), 2 for a wrong argument or an
  unreadable queue, 130 or 143 when stopped by SIGINT or SIGTERM (the tick in flight finishes and is
  written down first). It names the command to run again, quoted like queue_merge's (`shellQuote`). A Claude session is woken when a background command ends.
- **No progress** (#2764, `stall.mjs`): an item waiting or in CI, or the running batch, whose state, head and
  runs (each run's id and status; a batch's landed count too) stay the same for `STALL_MS` (45 minutes: build.yml's
  first attempts took at most 39, runner wait included, plus a poll and a margin) is told, once per stall, to its
  queuing session and to the session that opened it through `open_pr` when that is another (`authorRoute` `direct`):
  an event of kind `stall` naming where it stands (`in CI at <sha>`), its runs and the required checks not finished; an item
  whose own runs all ended with no required check pending is told only that its checks passed and it waits for a batch
  (owner 2026-12-12: nothing to push again for). Nothing about it
  changes. Any change of those starts the clock over, so the next stall is told again; so does leaving what is watched
  (attention, a batch) and coming back, and queuing it again. A batch's stall is told once to each session of its members, not per member; an item waiting beside a running
  batch is not told (the batch is the one stuck, and a batch moving moves its clock). One failing in a way that counts
  toward `ERROR_LIMIT` or `OUTAGE_LIMIT` is left to that count. Only a read sees a stall: it is told when the last
  read (`updatedAt`) came `STALL_MS` after the clock started, so a clock that ran while nothing read (the computer
  asleep, a pause, another driver's lease) never tells of a run that may have ended. The driver holding the lease checks
  each tick and writes the queue only when a clock starts or a stall is told.
- **Until acknowledged** (#1351, a stopgap until the mailbox, #1347; all of it in `notice-acks.mjs`, so the
  mail can replace that one module): a message that needs attention stays unacknowledged for its owner
  until the owner calls `ack` (`owner`, not blank, and `seqs` or `upTo`), so a session that missed it (a
  `watch` restarted with a later `--after`, a crash, a notice lost in a compacted or busy session) finds
  it again. `merge_queue` with `owner` lists that owner's unacknowledged messages first, with what to
  do; without `owner` it only counts them by owner. `watch` with no `--after` starts from the owner's
  oldest unacknowledged one, and never repeats one acknowledged; the posted notice and `watch` add "Ack
  it with … ack({ owner, seqs })". One still unacknowledged 30 minutes after it was posted there
  (`toldAt`) is posted once more (`repostedAt`); a repost Centralu does not take is tried again as a
  first post is, then given up on (`reposted: 'failed'`). The other messages (landed, closed, a batch's
  end, main red) are for information: once posted into the session they count as acknowledged, so they
  are never listed; one never posted (no address, an older Centralu) is still news to a `watch`. Kept on
  the event (`ackedAt`), in the queue file. A message with no owner is not kept. A queue file from
  before this counts what it already said as acknowledged (`acksFrom`), so an upgrade replays nothing.
  The file keeps the last 200 events, so on a very busy queue an old message can still go.
- **The screen** shows a "Merge queue" section above the board while it has items, or messages not
  acknowledged (one line naming whose): needs attention (with why), CI, waiting, merged in the last
  day, each with Unqueue while active. Merged is history (#1551): collapsed behind a "Merged (N)" toggle,
  so nothing queued is one header line; what needs attention, CI or waiting always shows, and the section
  never grows past a third of the view (it scrolls inside). Nothing tells a
  screen when the driver moves an item, so it reads `merge_queue` again every 15 s while one is active.
- `PROJECT_BOARD_QUEUE_TICK_MS`, `PROJECT_BOARD_QUEUE_POLL_MS`, `PROJECT_BOARD_QUEUE_TELL_RETRY_MS` and `PROJECT_BOARD_QUEUE_REPOST_MS` shorten the waits only for tests.
  `PROJECT_BOARD_QUEUE_STEP=read` (tests only) stops the timer: the server's driver ticks once at the start of each
  `merge_queue` read, each tick `PROJECT_BOARD_QUEUE_STEP_MS` (100) later on the app's clock (`clock.mjs` `now`), so a
  test moves the queue one poll at a time and waits for no clock (#1599). The lease between drivers keeps the system's clock
  (`clock.mjs` `systemNow`): the other driver is another process, whose clock a step does not move.
  Tests: `tooling/project-board-queue.test.ts` (and `-guard.test.ts`) (the decisions, the app against a fake `gh` that
  records every write, a restart, the watch command), and the screen in `e2e/fixtures/board-reader.ts`.

### pre-pr's status (#1886)

`open_pr` runs `pnpm pre-pr` on the head it opens; a head pushed later (new commits, or the author's own rebase onto main)
needs it again. pre-pr's pass is written on the head it ran on, as a commit status, and the queue asks for it on the head it
lands.

- **The status**: context `pre-pr` (`PRE_PR_STATUS`, pre-pr.mjs), state success, on the exact commit pre-pr ran on (its
  answer's `head`, not the branch as read before or after), description `tier:<name>; passed` (`passed without <checks>` with
  exemptions); with `skipPrePr`, `tier:deep; skipped: <reason>` (the reason checked as public text, as the description is)
  on the head the pull request opened at. `open_pr` posts it
  after the pull request opens (a status GitHub refuses is a warning: the pull request is open either way).
- **`pre_pr`** (`pr`, `skipPrePr?`, `prePrExempt?`, `path?`): pre-pr on an open pull request's head as it is now, with the
  branches of the pull requests under it, exactly as `open_pr` runs it (`checkHead`, contribute-tools.mjs, the one procedure
  for both), then the status. Its tier label is raised when the paths now call for more, never lowered (`labelTier`: a label
  only raises, and a person may have raised it); the answer says when a lower tier left the label as it was. A branch that
  moved while pre-pr ran gets the status on the commit it checked, and the answer says so. It does not edit the description.
- **`queue_merge`** refuses a top whose head has no successful `pre-pr` status, naming the head and `pre_pr`. A stack needs it
  on its top only: the top's run checked the lowers with it. The item keeps `prePrHead`, the head the status was found on.
- **A head that moved** after queueing (`pollItem`): a head other than `prePrHead` needs the status, read on every poll
  before a conflict is handled (so the queue's own push onto it, below, is exempt) and before CI is read; without it,
  attention `pre-pr` (once per head), which says the queue cannot tell new commits from a rebase onto main, so a rebase
  needs `pre_pr` too. Polled again like any attention: once the status is there it carries on, with nothing queued again.
  **Exempt**: a record of `integrate` (`auto`: the queue judges its tier on every head itself, and no pre-pr ran for it),
  and a head the queue pushed itself onto a head it had accepted (a merge of main or a restack, `conflict.sha`): the same
  change, merged mechanically, replayed with the same patch id (a stack's top) or rebased cleanly without a landed
  squash's commits, and CI runs on it before it lands. The queue never runs pre-pr itself.
- **`rebase_stack`** (a session's restack) carries the status over to the head it pushes (`carry`, stack.mjs), its
  description as it was: it pushes only a replay whose patch id is the tested change's, so what pre-pr said
  holds, and a stack's top restacked after its lower landed can be queued without running pre-pr again. A head that had no
  status carries none, and the answer says to run `pre_pr`. The queue's own restack of a top carries nothing: the exemption
  above covers it in the queue, and queued again after `unqueue` such a head needs `pre_pr`.
- **Mixed versions while this rolls out**: an item queued before this (no `prePrHead`) is taken at the head it had, and only a
  head pushed after that is asked for the status. A pull request an older board opened has no status, and `queue_merge` says to
  run `pre_pr`. An older board's `queue_merge` queues without asking, and an older driver (a watch command started days ago)
  polls without asking: it lands a moved head on CI alone until it is restarted on this code.
- **Attribution, not proof.** Anyone who can push to the repository can post a `pre-pr` status by hand, and pre-pr ran on
  the session's computer, on code it pushed. The status says which run of pre-pr vouched for a head, so the queue does not land a
  head nobody checked by mistake; it is a speed check, not a trust boundary. CI on the head, the batch's run and the review its
  tier asks for remain what lands a change.
- Tests: `tooling/project-board-contribute.test.ts` (`open_pr` posting it, `pre_pr`, `rebase_stack` carrying it),
  `tooling/project-board-queue.test.ts` (`queue_merge`, a moved head, an older board's item), `-conflicts` (the queue's
  own pushes land without it), `-batches` (its restack of a stack's top), `-integrate` (a record is not asked for it). The
  queue's fake `gh` gives every head the status unless a test lists it in `noPrePr` (or `'*'`).

### Reruns (2026-10-19)

On the queue's first day 19 runs were rerun, most of them a test failing the same way again, each a CI
run the next batch waited behind. The owner's rule: **the queue reruns only infrastructure failures**.
`run-failure.mjs` holds it (pure; a job that only gathers its shards' output, `SHARDS_STEP` or `REPORT_STEP`, has no cause of its own and counts only when no other job failed: with every shard failed in setup, `e2e report` failing at its upload for want of a report is the shards' failure, #2196); the driver reads, for each finished run that did not pass, its jobs
and their steps (`runJobSteps`, `/actions/runs/{id}/jobs`) and what GitHub wrote on each job that did
not pass (`checkRunNotes`, `/check-runs/{id}/annotations`), once per run attempt (kept on the item or
the batch as `failures`), and `decideRun` decides from it, for an item's head and a batch's alike.

- **Real** (no rerun, attention at once): a job that failed in a step (a test, a build), or failed
  with nothing naming the runner; also when the run's conclusion is `cancelled` because CI cancelled
  the rest after it. The attention text names the job, the step, and (as before) its first failure
  line from the job's log; for a cancelled run it says CI cancelled the rest (fail fast).
- **The queue's own cancel** (rerun each time, #1527): a member's run a batch cancelled when it was
  built, at that attempt; otherwise as any cancelled run (a failed job in it is still real).
- **Infrastructure** (rerun once per head): a run or job cancelled with no failed job; a job that hit
  its timeout (conclusion `timed_out`, or GitHub's "has exceeded the maximum execution time of N
  minutes" / "The action '…' has timed out after N minutes", or since 2026-11-05 "of 20m0s" / "after 3m0s",
  both read: runs 42041432265 and 42053421100 lost jobs to their limit and were reported "cancelled, with no
  failed job" because the new wording matched nothing; a test's own "timed out in 5000ms" is a
  test failure). The timeout names the step the limit ended (`step`, `inSetup` when it set the job up): the
  first time the run is rerun once and the event names the step, the second time the attention is kind `timeout`,
  "hit its time limit again … in step X" (a step that sets the job up: the runner or a package source was slow; any
  other: a hang or a slow suite), where a run a newer push or a person cancelled stays kind `cancelled`; a lost runner ("lost communication with the server", "received a shutdown signal"; a shutdown
  leaves no such note on the job, only "The operation was canceled." and a failed step, so for a job with that
  note alone `jobNotes` reads the log for the line `##[error]The runner has received a shutdown signal`, #1507;
  `cleanLog` ends a log at that line, so a test the shutdown cut short is never quoted as the first failure. Only
  the runner's own line counts (`shutdownAt`): at the start of a line and followed by the step's
  `##[error]The operation was canceled.`, so a test that prints the same words keeps its failure and its quote.
  The main guard reruns such a job once and, when the same job is shut down again, hunts it like a test failure
  and reverts what the hunt finds: a commit can exhaust the runner's memory or disk);
  a job whose first failed step set it up (cause `setup`, #1435: checkout, pnpm and Node setup, the
  browser and system-library installs, a cache; the main guard reads main's runs the same way, below);
  a job whose first failed step only stored results (cause `storage`, 2026-11-03: `Upload the test times`
  could not reach the artifact service after every test passed; a step named `Upload ...` or `Post ...`;
  an upload that checks the commit, `if-no-files-found: error`, is left unnamed so it stays the commit's);
  a `Build bundle` step whose log line is tauri's ``failed to bundle project: `http status: 5xx` `` (or its timeout, host-not-found or lost-connection wording) for a tool it downloads, cause `setup` (#2004: AppRun answered 504; `isFetchStep`, whose failure the queue and the main guard read, as for `pnpm install`);
  build.yml's `Fetch the crates` (`cargo fetch --locked`, before a Rust job builds) when its failure names the network, cause `setup`
  (#1699: index.crates.io did not resolve inside `cargo test`, and a revert was opened). A fetch step's failure is read from its
  first error line to its `##[error]` line (`failureText`, ci.mjs; `readFetchFailure`, main-guard.mjs): cargo names the network only
  in the causes under its error, and the retry warnings before it are left out;
  a failed job on `project.json` `queue.flakyJobs` (exact names, `*` for any characters). A real
  failure beside any of these makes the run real.
- **An outage is not a strike against the item** (2026-11-06: #1993 went to attention `error` after three HTTP 500s from one
  `check-runs` read that answered fine moments later). `GitHubError` carries the HTTP `status` gh printed, and
  `isOutage` (github.mjs) is what `FATAL` names (network, rate, auth, gh missing), a 5xx, or a write whose connection dropped
  with no answer (`lost` with gh's "EOF", and no status: a refusal in GraphQL's words, `gh pr ready`, carries none and stays a
  refusal). A poll or a batch step that fails so pauses the whole queue with a growing wait (kind `outage` for a 5xx) and
  adds nothing to the item's `errors`; a 4xx (a pull request gone, a refused write, 404 or 422) still counts, and three in a
  row still go to attention `error`. A 5xx or a dropped answer that one item meets every time (a poll that goes through starts the count over; not what `FATAL` names:
  no network, no login, a rate limit and no gh are the machine's and pause for as long as they last)
  is counted apart (`outages`) and goes to attention after `OUTAGE_LIMIT` (6) of them, about 45 minutes of pauses, so one
  item's broken read cannot hold the whole queue for ever. A batch counts the same. The inner places that read a refusal (a
  refused rerun, a refused dispatch) are unchanged.
- **The contract with CI** (two sessions built the two sides at once): in a full-tier run, when the
  `verify` job fails, CI cancels the rest of that run at once (fail fast). The queue therefore never
  reads a run's conclusion alone: a `cancelled` run with a failed job is a failure.
- A batch reads its run the same way: a real failure is split at once (no rerun first), an
  infrastructure one rerun once.
- Without a reading of the run's jobs for its attempt (`decideRun` called without `failures`), the
  checks decide: a cancelled run with a job that failed is real, one without is cancelled (rerun), any
  other failure is real.
- `PROJECT_BOARD_QUEUE_FLAKY` (the list as JSON) sets the list for tests only. Tests:
  `tooling/project-board-queue.test.ts` (the classification, the decision, and the app against the
  fake `gh`: a verify failure not rerun, in a failed and in a fail-fast cancelled run; a timeout rerun
  once; a lost runner rerun and landed).

### Conflicts (#1182)

A conflict stopped the item before; a person or the queuing session merged main by hand, and the item
then waited behind everything queued since (#1091 conflicted three times). `queue-conflict.mjs` does
the git work; `onConflict` in `queue-driver.mjs` decides, once per head.

- **The merge**: a DIRTY (or CONFLICTING) pull request based on the default branch, from a branch of
  this repository, gets the default branch merged into it in a temporary worktree of the checkout
  this app is committed in (`queue.conflicts.checkout` to change it), as `rebase_stack` works: the
  refs fetched under `refs/centralu-queue` for a moment, hooks off, the person's checkout and branches
  never touched, the worktree removed whatever happens. What a run killed half way leaves (its
  folder, named `centralu-queue-merge-<pid>-…` in the temporary folder, its worktree registration,
  fetched refs) is swept at the start of the next run (`sweep`: folders of processes that have
  ended). A remote branch not at the head GitHub reported is read again on the next poll, and
  nothing is merged into it. A fork's branch, or a stack's top based on a lower's branch, is handed
  off at once (the reason says why). GitHub saying DIRTY of a branch that has the default branch in
  it already ("Already up to date" here) is handed off too: there is nothing to push, and waiting for
  a new head would wait for ever.
- **The lint allowlists** (#1423): `tooling/lint-allowlist/*.txt` are mechanical files too. Two pull
  requests that each lower counts in the same list conflict once the first lands. The queue takes
  main's version, runs `pnpm lint:tighten` (which lowers every line to what the merged tree holds),
  then the allowlist check (`tooling/type-aware-lint.test.ts`: lists sorted, and no line new or higher
  than main's), and pushes only if both pass. The check runs while the merge is not committed yet;
  `baseCommit` (`tooling/lint-allowlist.ts`) then takes the newer merge base of the branch tip and of
  `MERGE_HEAD` with `CC_LINT_BASE`, which the queue sets to the main tip it just fetched, so the
  comparison is with main's lists as the merge commit will have them, as in CI, not with the branch's old
  fork point. A finding the merged tree has beyond the lists, or a failing check, fails the command, and
  the conflict goes to the author as any other. `lint:tighten` lowers every list the merged tree no longer
  needs, so the merge commit may carry a lowering in a list that did not conflict; the commit message, the
  `regenerate` event (`also`) and its `stat` list those files too. A conflict in a list and in code goes
  to the author without running anything.
- **The OS layer's allowlist** (#1599): `tooling/os-allowlist.txt` is a mechanical file the same way.
  Two pull requests that each take out a neighbouring line conflict in git. The queue takes main's
  version, runs `pnpm os:tighten` (which takes out every line the merged tree no longer needs, carries a
  file git sees renamed since `CC_LINT_BASE` to its new path, and adds nothing else), then
  `tooling/os-layer.test.ts` (the list is what the code needs, and no line is new against main's), and
  pushes only if both pass. What it does not do: a comment the pull request edited in the list is
  dropped with the rest of its version (the list's comments are its fixed header; change them in a
  pull request of their own); a batch drops a member that conflicts and the member is regenerated on its
  own later, one more cycle; and a failing check hands the conflict to the author with nothing pushed,
  with no second try, since what fails then is a real new line in the list.
- **Mechanical files**: when every conflicted file is named by an entry of `project.json`
  `queue.conflicts.mechanical` (`files`: path patterns, `*` one folder name and `**` any number; `run`: commands as
  argument lists, run in order without a shell, each at most `timeoutMinutes`, default 30; on Windows
  a `.cmd` shim such as pnpm is started through cmd.exe), the default branch's version of each is
  taken, each command of the matching entries runs once in list order (the lockfile entry first, so
  the installs after it find it current), only the conflicted files and the files the entries name
  are staged, and a file still holding a conflict marker stops it. The merge is committed ("Merge main
  into <branch>", the person's own git identity) and pushed **never forced**: a fast-forward of the
  head that was read, which git refuses when the branch moved. Refused because the author pushed while
  the queue worked, it ends quietly (`superseded`, no hand-off): the author's head is the news, and
  the next poll takes it. The pushed commit is a new head, so CI runs on it again (and through a
  batch, the full tier) before it lands: nothing lands that CI has not passed on. A merge git makes
  cleanly though GitHub said DIRTY is pushed the same way. Tests fail if the push gains `--force` or
  the check that the branch is at the head GitHub reported goes.
- **Stacked on one the queue landed as a squash** (#1221 on #1218, 2026-10-19): GitHub moves such a
  pull request's base to the default branch, but its branch still carries the lower's original commits,
  which conflict with their own squash (five files there), and merging main in cannot fix that. So
  before merging, the queue looks for a pull request it landed (its merged items' heads, newest first)
  whose head is in the branch and not in the default branch (squashed, not merged), the nearest one
  (`landedUnder`), and rebases the branch onto the default branch without its commits (`git rebase
  --onto <default> <its head>`, hooks off, in the same temporary worktree). Pushed with a lease on the
  head it read (`--force-with-lease=refs/heads/<branch>:<head>`, the owner's, 2026-10-19: the only push
  the queue forces), so git refuses it when the author pushed meanwhile (`superseded`, as for a merge).
  The new head runs CI (and a batch, the full tier) before it lands, and goes to the front once fixed.
  Only a rebase that itself conflicts is handed off, with that instruction ("Rebase <branch> onto main
  without #N's commits (git rebase --onto origin/main <head>) … push with --force-with-lease"), not
  "merge main". Events: `rebase` (`dropped`: that pull request, `files` when it conflicted), then `push`
  with `lease: true`.
- **What regenerating made is shown**: a regenerated golden is approved without a person, and would
  be the baseline from then on even if it records a regression. So the commit body and the
  `regenerate` event carry each regenerated file's lines added and removed against the default
  branch's version (`stat`), for a person to look at.
- **The risk: code of the pull request runs on the queue's computer.** The commands run in a worktree
  of the pull request's branch merged with main: `pnpm docs:schema`, `vitest`, `bundle:host` and
  `build.rs` under `cargo check` are its code, from anyone who may push a branch to this repository
  (a fork's never runs). They run as the person who runs the queue, unattended. Limits: every `pnpm
  install` has `--ignore-scripts` (no lifecycle script of the pull request's packages runs), and each
  command gets an allow-listed environment (`commandEnv`: PATH, home, temporary and system folders,
  locale, the cargo, rustup and pnpm homes, `CI=1`), so no GH_TOKEN, GITHUB_TOKEN, API key or any
  variable Centralu gives its apps reaches it. HOME stays (pnpm's store and cargo need it), so files
  the person's account can read (`~/.npmrc`, `~/.cargo/credentials`, a gh login stored in a file
  rather than the keychain) and the network remain within reach. The owner accepted that
  (2026-10-18): a pull request from a branch of this repository already runs its code in CI with the
  same trust, and the queue never runs a fork's (`cannotMergeBase`).
- **node_modules without an install**: when the merged tree's `pnpm-lock.yaml` is the default
  branch's and the one the queue's checkout installed (`node_modules/.modules.yaml` there), the
  checkout's node_modules are linked into the worktree (`mirrorModules`: each workspace package's
  node_modules a real folder of links, a link to a workspace package pointing at that package in the
  worktree, so the merged source is what runs) and no `pnpm install` of the list runs, so native
  modules built for the checkout are there. When the lockfile differs, the list's installs run with
  `--ignore-scripts`; a native module may then be missing (better-sqlite3, which the schema doc and
  the migration goldens need), its command fails, and the conflict goes to the author session: the
  safe way to fail. No rebuild runs (it would run a dependency's install script). **The links are
  removed before anything is removed recursively** (`dropLinks`: unlinked, never followed; also in
  the sweep of a killed run's folder): `git worktree remove` follows a junction on Windows, and
  would delete the checkout's own node_modules. Tests: both paths, and both removals with a link
  left in place.
- **The lists** (the owner's, 2026-10-18): `pnpm-lock.yaml` (`pnpm install --lockfile-only --ignore-scripts`; pnpm runs
  the version `package.json` `packageManager` pins), `docs/generated/schema.md` (`pnpm docs:schema`),
  the store migration goldens (`vitest run --update` of `store-migrations.test.ts`), and Tauri's
  `permissions/autogenerated/*.toml` (written by `build.rs`: `pnpm bundle:host`, then `cargo check`).
  Since #2744, the records most pull requests touch: every document a pnpm script generates (`docs/generated/*.md`,
  `docs/design-system/catalog.md`, `docs/reuse-index.md`, each with its script; a test fails on one that says
  "Generated by `pnpm …`" and is not listed) and `quality-baseline.json` (`pnpm quality --tighten`: the measured file, unless a
  ratcheted number rises), each failing (handed to the author) on a raise.
  `tooling/test-durations.json` is not on the list: no command regenerates timings, and taking main's copy would drop a
  pull request's in silence, so a conflict there goes to the author.
  `queue.conflicts.never` is never regenerated, whatever the mechanical list says, and always goes to
  the author session: `e2e/ux/baseline.json`, and store migration steps and their numbers
  (`store/migrations/*.ts`, `migrate-runner.ts`). Tests check that every pattern names a tracked file
  and every script exists.
- **The hand-off** (any other conflict, a command that failed, a push refused): attention `conflict`,
  with the files and `relay` (`to`: the item's author session, `branch`, `text`: "Merge main into
  <branch> and push again; conflicted files: …"). Where it goes (#1509 item 4, `authorRoute`): `open_pr`
  notes which session opened each pull request (`opened-prs.json` in the data folder, `opened.mjs`: the
  session's notice address, never shown). The author is the queuing session itself when it opened the
  pull request or is the named author: the attention message says to fix it there. It is another session that
  opened it through `open_pr`: the queue posts the instruction into that session itself (an event of kind
  `handoff`, to its address, beside the attention message to the queuing session, which says it was
  posted). The text names the session it goes to (the one that opened it, with the author `queue_merge`
  named beside it when that is another), not the named author alone. Otherwise (the author is named but never
  called this app) the attention message carries the instruction for the queuing session to relay, as before;
  with no author recorded it says so, and that a session started on the branch needs that instruction. Once per head; queued again, the merge is tried
  again (main may have moved).
- **A stack's top whose lower merged** (#1509 item 4): a DIRTY pull request based on another branch than the
  default one, from this repository, is restacked by the queue with `rebaseStack` (`stack.mjs`, push on:
  the lower one's merge commit, its own commits replayed in a temporary worktree, the change confirmed to be
  the tested one by patch id, a lease on the head read, then the base moved), as `rebase_stack` would be run
  by a session; the new head runs CI before it lands. The procedure's refusals (the lower one not merged,
  built on an older version of it, a replay that conflicts, a moved branch, no checkout) hand it to the
  author as above, with the refusal in the text. A remote that cannot be reached (a fetch or the push fails on the
  network: `isNetworkFailure`, git.mjs: a lookup, connection or timeout failure, a dropped transfer or a 5xx/408/429, never a 403/404, a certificate or an authentication failure, which say the same next time and go to the author) is not a refusal: it is thrown as a network error, which pauses the queue and tries
  the item again, and `rebase_stack` itself answers it as an error rather than "nothing was pushed". Event `conflict`, step `restack`.
- **The front of the queue**: a pull request fixed after a conflict (a new head that no longer
  conflicts, the queue's push or a session's, or queued again after one) gets `front`, and goes
  first: batches take it before older items, and `merge_queue` lists it first in its state
  (`queueOrder`), instead of behind everything queued while it was fixed.
- **Events with durations**: every step is an event of kind `conflict` (not a session's news) with
  `step` and `ms`: `merge` (the files), `regenerate` (the commands, `stat`), `push` (`by: 'queue'`),
  `superseded` (the author's head, `tip`), `handoff` (`by: 'session'`, `relay`), and `fixed` once a new head no longer conflicts (`ms` since the conflict
  was found, `by` the queue or a session's push), so the daily metrics can count conflicts handled
  without a person.
- `PROJECT_BOARD_QUEUE_CHECKOUT` (empty: none) and `PROJECT_BOARD_QUEUE_CONFLICTS` (the lists as JSON)
  change these only for tests, which otherwise would merge in this checkout, whose remote is GitHub.
  Tests: `tooling/project-board-queue-conflicts.test.ts` (the lists, and the app with real git and a bare
  repository standing for GitHub's: a pull request stacked on a squashed one rebased and landed, or
  handed off when even the rebase conflicts; mechanical only lands with no attention, code, the UX baseline and
  a migration step hand off; a branch that moved, an author pushing during regeneration, a branch with
  main in it already, a failing command; the environment the commands see, and the cleanup on each
  path).

### Batches (#962)

The free plan runs about one CI build at a time, so pull requests queued together each waited for
their own run in one line. `batch.mjs` holds the rules (pure), `queue-batch.mjs` does them on GitHub,
and the tick drives the running batch before any item, under the same lease. On while `project.json`
has `queue.batch` (`min` items to start one, at least 2, or 1 with two tiers of CI below; `max`,
default 4: the owner's, 2026-10-19, this repository's too).

- **Which**: active items in CI whose own CI was read on their head, not sent back from a batch on
  that head (`batchless`), not a fork's (its head would run CI in this repository's branch), in one repository, those fixed after a conflict
  first (`front`), then in the order they were queued; a stack is one item, so one member. With two
  tiers, **every ready item** (2026-10-19): its own quick run passed, still runs, waits for a runner
  or has not reported yet, but not one whose own CI failed (its poll handles that). Without tiers,
  only one whose own run has not started (every run `queued`, `waiting`, `requested` or `pending`):
  that run could land it, and cancelling a started one throws work away. Day one, taking only those
  not started or finished, made batches of 1.25 pull requests on average, about 20 minutes each, one
  after another (5 queued: about 100 minutes). Sent back, an item is batchable again only after its
  own next poll. One batch runs at a time; an item in a batch is not polled on its own (`dueItem`).
- **Gathering**: a batch that is not full waits while another active item of its repository, queued
  less than a minute ago, has not been read on its head yet (`gathering`), so pull requests queued
  together in a row share one batch instead of the first going alone.
- **Building**: each member is read again (still open, not a draft, not DIRTY, the same head, a squash subject within 72
  characters: a title edited after the poll that made it a candidate sends it back to its own poll, #1593). A
  branch `queue/batch-<n>` is made at the default branch (never moved: one that exists ends the
  batch), and each head is merged into it in order on GitHub (`POST /merges`); one that conflicts
  goes on with its own CI and is not batched again on that head; so does one GitHub will not merge
  into it for another reason (a 404 or 422, a head gone, already in main). **A lost answer is not a
  refusal** (#1961, as #1958 for a squash): a `POST /merges` that fails on the connection ("EOF") or with a 5xx
  (`GitHubError.lost`) may have been done, and a member left in the branch unseen would have the later ones tested
  with it and landed from a tree no run saw without it. The branch's head is read back (`readBack`, the one
  helper the squash uses too): moved, the merge is done and the member is a step; unmoved or unreadable, the
  batch is dropped (not `batchless`: nobody is blamed for a dropped connection), since GitHub may still be doing
  it and the branch is unknown, and no batch is made for 5 minutes (`LOST_OFF_MS`, in `batchOff`), so a GitHub that keeps failing
  is not built against in a loop. A rate limit, no network or no login still pauses and builds the batch again from
  the start.
  With two or more merged, the branch is read until it shows the last step's commit (`branchShows`, dispatch.mjs: six reads a second apart),
  since a `workflow_dispatch` names a branch and GitHub resolved it to the commit before the merges in run 43113309704 (#2201: the batch
  waited 15 minutes for a run that could not come). A run found on the branch on another commit, with none on the batch's, is cancelled (it holds a full run's runners) and CI is started
  once more, and the batch's line says so (`strayRuns`, `cancelStray`; `redispatched`). The main guard's probes and the full tier of a pull request the queue cannot batch start the same way
  (`dispatchOn` is the one way the queue starts CI); a probe counts its stray restart (`strays`) apart from its restart for a cancelled run (`tries`). The CI
  workflows are started on the branch (`workflow_dispatch`); GitHub refusing that (no trigger, no
  permission) ends the batch and makes none for an hour (`batchOff`), before anything is cancelled.
  Then the members' own runs that have not started are cancelled (with two tiers, every one not
  finished: the batch's full run tests what a quick run does, and the runners are the batch's), each
  written down before it is cancelled (`cancelled`, which a batch split or re-formed from this one
  keeps for its members).
- **CI on the batch** is read as an item's head is (`decideRun`, shared with `decideCi`): the
  required set from the default branch plus jobs the batch adds, and only an infrastructure failure
  rerun, once (Reruns, above). A member that changes meanwhile (pushed, closed, a draft, taken out,
  queued again) ends the run; the rest are tried again without it. **Red** (a test or build failure,
  or an infrastructure failure twice): split in halves, a half of
  two or more tried again, one alone goes back to its own CI; with two tiers every half is tried
  again, down to single pull requests (bisect, below). Anything else (no run in 15 minutes, a
  refused rerun) sends them all back.
- **The required-checks rule** (#962's open question, decided here): the queue's own rule, with no
  branch protection change. A member's required checks count as passed when the batch run passed
  every required check (the same workflow file and job names, read the same way) on a commit whose
  tree is what the default branch becomes when it lands. GitHub is not asked to take a status in
  place of a check: the repository has no protection rule, and if one is added that requires checks
  on the head, GitHub answers BLOCKED and the member goes back to its own CI. Requiring only a batch
  status in branch protection was the other option; it was not taken: it changes the repository's
  settings, and every merge would then need a batch's status, which a pull
  request queued alone never gets.
- **Landing**: one member per tick, in order, as its own squash (`land`, `afterMerge`: the same
  checks, subject, lowers and branches as alone), each only while the default branch's tree is the
  tree the batch had before it; the last one leaves exactly the tree CI tested, and the batch's end
  says whether it did. A member's own runs were cancelled, so GitHub may call it UNSTABLE: that alone
  does not stop it when every check that did not pass is a run the batch cancelled, or a run a
  successful run of the same workflow superseded (a duplicate started in the same second, an older
  run: `supersededSuites`, as on the single path, #1015), or a mix of both (`onlyCancelledByBatch`;
  queue/batch-89 sat in landing for a same-second duplicate and looped back); anything else waits 30
  minutes, then the rest go back. Before each merge
  a `merge-queue` success status on its head names the batch run. A head moved, a draft,
  DIRTY, BEHIND, BLOCKED, a long subject (the last guard: the poll and the build catch it before, so it is a title edited
  while the batch ran): that member and the rest go back to their own CI (where the usual attention
  says what is wrong). A long subject is the one stop that leaves the member neither `alone` nor `batchless`
  (`decideLanding` answers `subject: true`): its head is what CI tested, its poll says `subject`, and shortened it is batched
  again by itself, a batch of one included; the members after it are sent back as for any stop (`batchless`), which stays as
  it was (#1593).
- **The default branch moved under the batch** (#1548, 2026-10-26: batch-209 had #1542 green when #1545
  landed outside the queue; the stop marked it `alone` and its session was told to queue it again by hand,
  for a pull request whose tests had passed). That stop alone ("something else landed", `decideLanding`'s `moved`) is not
  the members' fault: the ones not landed are put into a **new batch on the new default branch at once**
  (`rebatchAfterMove`, called as the old batch ends), with no `batchless`, no `alone`, no message to a session, and
  without the round through their own CI that sending them back costs. This covers a batch of several: the members after
  the point it stopped at stay together. **Capped**: each member is batched again at most `MOVED_CAP` (3) times per head
  (`moved: { head, n }` on the item; a new head or queueing it again starts over), so a busy default branch cannot
  keep a pull request from landing for ever, nor the queue forming the same batch for ever. Past the cap it is treated
  as before: a batch of one marks it `alone` with why (and "batched again 3 times"), so its session is told once; one of
  several is kept out of a batch with others (`batchless`) and goes alone next. Without tiers a batch needs two, so one
  member left cannot form one and goes back to its own CI, unmarked. Every other stop keeps the old rule. Found merged with the
  batch's tree after it (a driver stopped before writing it down), it counts as landed. The batch
  branch is deleted when the batch ends, whatever the end, but only once the queue has written down
  that it made it (`branchMade`), and only while it is still the driver.
- **No new batch while a release or main's run waits for a runner** (#2115, 2026-11-07: a release rehearsal's last job
  waited more than 30 minutes behind 40 running jobs). With `queue.runnerHold` in project.json (`workflows`: release workflow
  files; `mainRuns`: main's full tier, the guard's runs, off in this repository's project.json because after every landing a main run has queued jobs, which would come close to serialising the queue; `maxMinutes`, 45), the tick forms no new batch while a run of one of
  those, not finished, has a job whose status is `queued` (`holdBatches`, `runnerPressure`, queue-driver.mjs; asked at most once a
  minute, and a GitHub that cannot be asked holds nothing). A batch's run of the quick tier is work nobody waits on, and GitHub
  schedules queued jobs without priority. The items are polled as ever, a running batch goes on, landing is not held, and
  `merge_queue` says "New batches are held: …, since HH:MM UTC" (`runnerHold` on the queue). A job waiting for an approval is not queued
  for a runner, and nothing is held for a finished run. A run is waited for until `maxMinutes` after it was first waited for (`runnerHoldSince` on the queue, kept apart from the hold); then batches are formed anyway. It is forgotten only when the run has finished, not when the queue goes idle and fills again, a batch runs, or GitHub cannot be asked (another run waiting is a new hold; queueing a pull request meanwhile does not start it over), so jobs that never start cannot stop the queue. The guard's own revert (`guardRevert` on its item) is never held: main is red. `PROJECT_BOARD_QUEUE_RUNNER_HOLD` (the object as JSON,
  or `off`) and `PROJECT_BOARD_QUEUE_RUNNER_HOLD_MS` are for tests only.
- A member sent back has its own run cancelled: the item's poll reruns it (a cancelled run once per
  head), which is what tells the session what is wrong with it, if anything.
- The watch command does not say "Nothing left queued" while a batch with the owner's pull requests
  still has its end to do (`watchState`); it waits for it, and its notice.
- `merge_queue` lists running batches first, `batch` on each member, and `batches`; the screen tags a
  member "batch N". A batch that ended keeps why (`why`, written by `endBatch`), and its line says it
  after "ended (stopped)" (#1527). Batch events are for the screen, not a session; a member's merge is its owner's
  news as ever ("Tested in batch …"). `PROJECT_BOARD_QUEUE_BATCH_MIN` changes `min` only for tests.
  Tests: `tooling/project-board-queue-batches.test.ts` (the rules, and the app against the fake `gh`: green,
  red and split, the default branch moved, dispatch refused, a conflict, lost answers to a merge into the
  branch).

### Two tiers of CI (2026-10-18)

GitHub Actions was the bottleneck: a full run of `build.yml` is about 24 jobs, the free plan runs 20
at once, and every push of every pull request started one. The owner chose two tiers: a pull
request's own run is the **quick tier** (`changes`, `verify`, the Windows unit tests, the macOS tests); the **full
tier** (every job) runs on main and on a manual run (a batch's dispatch, or a person's)
(`.github/scripts/ci-changes.mjs`). A skipped job counts as passed, so a quick run
alone is green on what it reports. On while `project.json` has `ci.fullTier`, the name of the check
that passes on a full run only (build.yml's `full tier` job; `ranTier` reads it: `full` when it
passed, `quick` when it finished otherwise, null while not reported).

**What lands on what (`ci.landTier`, #1259).** With `full` (the default, and this repository's until
2026-10-19), nothing lands that has not passed the full tier on what lands. With `quick` (this
repository's since the owner's decision of 2026-10-19), a change lands after the **fast tier**: its
own quick run, then its batch's run of the quick tier on what lands (the batch's dispatch asks for
`tier: quick`; `ci-changes.mjs` answers the full tier anyway for a commit on main).
For a batch, CI runs the checks its files can affect (#2729), and the full tier runs on main after it lands. The
rules below are `full`'s where they say "full tier"; with `quick`, a batch lands from its green quick
run and the full tier's check is not asked for. That run is judged as a pull request's own quick run is
(`quickGreen`): every run finished, nothing it reported failed or is pending, the full tier's check
skipped; and more strictly, since it decides a landing (`quickLanded`), every run concluded well and
**each check named in `ci.quickChecks`** (this repository's: `changes`, `verify`, `verify (vitest *)`, `windows tests (vitest
*)`, `macos tests`; `*` for any run of characters) was reported and succeeded, every check its name matches: a quick
check never reported (a renamed job, one a broken `changes` switched off, a shard GitHub never created)
or skipped does not land, it is left to `decideRun` (missing-check). The list is checked at start: with
`landTier` "quick" and no names, the app does not start (an error, not "anything goes"). The required set is the whole workflow's, whose full-tier jobs a quick run never reports (a
matrix job left out reports no check of its name at all), so those are not missing: without this the
green batch queue/batch-98 stopped with "never reported" (2026-10-19). The main guard does not read
the required set: it judges main's runs and its probes by their conclusion, and both are full runs.

- **An item lands from a full run**: its own head's (`decideCi` merges only when `ranTier` is `full`:
  a full run a person started on its branch), or a batch's. A head whose own run
  finished, ran less than the full tier and passed what it ran (`quickGreen`) waits for a batch
  (`ci.verdict` `quick`); one the queue cannot batch (a fork's, batches
  off): from a branch of this repository, the queue starts the full tier on its branch itself, once per
  head (`workflow_dispatch` of the CI workflows, no inputs; `fullDispatch` on the item; #1509 item 4), and
  lands it when that run is green on the newest main (next point); attention `full-tier` only when no full run has reported in 15 minutes
  (`FULL_START_MS`) or GitHub refused to start it, saying how to start it by hand. A fork's branch is never
  run here: attention `full-tier` as before.
- **Its own full run lands it only on the newest main** (#3063: #3049 was green alone, #3057 had landed since, and together
  they made main red). Right before the squash, after every other read (`lastLook` in `land`, so main moving during the poll is
  seen), GitHub is asked whether the head contains the default branch as it is then. It does: squashed at once, no batch, no
  extra run. It does not: the item is a batch's candidate like one with the quick tier (`decideBehind`, `ci.verdict` `quick`),
  a stack too, once its base is moved. One the queue cannot batch (a fork's, batches off) gets attention `behind`: rebase and
  push, since only a run on a head with main in it tests the two together; main moving makes GitHub say `UNKNOWN` for a
  while, and that attention stays through it, so its session hears it once. What is left is a merge made outside the queue in
  the second between that question and the squash: GitHub's merge takes the head it must match, not the base. A repository
  without two tiers lands a green head as before: its batches take only pull requests whose own run has not started.
- **Every item lands through a batch** then, **a batch of one included**: `min` may be 1 (this
  repository's), and the fewest left after a split, a conflict or a change is 1, whatever `min`. A batch also takes
  items whose quick tier passed, oldest first; one sent back from a batch on its head (`batchless`)
  is taken alone, when it is the oldest. The batch's run must have passed the full tier's check too,
  or nothing lands from it (the batch is dropped).
- **What a batch's run checks is CI's to decide** (#2729, the owner's decision of 2026-12-10: a batch waits for the checks
  its files can affect, and main's own run checks the rest after it lands). Every batch is started with `tier: quick` (`dispatchInputs`), and `build.yml` answers
  such a run with the checks its files can affect (`.github/scripts/ci-changes.mjs`, the batch tier; docs/releasing.md "What
  CI does"): `verify` always, and the other jobs as far as the files reach (the OS test jobs with their whole lists), and within the UI scenarios the specs the files reach.
  **This app keeps no list of paths of its own** (`tooling/build-workflow.test.ts` holds its source free of them). The batch
  lands from that run as from a quick run (`quickLanded`, `ci.quickChecks`); a batch with **no `tier`** at all (made by an
  older board, a watch command that ran for days) lands only from a run whose full tier passed (`needsFull`, `gateGreen`).
  The run never passes `full tier`, so main's push run after the landing runs every job (#2625), and the main guard is the
  net for what the batch left out.
- **A batch on a tree a full run already passed runs no job** (#3034). CI decides it (`passedOnTree`, docs/releasing.md "A
  tree a full run already passed"), only because `dispatchInputs` asks with `skip_passed`. `ranNoJob` (batch.mjs) sees it:
  `changes` passed and every other check is skipped. Such a batch never lands by its own checks, only through `standIn`
  (stand-in.mjs, shared with the release): the run the note on `changes` names must be a successful manual run of the CI
  workflow in this repository, on the tree the batch recorded (`b.tree`, never one read from the note), with its full tier
  passed, every check of that tree's own workflow included (a job the pull request removes is not waited for), and each
  check `ci.quickChecks` names, as for a quick run (`quickChecksPassed`): removing one of those never lands this way. Then
  `b.standsOn` and `b.run` are that run and `b.tier` is `full`; a lower that failed after that run, not after the batch's,
  stops the landing (`lowerFailureCounts`), since nothing has tested it later. A named run that does not stand, or a note
  that names none for as long as a missing check is waited for, drops the batch: a batch of one tells its session, a larger
  one's pull requests go on alone. A read that fails is tried again. Main moving is caught where it always is
  (`decideLanding`).
- **Which tier a batch ran is said**: its line (`CI at <sha>, the full tier`, `green (the fast tier); landed 1 of 2`), its start
  event, its pass event, the `merge-queue` status on a member's head (`Passed the full tier of CI in queue/batch-N`),
  the message a member's session gets when it lands ("Tested in batch …, in the fast tier."), and the attention for a
  batch of one that ended without landing (`alone.tier`: "its batch of one ran the fast tier and ended without landing
  it", and what the pull request lands from, `landsFrom`, not "only from a full run" under `landTier` "quick").
- **The model test** (`tooling/project-board-queue-model.test.ts`): the real `tick` of queue-driver.mjs (and so the batch
  steps, `runCi`, `landNext`, `drop`) run against a model of GitHub that replaces github.mjs only: pull requests with files,
  main and its tree, batch branches, runs that take time (all checks reported a moment before the run is completed), fail,
  are cancelled and rerun; main moving, pushes, unqueueing, an older board's batch with no tier, lost answers to a merge into
  the branch (before, after, or late: GitHub does it after the read-back) and to a read of the branch's head, where the batch's
  steps must be the branch's members at every tick. It checks every landing against the run that proved it, and that every
  batch was started as the quick tier. Change the queue's steps and this runs them.
- **Bisect** (2026-10-19): a red batch is split in halves, each a batch of its own built in turn on
  the default branch as it is then, so a half that passes lands before the other half is tried, and a
  red half is split again. **A pull request red alone** (the end of a bisect, or a batch of one) needs
  attention at once (`failed`: "#N failed alone in batch …", the job, its step and its first failure
  line), kept as `alone.reason` on that head, which its poll answers before anything else
  (`decideCi`): its own run, cancelled for the batch, is not rerun first only to say "quick tier
  passed", and the message is sent once.
- **A batch of one that ended without landing its member** otherwise (refused, stopped, three errors,
  a conflict alone) marks it `alone` with why: not batched again on that head, and its next poll tells
  its session (`full-tier`, with the batch's reason). A new head, or queueing it again, clears it.
  Without this a red batch of one was formed again every tick.
- **The release** takes a commit's own push run as evidence only when the full tier's check passed on it,
  when the required set names it (`ciForRelease` `tier`): a quick run skipped what main's runs test.
- `PROJECT_BOARD_CI_FULL_TIER` sets the check's name for tests only (empty: no tiers, as a repository
  without them), and `PROJECT_BOARD_CI_LAND_TIER` the landing tier; the queue's app tests run each way. Tests: `tooling/project-board-queue-batches.test.ts`,
  `tooling/project-board-ci.test.ts`, `tooling/build-workflow.test.ts`.

### The main guard (#1259)

With changes landing after the fast tier, the full tier runs on main after they land. The **main
guard** (`main-guard.mjs`, its actions in `main-revert.mjs`) watches it: on while `ci.landTier` is
`quick` (unless `queue.guard.enabled` is false), one step at most every 2 minutes once the queue has landed something, in the same ticks as
the queue and by whichever driver holds the lease. Its state is the queue file's `guard`: `green` (the
last fully green commit of main), `pending` (main's newest push run still going), `hunt` (a red being
looked into).

- **Main's state** (`mainVerdict`): build.yml's push runs on the default branch, newest first. A run
  on main is never cancelled by a newer push (build.yml's concurrency: `cancel-in-progress` is false
  for `refs/heads/main`, #1259 review), so every landed commit's full run finishes and is seen. One
  still running (or cancelled by hand) says nothing; the newest that passed is `green`; the newest
  that failed, when newer than it, is the red to look into; `unfinished` counts those still going.
- **Holding landing**: while more than `queue.guard.maxMainRuns` (3) of main's full runs are
  unfinished, the queue lands nothing and moves nothing (`tick` answers `held`; `merge_queue` says
  "Landing held: N of main's full runs unfinished"): each landing adds a full run, and the runners
  are shared.
- **One guard per repository (#2087, 2026-11-06)**: reverts #2079 and #2084 were filed by the guard of the board app on a second
  machine, started because sessions there open pull requests; the maintainer's queue knew nothing of them. The lease is per data
  folder, so it cannot tell two machines apart; the guard therefore runs only in an instance that has work of its own
  (`guardDrives`, queue-driver.mjs): an item waiting or in CI, a batch, an item in attention for no longer than 3 hours (from `attentionAt`, else when it was queued: a batch's attention sets none), a hunt of
  its own, a revert and an issue it filed and has not taken back (`guard.blamed` for 3 days), a rerun it asked for in the last 3
  hours, something it landed in the last 3 hours (`GUARD_LANDED_MS`), or main's full run for a commit **it** landed in the last day still going
  (`guard.pendingShas`, written at each step; a run of another instance's landing does not count; `GUARD_PENDING_MS`: a run can wait many hours for runners, #2115, and must not be left to nobody). Any other instance is passive:
  `runGuard` answers `passive`, reads nothing of main, files and reruns nothing, writes `guard.passive` (when and why; the reason
  is rewritten when it changes) and no longer holds the app running for "main's full run" (`queueBusy`); the queue loop was already
  local to the items an instance holds. A person's word overrides both ways: `queue-driver.json` in the app's data folder,
  `{ "drive": true }` to guard always, also with nothing landed here (the maintainer's instance: a merge made by hand, or anything
  else no instance landed, is answered for only by an instance told so) or `{ "drive": false }` to never (an instance that must stay
  out although it queues). Read at every step, so no restart. `merge_queue` says which it is ("Main guard: driving/passive (why)",
  with this rule and the known limit, and `guard` in its data). What this does not do: two instances that both land within the same
  3 hours both guard; set `{ "drive": false }` on the one that should not.
- **The board's own code against main** (#2121, 2026-11-06: two instances ran 252 and 32 commits behind, one with a guard that filed wrong
  reverts, and nothing said so). `merge_queue` says "Board code: N commits behind main (running abc1234), and the board app changed since"
  (or "none of them in the board app") and, when the instance drives the queue (an item waiting or in CI) or the main guard
  (`guardStatus`; `queue-driver.json` decides only the guard) on code where the app's folder changed since, "Warning: …" (`code` in its data).
  `codeAge`, code-age.mjs: the checkout's HEAD **as the app started** (modules load once, so a later pull changes the files and not the
  running code; "The checkout is at … now" says so) against GitHub's comparison with the default branch (`readBehind`; a files list GitHub
  cut counts as changed; the app's folder from `git rev-parse --show-prefix`). `merge_queue` never waits for GitHub: it shows the last
  answer (nothing on the first call after the app starts) and asks again in the background every 5 minutes, one asker at a time, the default
  branch once per process; after a pull without a restart the warning says to restart only. Nothing is said when the
  code is current, not in a git checkout, unknown to GitHub (an unpushed commit), or GitHub cannot be asked. It never pulls: the checkout may
  be someone's working tree. `PROJECT_BOARD_CODE_DIR` (empty: do not look) and `PROJECT_BOARD_CODE_CHECK_MS` are for tests only.
- **Infrastructure before blame** (#1435, 2026-10-21): a browser install got a 403 from a package source,
  and the queue opened a revert of reviewed work. The guard reads the failed run's jobs and steps as the
  queue reads a pull request's run (`diagnose`, `classifyRun`), before it looks for a culprit. A run
  whose failed jobs all failed in a step that sets the job up (the cause `setup`: "Set up job", checkout,
  pnpm and Node setup, rust toolchain and cache, artifact download, the browser and system-library
  installs; `pnpm install`, `Build bundle` and `Fetch the crates` only when their failure names the network or a package source), only stored results
  (`storage`: a step named `Upload ...` or `Post ...`), hit their timeout or
  lost their runner is **infrastructure**: the guard reruns the failed jobs once and does nothing else.
  Reruns are kept **per run id** (`guard.reruns`, written down before it asks, the newest 30): while a
  rerun is going, `mainVerdict` shows the older red run, and a single slot had two overlapping reds rerun
  each other for ever. A rerun that passes leaves no trace. One that fails inside the test steps is a
  **test** failure and goes on as below. One that fails in setup again is the runner's unless a commit
  since the last green one changed what the setup reads (`queue.guard.setupInputs`, path patterns:
  `.github/**/*`, the lockfile, every `package.json`, the Rust toolchain pin and `Cargo.lock` by default;
  the browser's version comes from the lockfile and the system libraries from build.yml, and none of that
  runs on a pull request, only in main's full tier) and no line of the failing step names the network or a
  package source (`looksLikeNetworkError`: a status only as a status, "403 Forbidden" or "HTTP 502", never inside a
  version; a timeout, "could not connect", "Hash Sum mismatch", "is not signed", "Download failure"; not a bare
  apt "Failed to fetch", which a 404 prints too; real outages print warnings before the error line; an outage that outlasts the
  rerun would otherwise blame whatever touched a lockfile): then it is a **setup failure** and is hunted
  like a test failure (a probe without the bad commit passes setup). Otherwise it is reported (an issue and a
  notice, "an infrastructure failure, not a commit's", naming how many commits it checked), never
  reverted, as is a lost connection to the runner again (a runner *shutdown* under the same job again is hunted:
  `shutdown` on the failure, kept with the rerun's job names). A timeout, or a job on the flaky list, that fails again is looked
  into as a test failure, except a timeout in a step that sets the job up (#1503: the step the limit ended is the one GitHub
  marks 'cancelled', or 'failure' for a step's own `timeout-minutes`; "Install WebKit" and the like): nothing of the commit
  ran, so it is read as a setup failure is: reported unless a commit since the last green one changed what the setup installs
  (`queue.guard.setupInputs`), and only then hunted. Its annotation counts only when it names the step that ended the job: a
  first try with `continue-on-error` that ran out of time leaves one on a job whose tests then really fail. A job cancelled at its time limit carries GitHub's word only in its
  annotation, so the guard reads the annotations of cancelled jobs too, when no job of the run failed. A rerun GitHub refuses, or has not started in 10 minutes, is reported the same
  way. Any real failure in the run makes it a test failure.
  The notice, the issue ("Kind of failure: **infrastructure failure**", "**setup failure, after a rerun**" or "**test failure**") and the revert
  pull request say which. The line quoted is the first error line of the step that failed first
  (`firstStepError`, ci.mjs): from its `##[group]Run` line to its `##[error]` line, so the report or
  artifact upload that runs after a failure ("No files were found with the provided path") is never the
  quote. The pull request's own runs use the same classifier: a setup failure is rerun once.
  A bisect probe is read the same way (#1453): one that failed in a setup step (a timeout inside one included) or lost its runner has its failed jobs rerun once, and
  when it fails that way again the hunt ends with an issue saying the probe could not be judged, no commit blamed and nothing
  reverted; a probe that fails in a test step, times out outside a setup step, is on the flaky list or lost its runner to a shutdown is red.
- **A failure must repeat before a commit is blamed** (#1496, 2026-10-23): a flaky `fake-gh` test failed once on a commit that did
  not touch it, the hunt found a pass on the commit before and that one failure, and the queue opened a revert of reviewed work.
  A red is now a run whose failed jobs fail again when only they are rerun. Main's red run, when it failed in a test, has its failed jobs
  rerun once (as an infrastructure failure does), before any commit is looked for. A job that passes on its rerun makes the run green:
  main is as it was, no hunt starts, no issue is filed and no session is told. The guard marks the run (`guard.reruns[run].flaked`) and,
  when the project has a known failures issue (`ci.knownFailuresIssue`), posts one comment on it naming the job, the commit, the run and the
  first failing line. That comment starts with `<!-- main-guard note -->` (`GUARD_NOTE`), and `readIssueText` leaves such comments out:
  the issue is the list of flakes a person judged, which `ci_status` matches a pull request's failure with, and a pass is not a judgement.
  A rerun GitHub refuses or does not start in 10 minutes is reported, not hunted: a failure that could not be confirmed reverts nothing.
  A rerun that fails in a step that sets the job up, when the first attempt failed in a test, confirms and clears nothing: the failure is
  reported, with its own job and line, and no commit is looked for.
  - **A failure that keeps passing its rerun is a break** (`FLAKE_REPEATS` 3, `FLAKE_WINDOW` 20): a race that fails half the time passes
    its rerun as often as not, and a failure that a cache another job saved in the first attempt, or the clock, clears on a rerun passes every
    time. The same job's same test (the failing line without the time it took; a failure whose log names no test, only a step's "Process
    completed with exit code 1", is never counted) that failed on main and passed its rerun twice within main's newest 20 runs and fails a
    third time is hunted at once, with no further rerun: the issue says it failed three times within twenty runs. The hunt starts at the newest
    run older than that window that passed without a rerun (`cleanGreen`), not at a green run after the flakes: a break fails only by chance on
    some runs, and a run that passed clean after it may carry it. The hunt uses the flakes up (`counted`), so the test failing again is counted from
    one, not hunted at once a second time. It starts with the full tier on the red commit itself (`retest`), which stands in for the rerun the
    count skips: when that passes, the failure is reported as intermittent and no commit is blamed; only when it fails again is the range bisected.
    Chosen by
    simulation of a test failing with probability p on each run, independently: runs until a failure is hunted (a failure is hunted when it
    fails twice, or the third time with two passed reruns lately), p = 1%, 5%, 10%, 20%: 1443, 403, 102 and 26 with the rerun alone;
    1317, 115, 34 and 12 with this. A 1% flake is hunted as seldom as before, a failure of 5% or more within about a hundred runs; two instead of three
    hunted a 1% flake every 603 runs, four needed 235 runs at 5%. The cost: a flake of 5 to 10% is hunted about three times as often as under the
    rerun alone, and nothing tells it from a break that fails as often; what the red commit's own run adds is that such a flake blames a commit
    only when that run fails too (one time in 10 to 20 for 5 to 10%), where it would otherwise blame every time it is hunted.
  - **Why the failed jobs only** and not the whole workflow: a rerun of the 24 jobs of the full tier costs a whole run of the
    shared runners for each red, and does not remove what makes a rerun differ (the clock, a cache saved meanwhile, an artifact kept from the
    first attempt). The count above is the guard against a rerun that passes for such a reason.
  - **A probe is red on its first test failure**, as before: one that had to fail twice reads red a quarter of the time for a break that
    fails half of them, and the bisect moves past the culprit and blames a later commit. What this does not catch: a flake that makes a
    run pass when it should fail (the commit after the real culprit is then blamed for the pass it got by chance), and a probe that
    fails once by chance in a hunt that is under way. Each failed run costs one more run of its failed jobs.
- **A blame is taken back when the run passes (#2082, 2026-11-06)**: the guard blamed #2076 for one failure of a Windows job, filed
  a revert and an issue, and a person's rerun of the run (attempt 2) then passed; both were closed by hand. A hunt that ended with
  a revert or an issue (`guard.hunt`, which keeps the run's id and the attempt it saw fail, `attempt`) is retracted when that same run
  completes `success` on a later attempt (`passedAfterBlame`, `retractRed` in main-revert.mjs). Main going green first does not
  lose it: a finished hunt that main's green or another hunt replaces is kept in `guard.blamed` (`rememberBlame`, up to 10, for
  `BLAME_KEEP_MS` = 3 days or until retracted), since the revert lands, its run passes, and only then does a person rerun the run
  that was blamed. What is done depends on what the blame rested on (`blameRestedOnMore`): after **one failure** (a run an older
  driver or a person blamed on) the revert pull request leaves the merge queue (after it is closed, not before, so a close
  refused because it merged meanwhile leaves it queued for the queue to record) and is closed with a comment, the issue is closed
  as not planned, and the session that queued the commit gets a `main-green` message. After **more than one failed attempt** (the rerun failed too, or a bisect probe failed
  on the commit: a race the commit brought in fails some of the time), the revert is withdrawn the same way, but the issue stays
  open with a comment saying a later attempt passed and a `flaky-suspect` label, and a person decides; main is left as it was. A revert that has
  already landed is left alone and the issue only gets a comment, since putting a commit back is a person's call; an issue a person
  closed already gets nothing. A newer run that passes retracts nothing: the commit may be what it fixed; nor does a blame
  that rested on the failure coming again and again (`repeats`). Each step is written down as it is done (`retracted`), and each
  issue comment carries a mark (`<!-- main-guard-retract run=N -->`) that is looked for before posting, so a try that stopped half
  way, or a restart, posts nothing twice. The note on the known failures issue says a commit was blamed earlier, and that the guard
  takes it back, for a run it filed something for. A retraction that fails for its own reasons (an issue it cannot read; not an outage, which is waited out) is tried `RETRACT_TRIES` (10) steps and then left to a person (`retracted.gaveUp`), and never stops the guard from reading main. The close of an issue is written down (`closing`) before it is made, so a try that stopped between the close and its comment still owes the comment and does not take the close for a person's; the label goes on before the comment. The first failure of a test is still rerun before any commit is blamed (above);
  this only covers a blame that was filed anyway (a rerun by a person, a driver on an older build).
- **The candidates** are the first-parent commits after the last green one up to the red one, with
  their subjects and files, read from the checkout (`QUEUE.conflicts.checkout`, fetched into
  `refs/centralu-guard`; the checkout's branches and work are not touched). No green commit known, or
  no checkout: the guard reports the red without a culprit.
- **What the failed jobs reach** (#2794): a candidate whose files none of the failed jobs runs for is not their culprit. The red
  commit's own `queue.guard.reachScript` (`.github/scripts/ci-changes.mjs --reach`, run in a process of its own on the
  candidates' files) answers it from build.yml's job groups (`JOB_GROUPS`: the `classify` output each job's `if:` asks), as the
  merge queue's batches already run only what their files reach (#2729); the host's tests on the remote's Node answer to
  `remote_node`, the files those tests import or read by a literal path. A job with no group (`verify` and its shards, the
  Windows and macOS tests, the `full tier` job) runs for any change, so any candidate reaches it. When no candidate reaches
  what failed, none is blamed: the issue (`Main is red at <sha>, not attributable to <shas>`) says so and nothing is reverted;
  the failed jobs were rerun once before (the first failure of a test is, above), and a failure hunted without that rerun
  (`repeats`) is filed the same. No script at the red commit, or no answer from it: every candidate can reach (as before).
- **The culprit**, in order: the only candidate (that reaches); else a **suspect by what it reaches**, the only candidate whose
  files reach the failed jobs; a suspect is **confirmed** before anything is done
  about it, with the full tier on the commit before it (must pass) and on it (must fail), and when
  either answers otherwise the hunt bisects what is left (`refuted` names the suspect); else
  **bisect**: the full tier (`tier: full`) on the middle candidate, on a branch `queue/bisect-<sha>`
  at that commit, halving the range by its outcome until the first red commit is next to the last
  green one (`nextStep`). A probe's branch is deleted once its run has spoken; a probe cancelled twice,
  or one whose run has not finished after 2 hours (`PROBE_MAX_MS`), ends the hunt without a culprit,
  and the issue says why.
- **Known culprits** (`guard.known`: each culprit found, with its revert's pull request, or none when it
  was not reverted) are never candidates again, and neither is a revert of one (by the pull request in
  its subject) (#1259 review). A commit that still **carries** a known culprit (landed after it, before
  its revert) is probed **without** it: a commit on it with the culprit's change taken out
  (`commitWithout`, the revert's own way, pushed to the probe's branch). When the red commit itself
  carries one, its own run proves nothing: the last candidate is probed without it first, and if that
  passes the red is the known culprit's (`explained`: nothing filed or said again).
- **One red at a time, none dropped**: a hunt under way goes on, and a newer red waits for it. Once it
  has ended, the newest red not yet looked into (`guard.hunted`) starts the next hunt, over the commits
  since the last green one without what is known. Main green during a hunt (a flake) ends it. The range
  starts at the last fully green commit, not at a revert: a revert that lands while another culprit is
  on main is red too, so the commits before it may still hold one.
- **Acting** (`actOnRed`): the culprit is **reverted** in a pull request (`revert: <its subject>`,
  branch `revert/<sha>`): the reverse of its change applied to the default branch's tip in a temporary
  index from the checkout (nothing in the checkout moves) and pushed. It is **queued at the front**
  (`front`), for the session that queued the culprit (owner, author and notice address of its merged
  item), and lands through the fast tier like any change. Nothing is reverted when
  the reverse no longer applies (later commits changed the same lines) or there is no checkout: then
  the issue says to fix or revert it by hand. Either way, an issue with the failure (the run, the
  failed jobs, the first failing line, the candidates, how the culprit was found and what the queue
  did), and a message to the session that queued the culprit (its merged item, by the commit it
  landed as, else by the pull request in the subject: posted into that session as its notices are,
  and seen by its watch command). Kind `main-red`. The hunt then ends `reverting` or `reported`.
- **Acting again is safe**: a `revert/<sha>` branch an earlier try pushed is used as it is, an open pull
  request from it is the revert (not a second one), and the issue filed for a red is kept (`guard.acting`)
  until the hunt records it, so a try that stopped half way files nothing twice.
- **The release** still needs a fully green commit: its CI gate reads main's own push run (always
  the full tier) on that exact commit, never a batch's quick run on it (`ciForRelease`; test
  "refuses to tag a commit whose only green run is a batch's quick run …").
- **Keeping running**: the board holds busy while main's newest run is going or a hunt is under way
  (`queueBusy`), so the guard sees the full run that follows a landing.
- `PROJECT_BOARD_QUEUE_GUARD` (`on`/`off`), `PROJECT_BOARD_QUEUE_GUARD_MS`, `PROJECT_BOARD_QUEUE_PROBE_MS`
  and `PROJECT_BOARD_QUEUE_MAX_MAIN_RUNS` are for tests only.
  Tests: `tooling/project-board-queue-guard.test.ts` ("the main guard …"), with a real git checkout and a
  fake `gh`.

### The integrator (#1259 step 3)

A change whose risk tier is **auto** (docs, fixture data, UI assets: `.centralu/tiers.json`) lands without
its session opening a pull request. The session pushes a branch made from main and hands it over with
**`integrate`** (`branch`, `title`, `why`, `notExercised`, `closes`, `whatChanged?`, `verified?`, `owner?`;
model only, in `queue-tools.mjs`; the judge in `queue-integrate.mjs`).

- **Main is not protected** (no branch protection, no rulesets, 2026-10-19), but the integrator never pushes
  to main: it lands through the queue's own path, so one engine lands every change (lease, driver, batches
  of the quick tier, conflicts, notices, the main guard and its reverts), and a protected main later changes
  nothing here.
- **The judge** (`judgeBranch`): never the session's word or checkout. Main and the branch are fetched from
  GitHub into the queue's checkout (`QUEUE.conflicts.checkout`, under `refs/centralu-integrate/<pid>-<random>`,
  removed again; the checkout's branches and work are not touched), and **main's own** `scripts/tier.mjs`
  (written to a temporary folder from main, run with `--base <main> --head <branch> --json`) judges what the
  branch adds since it left main, with main's `.centralu/tiers.json`; an answer whose rules did not come from
  main is not taken. A branch that rewrites the judge or the rules is judged by main's, which call those
  files deep. No checkout, no remote, no judge or rules on main, a judge that answers nothing, or anything
  else that keeps it from being judged: deep (`unjudged`), so refused.
- **Refused**, with nothing written: no maintain or admin (then `open_pr` and `mark_ready`), a fork's branch,
  the default branch, a title whose squash subject would be over 72 characters (#1222: before any batch), a
  description the template refuses (an `open_pr` dry run, `closes` as `open_pr` takes it), an open pull request taken as the
  record whose own Closes section closes nothing and gives no reason (#2449), a branch not on GitHub, a branch with nothing over
  main, and any tier but auto, with the files and rules that put it there and the normal path (`open_pr`
  after the review its tier asks for, then `queue_merge`).
- **The record is a draft until the squash** (#1259 review): GitHub refuses to merge a draft, and so does
  every version of this queue, so a board server started before this code (a session's,
  which can drive the queue for days) or a merge by hand cannot land a record it did not judge. This queue accepts
  a draft only for an item it marked `auto` (`decideBefore`, the batch's build, run and landing), and `land` readies
  it (`gh pr ready`) right before the squash, under the lease, turning it back into a draft when the squash does
  not happen, also when it throws (a rate limit, no network: `land` re-drafts, then rethrows); a poll that finds a record ready for review (a person, `mark_ready`, a driver stopped in between)
  turns it back first. Chosen over a capability flag on the lease: an older driver can take the lease after the
  hand-over, and a flag cannot stop what it does then.
- **Only through a batch**: an `auto` item's own run is CI's `changes` job alone (a draft), so `decideCi` never reads it as
  a gate: the item waits for a batch, which runs the quick tier on what lands, and needs attention (`batch`) when the
  queue cannot batch. `integrate` refuses where the queue has no batches or no two tiers of CI (`project.json`
  `queue.batch`, `ci.fullTier`), or no checkout or remote to judge in (`setup`).
- **An older board** polling the record says it is a draft and to mark it ready; `integrate`'s answer tells the session to
  leave it. If someone readies it anyway, the next poll here turns it back.
- **Labels only raise**: an open pull request taken as the record is refused when its highest `tier:<name>` label
  is above auto (`labelTier`).
- **A fetch that fails** while judging (no network, GitHub down) is refused with "integrate again", not as deep. A branch not on
  GitHub is told from one that could not be read by git's exit code (`git ls-remote --exit-code`, `remoteHas` in
  git.mjs: 2 is not there), never by the text a failed fetch printed, whose first line is not always git's error. A remote that lists neither the branch nor the default branch is not taken as "not there" (a reply with no refs reads as a failure of the moment). The reason of a `retry` carries which fetch it was (the default branch's or the branch's), git's exit code and the last lines of its stderr, and what `ls-remote` answered, so a failure that was read wrongly can be told from the log; `showFile` is one `git cat-file --batch` (a missing file answers null; a revision that is not there, an option in its place, or any other failure throws; a path with a line break goes by `rev-parse --verify` and `git show` instead, since `--batch` reads one name per line).
- **The record**: a pull request into the default branch the integrator opens itself with `open_pr`'s
  procedure (the template, the title and public-text rules; Situations checked and Usability `n/a`: no code
  runs in an auto change), its Verified carrying the integrator's Tier line, where and how it judged,
  and that it was handed over with `integrate`, labelled `tier:auto`. An open pull request from the branch is
  the record instead (handed over again after a fix; one stacked on another branch is refused).
  Chosen over a commit trailer and a board event: the main guard, its reverts, the release notes and
  `landedItem` read `(#N)`, and a trailer would need a second landing path beside the queue's.
- **Queued** for the session as `queue_merge` queues (`owner` and `author` both the given `owner`, its notice
  address), the item marked `auto` (`branch`, the `head` and `main` it judged, the Tier `line`, `at`); from
  there it is any item: kept on main, batched for the quick tier, squashed as "Title (#N)", its branch
  deleted, its news posted into the session.
- **Judged again by the queue** (`judgeHead`): on each new head a poll reads (`pollItem`, before its CI is
  read), kept on the item as `tierAt` (`head`, `main`, `tier`, `line`, `reason`), and once more inside `land`,
  right before the squash, against main as it is then (its rules may have moved since). Not auto → attention
  `tier`, once per head, to the session that handed it over: the files, and to take out what is not auto and
  push, or get its tier's review and `queue_merge` it. Such a head goes to no CI read and no batch; one stopped
  at landing ends its batch's landing as any refused merge does and keeps the judgment, so polls do not land it
  again, and gets no "Passed CI in queue/batch-N" status (`land`'s `beforeMerge` posts it once its checks
  passed). A head that **could not be judged** (a fetch that failed, the branch gone, no checkout, a fork's pull
  request) throws, so it counts as a failed poll: nothing lands meanwhile, it is tried again, and the session
  hears only after three in a row (`errorReason`); in a batch, three such failures end the batch.
  Queued with `queue_merge`, a record is an ordinary pull request again (`auto` and `tierAt` dropped).
- **Labels**: a `tier:<name>` label above auto (a person's, raised by hand) stops an integrated item on every poll
  and at the squash (`labelReason`; the queue reads labels with each pull request, `QUEUE_PR_FIELDS`).
- **Older drivers**: a watch command or app server started from a board older than this judges nothing, but it
  never lands a draft, and the record is one until this code squashes it (above), so it cannot land a record.
- Tests: `tooling/project-board-queue-integrate.test.ts` ("the integrator …"), with a real git checkout whose main
  carries this repository's judge and rules, and the fake `gh`.

## Which tool for which task (#957)

`help` (model only, read-only) answers a fixed table: which of this app's tools to use for a
repository task instead of `gh` or `git` by hand. It is a tool and not the server's instructions,
which every session would carry in its cached prompt (#512). The descriptions of the tools that
replace a `gh` command start "Instead of gh …", so a tool search for the command finds them.

## Public text, pull requests, commits and stacks (#386 step 2)

The rest of CONTRIBUTING.md as tools. The rules are pure functions in `rules.mjs`; their sources are
read from the repository on GitHub (the pull request template from the base branch, so a pull
request cannot change its own rules; `docs/commit-conventions.md` from the default branch; both kept
10 minutes; paths in `project.json` `rules`). Every tool checks everything before its first write
and refuses with every reason at once, sending nothing.

- **Public text an agent writes** (`comment`, `file_issue`, `close_issue`, `open_pr`, and commit messages): in English (letters of
  another script are refused outside code, `> ` quotes and addresses; Greek and shared letters such
  as µ pass; Latin-script languages are not told apart), no word from the private list, no
  attribution line (`Co-Authored-By:`, "Generated with").
- **The private word list** lives in the app's data folder (`private-words.json`, through
  `centralu.readJson`/`writeJson`), never in this folder or the repository (owner decision,
  2026-10-06). Matched whole, ignoring case, anywhere, code and addresses included ("Side Quest"
  also matches `side-quest` and `side_quest`). `private_words` reads it; `edit_private_words` and the
  screen's "Private words" dialog edit it.
- **`comment`** (agents only) is the one way this app posts a comment: English, no private word,
  no attribution line. The owner's own answers are not posted at all: the screen saves them on this
  computer and an agent records them in English (above, "Reading and answering in the view").
- **Agent reading and editing:** `read_discussion` reads a body and newest comments compactly;
  `edit_comment` only edits a comment owned by the `gh` login and uses the same public-text checks.
  A bare `#N` attributed next to another repository warns: write `owner/repo#N` before publishing.
- **`file_issue`** (`title`, `body`, `labels?`, `repo?`, `dryRun?`) files through `gh api … /issues`.
- **`close_issue`** (`item`, `comment`, `reason?`, `items?`, `dryRun?`; `close-tools.mjs`, the reading in `plan-items.mjs`, #2488):
  the one way agents close an issue. Umbrella issues closed by hand left planned items that no pull request built and no issue
  carried, and nobody owned them after. The items an issue plans are its task-list boxes, and, under a heading of work (proposal,
  to do, steps, fix, plan, changes, scope, pull requests, follow-ups, later, phases; not one of options to pick from, nor a bug's steps to reproduce), its numbered
  lines and the numbered rows of a table whose first column is `#`, Step, Unit, PR, Item or Phase. Elsewhere numbered lines are
  facts, causes, observations, a bug's steps or a plan's rules: counted everywhere, the last 200 issues closed as completed would
  have refused 45 of their fixes (9 under this rule, each a to-do or proposal a later pull request could have left half done).
  They are read in the issue's body only: an issue carries its own planned items, and a document it cites is not read (#2867).
  An item went somewhere when it is ticked, names an issue or pull request (`#N`, `owner/repo#N`, an address; not a file's anchor such as
  `x.md#13`) or says `dropped: <why>`, or when `items` gives it one of the last two by the number the refusal lists. Refused,
  with nothing sent, while one went nowhere, also when closing as not planned (an item is dropped with its own reason, or switching
  the reason would get past the rule), on an empty or non-English comment, on a pull request, or on a closed issue. The comment, posted before
  the close, lists every item and where it went, so a closed issue always carries its record; a close that fails after it leaves
  the issue open, and closing again posts the record a second time. The check is textual: it does not ask whether a `#N` is open,
  on the same subject or not the issue itself. Declares no risk: it always asks.
- **A pull request that closes such an issue** (#2488): GitHub closes an issue its merge names after a keyword, whatever the issue
  still plans. `queue_merge` (and `integrate`, for its record) refuses to queue a top that closes an open issue with an item gone
  nowhere, naming the items and the two ways out: account for them in the issue (this pull request's number for what it builds), or
  write `None: part of #N` and close the issue with `close_issue` later. The queue, not `open_pr`: it reads the description and the
  issue when the change is queued (both can be edited after `open_pr`), and every landing of this board is queued. Not checked: a
  description or an issue edited after it was queued, an issue linked by hand in GitHub's Development panel (GitHub closes it on
  merge too, and the description does not name it), and a merge by hand. An issue that cannot be read is a warning there, not a
  refusal; an outage fails the call as any read does.
- **`open_pr`** fills the template's `## ` headings from `why`, `whatChanged`, `verified`,
  `situationsChecked`, `usability`, `notExercised` or `sections` (any heading by name, any spelling), drops a
  heading left out (the template says so) and refuses a name the template does not have. **Planned, not built** (`plannedNotBuilt`,
  #2488) must be `None` (`None: <note>` and `Plan items left: none` too) or lines that each name the issue carrying an item (`#N`) or say
  `dropped: <why>`. Against a base whose template has no such heading yet (a stack on a branch cut before it), `plannedNotBuilt` is
  left out rather than refused; `integrate` takes `None` when none is given, as an auto-tier change rarely builds part of a plan. **Closes** is written from `closes`
  (#2449: #2448 wrote "2447" under Closes, GitHub links an issue only after a keyword, and the issue stayed open): the issue
  merging it closes, or a list of them (`2447`, `"#2448"`, `owner/repo#N`, an issue's URL), each written `Closes #N` on a line of its
  own, since GitHub links a keyword to the one reference after it (#2194); or `{ none: "<why>" }`, written `None: <why>` (a
  sweep, part of #N). What is not an issue (a pull request's URL included), no `closes`, an empty list or reason, a reason with a closing keyword in it, or a Closes given in `sections` is refused. A template with no Closes heading (another repository's) asks for none, and refuses a `closes` given as it refuses any heading it lacks. Opened into the default
  branch, it reads GitHub's `closingIssuesReferences` back and says what the merge closes, with a warning for an issue GitHub
  does not link (one it cannot see, or a pull request); a stacked one links nothing until its top lands (`queue_merge`). **Not
  exercised** must name something ("Nothing" is a real answer; empty, "N/A", "TBD" are not); a
  heading whose guidance says "keep the heading" (Situations checked, Usability) must not be empty. The title must pass
  the commit subject rules, since it becomes the squash subject; a title that will run past the
  length once ` (#N)` is added is a warning. `dryRun` answers the description without opening.
  When those rules pass, it runs the repository's `pnpm pre-pr` (`scripts/pre-pr.mjs`, or
  `rules.prePr` in project.json; #1181) in the checkout at `path` (default this app's), on the
  pushed head and the branches of the open pull requests under it, fetched under
  `refs/centralu-pre-pr/<one per call>/` and removed again (`pre-pr.mjs`); a ref it cannot remove
  is a warning naming it. The script that runs is **main's, as just fetched** (#1931), not the checkout's copy: the folder holding it is
  written from the fetched ref to a temporary folder of the call's own (through a temporary index, so the checkout's index and files are
  untouched) and removed with the refs, or named as left. A checkout out at an old commit ran its old script, and a check added since (lint) never ran, with nothing to say so. Main's, not the head's, so a pull request
  cannot loosen its own checks; when main has no such script the call says so and runs nothing (another failure to read it says what failed, and the call answers that it could not run). Only the script's folder is written out, with this app's folder beside it (`FOLDERS_SCRIPTS_IMPORT`: `scripts/pre-pr.mjs` checks commit messages with this app's `rules.mjs`, the one definition `commit_check` uses, #2906), and the script must not import outside of those; a script at the repository's root takes the whole tree. A board older than that writes `scripts/` alone; main's script then runs without the commit check and warns that it did not run. The folder is named for the call's process (`cc-board-pre-pr-<pid>-…`): a call killed outright leaves it, and the next call removes those of processes that have ended. Its findings refuse the pull request and nothing is sent; its warnings (a
  head behind main) do not, and go into Verified with the pass. `prePrExempt` leaves one check out
  (`commits`, `lint`, `tsc`, `orphans`, `deps`, `repo-guards`, `store-step`, `readers`, `revert`, `guards`) and `skipPrePr` all of them, each with a reason that goes into
  Verified. It runs outside `oneAtATime`, with progress every minute, since a stack takes minutes; a
  fork's branch cannot be fetched here and needs `skipPrePr`. Cancelled (`ctx.mcpReq.signal`) or
  past 30 minutes, the script's whole process tree is stopped (`taskkill /T` by its full path, or the
  process group; so is a tool the script limits itself, tsc, lint or vitest, with what it started: `scripts/run-limited.mjs`), its `--cleanup` removes the worktrees and their links, and nothing is opened; a
  call cancelled while waiting for its turn opens nothing either. It posts the `pre-pr` status on the head pre-pr passed on
  (or was skipped for), and `pre_pr` runs the same on a head pushed later (above, "pre-pr's status").
  With a `base` that is another open pull request's branch, it turns that one into a draft
  (`markDraft`, `gh pr ready --undo`) and says so: a stack's lower pull requests are drafts, and
  build.yml runs no CI for a draft (#1066). Refused, it is a warning, not a failure. One this
  machine's merge queue holds (its file: as itself, a stack's top, or a lower under a queued top, #2098) stays ready
  (#1673): the queue never merges a draft it did not make, so drafting it would stall it. The answer
  says so, and that the new one moves onto the default branch with `rebase_stack` once it landed.
  A title whose squash subject ("Title (#NNNN)", `longSubject`, queue.mjs, the helper `queue_merge` uses) is over 72 characters is
  refused with the same words, not warned: the queue refused #2090 and #2092 for it only after they were open (#2098).
  A batch that is dropped because a member was a draft for a while (`open_pr` made it a lower), on the head the batch tested, does
  not mark that member `batchless` or `alone` (queue-batch.mjs `runCi`): marked ready again with no push, it is batched again, not
  sent to its session as "full-tier" (#2098, 2026-11-07: #2094 under batch-487).
- **Images** (`images` on `open_pr` and `comment`, `[{ path, alt }]`; `images.mjs`, #2901): screenshots reach a pull request
  without a browser. GitHub's attachment upload has no public API, so they go through the git data API: a blob per file, one
  tree, one commit, and the ref `refs/pr-assets/<head>` (a fork's `owner:branch` as `owner/branch`, for `open_pr` and for a
  `comment` on its pull request alike; a comment on an issue `issue-<n>`), a ref and not a branch, so it stays out of the
  branch list. A second call for the same head makes a commit whose
  parent is the one before, so earlier links keep working; the refs are kept after the merge (the owner's, 2026-12-14: a few MB a
  pull request, against pictures that break in history). The links are `raw.githubusercontent.com/<repo>/<commit>/<file>`,
  pinned to the commit, a host the reader already shows. `open_pr` puts them at the end of What changed under **Screenshots**,
  `<name>-dark` and `<name>-light` side by side in a `Dark | Light` table, any other file one per paragraph (`imagesMarkdown`);
  `comment` at the end of the comment. At most 10 files, each an absolute path to a regular file, PNG or JPEG by its first
  bytes, 5 MB at most (the size read before the file), all checked before anything is sent and refused with the other
  problems at once: one wrong file stores nothing. `open_pr` stores them only once its checks and pre-pr pass, right before it
  opens (a `dryRun` shows the links with `not-stored-yet` for the commit); a pull request GitHub then refuses leaves that
  commit under the ref unused, and the next call builds on it. The paths are read on the machine the board runs on, as
  `path` is. Not handled: two boards storing for the same head at once (the second ref move is refused as no fast-forward,
  and that call fails), and a head named like a folder of another's (`feat` after `feat/x`), which git cannot hold as two
  refs: GitHub refuses the ref and the call says so. An alt text is checked as public text with the rest; a picture cannot be, so the
  pictures come from the e2e helper's mock and demo app (`e2e/fixtures/screenshots.ts`, CONTRIBUTING.md "Before opening a pull
  request"). Tests: `tooling/project-board-images.test.ts`.
- **`commit_check`** (`message` or `messages`, `repo?`): the subject (`<type>(<scope>)!?: <description>`,
  a type from the conventions' table, lowercase scope and description, no trailing period, the
  subject's length in characters), a blank second line, and the public text rules. Body lines past
  the wrap and a description that reports ("added", "fixes") are warnings, not refusals. Without the
  document, the usual Conventional Commits rules, and the answer says so.
- **`rebase_stack`** (`pr`, `lower?`, `path?`, `push?`; `stack.mjs`, `git.mjs`): after the pull
  request under `pr` was squash-merged. Reads both from GitHub and their commits from the remote
  fresh at the call (the 2026-10-05 mistake was a base read earlier, which a restack had replaced),
  replays only `pr`'s own commits (after the lower one's last head) onto its merge commit in a
  temporary worktree (hooks off), and confirms before anything is pushed that the change is the one
  CI tested: the same `git patch-id` of a zero-context diff (with context, a line the base changed
  next to the pull request's edit made a clean restack look different). It then says whether the
  tree is the tested tree, or which files differ and whether that is only what the base had. It
  refuses when the lower one is not merged, `pr` does not contain the lower one's last head (it was
  built on an older version), the replay conflicts (aborted), the branch moved since GitHub was
  read, or the checkout has no remote for the repository. Without `push` it only reports; with it
  it pushes with `--force-with-lease` on the head it read and moves the base. The person's checkout
  never changes: the worktree and the app's temporary refs are removed whatever happens. `lower`
  names the lower pull request when GitHub already moved `pr`'s base to main after deleting the
  merged branch. `path` defaults to the checkout this app is in. For every tool that takes `path`, it is a folder on the computer the app runs on,
  and one that is not there is refused before anything runs (`checkoutDir`, board.mjs; #2283: a session a hub started on another
  computer calls the hub's board, and its own worktree's path made git answer "git was not found"); left out, the app's own
  checkout serves, since the pushed branches are fetched from GitHub. When `pr` is a draft and no open
  pull request is based on its branch, it says to mark it ready: it is its stack's top now, and a
  draft runs no CI (#1066). It does not mark it itself: a draft may also be work in progress.
- Tests: `tooling/project-board-contribute.test.ts`, with a fake `gh` and real git repositories
  (a bare one standing for GitHub's).

## The release (#386 step 3)

docs/releasing.md as code: `release.mjs` holds the procedure, `versions.mjs` the version rules (pure),
`project.json` `release` the layout: where the version would be declared (`source`: a file, a pattern
whose first group is the version, a marker and a name, which tell a commit of the tag scheme from one that
still declares it; brand.ts here), `tagPrefix`, `branchPrefix`, the release `workflow`, its `rehearsalInputs`
and its `environment`. Releasing is the maintainer's act like merging: every step but the status refuses
first unless the login has maintain or admin. Owner decision (2026-10-06): the maintainer's agent drives it
end to end, approvals included, and every step shows on the screen.

No file carries the release version (#1501): the build stamps it from the tag, and there is no bump PR or
bump commit (the version-bump path of the brand scheme was removed, #1143). The next release is the next
prerelease after the newest tag (or `version`), cut from the newest commit of main since that tag whose own
push run of CI is fully green, the full tier included (or `commit`).

- **Read fresh at every call**: main's commit and the tags from the remote (`git fetch`/`ls-remote`
  under refs of the call's own, removed again), CI on main from GitHub, the release workflow's runs.
  `release_status` (read-only, agents and the screen's "Release" dialog) answers the phase
  (`ready-to-tag`, `tagged`, `publishing`, `waiting-approval`, `released`, `failed`), the release
  commit and how far behind main it is (#1350), CI on it, the checkout's state, the rehearsal or the release run, the jobs waiting for approval, what merged since
  the last tag (the release notes draft, without `chore(release)` commits) and the next step. It follows
  the newest tag until its release run has succeeded or its shim is on the registry, then the next
  release, or "nothing landed since".
- **Release CI sources (#633 review):** match GitHub Actions check-suite ids to runs of the
  configured CI workflow files and exact commit/event (main push). Release/rehearsal checks
  can have the same job names and never replace CI checks. Before every npm-publish approval,
  require only the tagged commit's own green CI; no PR fallback and no gate on later main commits.
  Cancelled builds name their run id and rerun command; a successful new attempt replaces the old
  cancellation. Status reports this publication gate.
- **The release commit (#1350, #1501):** the newest commit on main's first-parent history since the newest
  tag (of the newest 20, `CANDIDATE_LOOK`) whose **own push run** of CI is fully green with the full tier
  (a batch's quick run never counts), and under the tag scheme by `sourceScheme` (`versions.mjs`, from
  `release.source`'s `pattern`, `marker` and `name`): a commit whose source still declares the version, or
  declares it in a form neither reading understands, is passed over (named, it is refused). The release
  workflow's guard imports the same function and reads the same `release.source`, so the two never disagree
  about a commit. `commit` names another commit of that history. Everything the release reads is read at that
  commit: CI, the rehearsals (those on it, and those on its rehearsal branch, `branchPrefix` + the version, at
  a commit with its tree). What lands after it does not matter, and a rehearsal of main's head does not count.
  The notes run from the last tag to the release commit; what came after is listed as "Not in this release".
  `tag` and `rehearse` need a clean checkout, not one on main or at main (the tag is pushed by id). Off
  main's head `rehearse` pushes the commit to `branchPrefix` + the version (never moved: a branch there with
  another tree is refused) and dispatches the workflow on it; `tag` deletes that branch after the push when it
  is still at the release commit.
- **`release`** (`step`, `confirm?`, `path?`): each step checks everything first and refuses with every
  reason at once; without `confirm: true` it says what it would do and does nothing.
  - `rehearse`: the next version on the release commit, CI green on it, the newest tag released (its run
    succeeded or its shim is on the registry, which the guard would refuse otherwise); starts the workflow
    with `rehearsalInputs` (`dry_run=true`: builds and packs, publishes nothing, asks no approval) plus
    `version`, on main or, when main has moved past the release commit, on a branch at it. A rehearsal
    already running or passed for that version on that commit is not started again.
  - `tag` (`version?`, `commit?`, `skipRehearsal?`): a clean checkout, the release commit as above, the
    version after every tag and untagged (a release tag is never moved), and a successful rehearsal on that
    commit (or its rehearsal branch, same tree) whose run name is `rehearse <version>` (release.yml's
    `run-name`), unless `skipRehearsal: true`. The newest of those counts. Pushes an **annotated** tag whose
    message is the notes (their only record; `git mktag` in the object store, no local ref), by id, and
    answers the release run.
  - `approve` (`version?`, `comment?`): only the tag's release run (event push, head the tag, on the
    tag's commit), only the configured environment, only what GitHub says this login may approve
    (`current_user_can_approve`); otherwise it names the reviewers and the run's address. Says which
    jobs wait; the shim's approval is the last reversible moment (docs/releasing.md). The gate: the
    tagged commit's own CI green, and before the shim also every other job of the run succeeded and
    every package `release.registry.packages` names (but `release.registry.shim`) on the registry at
    the version with `gitHead` the tagged commit (`PROJECT_BOARD_NPM_REGISTRY` points the tests at a
    local one). `wait: true` with `confirm` (#1035) reads that gate every poll until it passes and
    approves at once, up to `waitMinutes` (default 45, at most 60), with progress; a gate that cannot
    pass by itself (failed CI or job, a package from other code, no permission) refuses at once, and a
    timeout approves nothing and says what it still waited for. A waiting call does not hold other
    board writes up (`serially` is skipped for it). The required set is the tagged commit's own
    workflow's (`readRequired` with `at`), and a required check missing after every build run on it
    completed refuses. A wait pins the version, tagged commit and run of its first read and refuses
    if any changes; no job listed as waiting is "not yet"; an aborted call never approves.
  - With duplicate tag runs, status chooses one waiting on the configured environment (otherwise the
    newest active run), names the duplicates, and offers `cancel_duplicate` only before publishing.
- The release workflow's guard (`scripts/release-guard.mjs`) holds a tag pushed by hand to the same rules.
- **Never run a `release` step against the real repository in a test**: the tests use a fake `gh`
  and push to a bare repository through `pushurl`.
- Tests: `tooling/project-board-release.test.ts`. Its fixture repositories are of the tag scheme, made
  here: brand.ts declares the last release of the brand scheme up to a chosen commit and imports the
  version after it (`switchAt`).

## Files

- `centralu.app.json` — the manifest. `id` is `project-board` and must stay equal to this folder's
  name. `home` is the tool Centralu calls to open the screen.
- `server.mjs` — the MCP server: it only registers the tools, from the families below, in `ORDER` (the
  order agents and the screen list them). A new tool goes in its family's `tools` and in `ORDER`.
- The tool families, each a `tools` table of `{ config, handler }`: `view-tools.mjs` (`show` and the
  screen's resource), `board-tools.mjs` (list_items, get_items, set_item_fields, add_item), `sweep-tools.mjs` (sweep_board),
  `reader-tools.mjs` (read_item, read_discussion), `decision-tools.mjs` (save_answer, list_owner_answers,
  mark_answer_recorded), `close-tools.mjs` (close_issue), `contribute-tools.mjs` (comment, edit_comment, file_issue,
  open_pr, pre_pr, commit_check, rebase_stack), `ci-tools.mjs` (ci_status,
  mark_ready, read_failed_job), `queue-tools.mjs` (queue_merge, integrate, merge_queue, unqueue), `help-tools.mjs` (help),
  `release-tools.mjs` (release_status, release), `words-tools.mjs` (private_words,
  edit_private_words).
- What the families share: `config.mjs` (project.json, read once at start), `board.mjs` (the cached
  board, an item's line in answers, `itemOf` for every reference), `threads.mjs` (the reader's cached
  threads), `reply.mjs` (answers and failures), `handlers.mjs` (`oneAtATime`, and `answering`,
  `forView` and `serially`, which every handler goes through).
- `github.mjs` — every call to GitHub, through `gh`. `project.json` — which project, and the CI settings.
- `ci.mjs` — the CI and merge decisions as pure functions (no gh, no IO).
- `known-failures.mjs` — the known intermittent failures issue's one reader (`readKnownFailures`: read and matched), for
  `ci_status` and for a local e2e run (`knownFailureQuotes`, which e2e/flaky-report.ts imports), so both set apart the same failures.
- `queue.mjs`, `queue-driver.mjs`, `bin/merge-queue.mjs` — the merge queue's decisions (pure), its file,
  lease and polls, and the watch command. `batch.mjs`, `queue-batch.mjs` — its batches: the rules
  (pure) and their steps on GitHub. `run-failure.mjs` — why a CI run failed, real or infrastructure
  (pure: the rerun policy). `queue-conflict.mjs` — the git work of a conflict. `queue-integrate.mjs` —
  the integrator's judge of a branch's tier, and the record's texts (#1259 step 3).
- `markdown.mjs` — GitHub Markdown to safe HTML for the reader, and the decision summary parser (pure).
- `statuses.mjs` — the Status moves that follow the work, and the sweep's plan (#2899).
- `rules.mjs` — the rules for public text, commit messages and the pull request template (pure).
- `plan-items.mjs`, `close-tools.mjs` — the items an issue's body plans (pure), and `close_issue` with the check `queue_merge` makes of what a pull request closes (#2488).
- `answers.mjs` — the owner's saved answers: save, delete, mark recorded (pure; decision-tools.mjs keeps them in the data folder).
- `stand-in.mjs` — whether the full run a skipped run names stands for a tree (`standIn`), for the queue and the release (#3034).
- `dispatch.mjs` — the one way the queue starts CI on a branch (`dispatchOn`, `branchShows`), and the runs that came of it on another commit (`strayRuns`, `cancelStray`) (#2201).
- `read-back.mjs` — `readBack`: what GitHub shows after a write whose answer was lost.
- `stack.mjs`, `git.mjs` — rebase_stack's procedure (the queue runs it too, for a stack top), and local git through `runProgram`.
- `system.mjs` — the app's one door for starting programs (`runProgram`, `stopTree`: gh, git, Node, the conflict commands, pre-pr's script).
  No other module imports `node:child_process` (#1599, docs/architecture.md §2): lint refuses it (`local/os-imports`,
  `REPO_APP_DOORS` in tooling/os-layer.js). Tests only: `PROJECT_BOARD_FAKE_PROGRAMS` names a module whose exports,
  named for programs, answer them in this process (`tooling/fake-gh.test-helpers.ts` `inProcess`, run by
  `tooling/fake-gh-in-process.mjs`: the call's input as the script's stdin, and a `process` that has only what it lists);
  `tooling/project-board-system.test.ts` starts the real ones and holds the two to the same answers.
- `clock.mjs` — the app's one clock: `now` for every time the app reads or writes (a stepped test moves it), `systemNow`
  for the lease between processes. Lint refuses `Date.now()` and `new Date()` anywhere else in the app, also `Date` kept under another name and `globalThis.Date` (eslint.config.js).
- `opened.mjs` — which session opened each pull request (`open_pr`'s note, `opened-prs.json`), read by the queue (#1509 item 4).
- `pre-pr.mjs` — open_pr's and pre_pr's run of the repository's `scripts/pre-pr.mjs` (main's copy, as fetched for the call) on the pushed branches, and the `pre-pr` status's one definition.
- `release.mjs`, `versions.mjs` — the release procedure, and the version rules (pure).
- `cache.mjs`, `util.mjs` — the short cache the board and the threads share, and small helpers
  (`sleep`, `mapLimit`, `short`, `plural`) the modules share (pure).
- `ui/index.html` — the screen. Change it. It is read on every open, so edits show without a restart.
- `runtime/` — **generated by Centralu. Never edit, format, move, or read it in full.** It is replaced
  when Centralu updates. Everything you need is imported from `./runtime/centralu-app-runtime.mjs`:
  `McpServer`, `serveStdio`, `z` (zod), `centralu`, `inputRequired`, `acceptedContent`.

## Rules

1. **No installs.** No `npm install`, no `package.json`, no imports other than Node built-ins
   (`node:*`) and the runtime. The app must start with `node server.mjs` alone.
2. **Tool names** use letters, digits, `_` or `-`. **Never `__`** (two underscores separate names
   in agent sessions; Centralu drops such tools).
3. **Register tools with `centralu.tool(server, name, config, handler)`** (same arguments as
   `server.registerTool`). The handler then knows which call it is serving, which
   `centralu.agent()` needs.
4. **Annotate every tool**: `annotations: { readOnlyHint: true }` if it only reads,
   `readOnlyHint: false` if it changes anything. Read-only tools run without asking the person;
   the others follow the session's approval setting. The same hint decides refreshes: every call to
   a tool that is not `readOnlyHint: true` tells this app's open screens to read again (rule 8). A
   read tool left unannotated costs a refresh cycle each time it is called, and screens that re-read
   with it keep refreshing each other.
   A write may also declare its risk in `_meta`, so the person is not asked for every call (packages/agent-host/app-template/AGENTS.md
   "Asking, results, secrets and long calls"): `'centralu/risk': 'local'` for bookkeeping in this app's own
   data (with `destructiveHint: false`), `'routine'` for an ordinary write of this project's own pull
   requests, issues and queue (no card in a trusted project's own app under `ask`), and
   `'centralu/askWhen': { push: true, path: '*' }` to ask for a call where any named argument holds that value
   (`'*'`: is set at all), and `'centralu/askUnless'` to ask unless one does. This app declares `ack`, `unqueue`
   and `mark_answer_recorded` local, and `comment`, `file_issue`, `set_item_fields`, `add_item`, `sweep_board`, `mark_ready`,
   `open_pr`, `pre_pr` and `rebase_stack` routine. `rebase_stack` asks when `path` names a checkout of the caller's choosing
   (its git would run there) or when `push` is true. `open_pr` and `pre_pr` ask unless `skipPrePr` is given (or `dryRun`):
   `pnpm pre-pr` runs the tests and the vitest config of the head the session pushed, outside any sandbox, and also
   when `path` is set. `queue_merge`, `integrate`, `close_issue`, `edit_comment`, `release` and
   `edit_private_words` declare nothing and always ask. The merges, so a card stays the check on "never merge your
   own pull request" (the owner's call, 2026-10-24); `edit_comment`, because every comment is under the one gh
   login and the owner's cannot be told from the session's; the word list, so a session refused for a private
   word cannot remove it unasked and post again. A new write declares nothing until its risk is judged.
5. **Visibility**: by default a tool is visible to agents and to the screen. A tool only the screen
   should call gets `_meta: { ui: { visibility: ['app'] } }`; one only agents should call gets
   `['model']`.
6. **A tool with a screen** gets `_meta: { ui: { resourceUri: 'ui://project-board/…' } }`, and the
   resource is registered with `centralu.uiResource(server, name, uri, new URL('./ui/…', import.meta.url))`.
   The `home` tool must have one and must be visible to the screen.
7. **State lives in the server, never in the screen.** Keep it in memory and save it in the data
   folder with `await centralu.readJson(file, fallback)` / `await centralu.writeJson(file, value)`
   (or any file under `centralu.dataDir`). **Never write files into this folder** — a project app's
   folder is committed to git and shared with the team. The screen may not use browser storage
   (it runs in an isolated frame).
8. **The screen re-reads, it does not remember.** When anyone calls one of this app's tools that
   is not `readOnlyHint: true`, Centralu sends open screens `centralu/notifications/changed` (the
   screen that made the call does not get it: it already has the answer); the template's screen
   then calls `show` again. Keep that handler, and keep `show` read-only.
9. **stdout is the MCP channel.** `console.log` is redirected to stderr for you; never write to
   `process.stdout` yourself. stderr is shown to the person when the app fails.
10. **Asking the agent**: inside a tool handler, `await centralu.agent('prompt', { schema, tool })`
    asks the agent of the person using Centralu. Each call runs in a new session under this app
    (the person can read it) and returns the agent's final answer: text, or with `schema` (a JSON
    Schema whose top level is an object) JSON of that shape, checked by Centralu. That session runs
    under `auto`, but never above the lowest approval setting among the sessions calling into the
    app. It runs under `ask` when nothing says who asked: no call is open, the calling session is
    gone, or the chain of calls can no longer be followed. Under `ask` the agent runs with the
    person's own permission settings for that tool, which may let a file write or command run without
    asking, so ask the agent for an answer and do the writing in your own tool code. Declare `"uses": { "agent": true }` in the manifest for the person's
    default agent, or a list such as `["codex"]` to pick one with `tool`. The prompt reaches the
    agent marked as written by this app, not by the person, so say plainly what you need. A run
    takes seconds to minutes; the helper keeps the call alive while it waits. An app runs one agent
    at a time and at most 5 a minute: put a batch of work into one prompt instead of a loop.
11. **Calling another app**: inside a tool handler, `await centralu.callApp('other-app', 'tool', args)`
    calls a tool of another app and returns its answer (JSON if the tool returns structured
    content, else text). Declare the app in `"uses": { "apps": ["other-app"] }`. Only tools open to
    agents (visibility `model`) can be called. An app reaches its own project's app of that id first.
    A chain of apps calling apps stops at 3 calls deep, and an app tool already in the chain cannot
    be called again from inside it.
12. **Reading Centralu's data**: inside a tool handler, `await centralu.host('sessions.list')` or
    `await centralu.host('git.status')` returns JSON. These two names are the whole list; declare
    each one you use in `"uses": { "host": [...] }`. `sessions.list` gives this project's sessions
    (the names shown in the sidebar and their states, never the conversations); `git.status` gives this project's branch and changed
    files (project apps only).

All three throw an error that says what Centralu answered. What the manifest declares in `uses` runs
with no question: the person trusted the app with it. A call to another app's tool is decided as the
session that started the chain decides its own: under `ask` a tool that changes something waits on a card
in that session (up to 5 minutes). A refusal comes back as that error:
show it plainly instead of retrying.

## The screen's look

- **Everything comes from Centralu's theme** (packages/agent-host/app-template/AGENTS.md "The screen's look"): colours, sizes, line heights,
  fonts, weights, radii and the border width are MCP Apps variables, applied on `<html>` by
  `applyTheme`. Their fallbacks (Centralu's dark values) are in the `:root` block at the top of the
  stylesheet and nowhere else; every rule reads those names. Spacing stays literal.
- **Narrow first** (packages/agent-host/app-template/AGENTS.md "Narrow first"): under 520px the columns stack, the decision column first,
  and the board scrolls as one page, with a row of status tabs above it that jump to a section and
  mark the one in view (`renderTabs`, `markTab`). Keep that working when you change the layout.

## Checking your work

- Call Centralu's **`check`** tool after changes. It validates the manifest, starts the app, lists
  its tools for real, reads every screen the tools point to, and reports problems (tool names,
  visibility, missing annotations, a `home` without a screen) with the app's stderr.
- Centralu restarts the app once at the end of your turn if this folder changed; calls in progress
  finish first. Agents in other sessions see changed tools from their next turn (Claude) or next
  thread (Codex).
- Errors in `server.mjs` and the modules it imports are printed with file and line. A failure inside
  `runtime/` is almost always a wrong argument from them — look at the first frame outside `runtime/`.
