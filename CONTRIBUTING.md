# Contributing

Centralu is MIT ([LICENSE](LICENSE)). Issues and pull requests are both welcome.

## Open an issue first

For something small — a typo, an obvious bug — open the PR directly. For anything else,
**open an issue first.** A single screen in Centralu has several decisions tangled
together (the approval flow, session state, the notification policy), and discovering
after the code is written that it went the wrong way costs us both.

When reporting a bug, attach `~/.centralu/host.log`. The startup banner has the build
commit in it, so which build you were on is never in question.

There are four issue templates: a bug, a design decision that needs settling before code
exists, an idea, and a UI/UX problem with something already on screen. Most issues here turn
out to be design decisions. Neither has to fit:
the blank option stays open, because a half-formed observation is still worth writing down.

The pull request template has one field that is easy to skip and worth filling in anyway:
**Not exercised.** Say which surfaces your change touches that you did not actually run —
the packaged `.app`, another platform, a live model session. A reviewer reads that first,
because it is the only part of a PR that says where to go looking themselves.

When you have pushed changes that answer a review, **leave a comment on the pull request
saying so.** Comments reach the maintainer straight away; new commits on their own do not
announce anything, and GitHub may not let you re-request a review from a fork.

## How issues and decisions are tracked

So you do not have to guess how this repository works:

- **Issues** live on this repository's GitHub Issues, in English, opened from one of the
  templates or blank. Open the issue first and wait for a direction before a large pull
  request; a small fix can go straight to a pull request.
- **Status** is tracked by the maintainer on a private GitHub Project (Status: Needs decision,
  Ready, In progress, In review, On hold, Done; plus Priority and Area). Contributors do not see
  it; anything that matters for you is said on the issue.
- **Labels** are applied by the maintainer (GitHub does not let contributors label). The ones
  in use:

  | Label | Means |
  |---|---|
  | `bug` | Something behaves differently than it should |
  | `enhancement` | Something new, or a change to how something works |
  | `ui` | About the screen and interaction |
  | `structural` | Needs a design change, not a local fix |
  | `needs-measurement` | Not a fact yet: has to be measured before deciding |
  | `first-run` | Blocks someone's first run |
  | `docs` / `documentation` | Documentation |
  | `accessibility` | A barrier for people with disabilities |
  | `good first issue`, `help wanted`, `question`, `duplicate`, `invalid`, `wontfix` | GitHub's usual meanings |

- **Decisions** are recorded where people will look for them: on the issue, as a comment that
  starts with **"Decision (owner, YYYY-MM-DD)"**; a decision that sets a rule goes into its rule
  document or a test in the same PR. A larger design is settled on its issue before code. There is
  no separate decision-record folder.
- **Release readiness** is tracked on the 1.0 checklist (#364); known intermittent CI failures
  are collected on #368.

## Getting it running

```bash
pnpm install

# browser dev — one shell so the per-launch token is shared without printing it
CC_HOST_TOKEN="$(node -e 'console.log(require("node:crypto").randomBytes(16).toString("hex"))')" || exit 1
[ -n "$CC_HOST_TOKEN" ] || exit 1
CC_HOST_TOKEN="$CC_HOST_TOKEN" pnpm host --port 5175 >/dev/null &
HOST_PID=$!
trap 'kill "$HOST_PID" 2>/dev/null || true' EXIT

VITE_HOST_TOKEN="$CC_HOST_TOKEN" pnpm dev   # http://127.0.0.1:5174
```

### Looking at the UI without a host

Two query strings, and `demo` implies `mock`:

| URL | What you get |
|---|---|
| `?mock=1` | The mock platform, **empty**. No projects, no sessions; nothing answers. This is the door E2E drives. |
| `?demo` | The same mock with a scene already in it: two projects, four sessions in different states (working, waiting on approval, asking a question, done), a conversation with tool cards and a plan, git changes and history, weekly usage. Send a message and a scripted reply streams back. |
| `?demo=grid` | The scene, opened in the grid with four panels — one of them working, so it wears the answering look. |

The scene is re-seeded on every load, so an edit that reloads the page does not cost you
the setup. Ids are stable across reloads (`mock-session-1`, …), which is why the layout
you arrange by hand survives one.

Nothing in the scene is special-cased in the UI: it is built through the same ports
Centralu calls and the same events the host sends, so a screen that looks right here is not
being propped up by the demo.

The token comes from Node rather than `openssl` because Node is already required here and
`openssl` is not. The two `|| exit 1` guards matter more than they look: an empty
`CC_HOST_TOKEN` does not stop the host, it makes the host invent a random one, and the only
place that token is ever printed is the handshake the line above sends to `/dev/null`. The
result would be a host running on a secret nobody knows and a browser reporting "Host token
is required", which names the wrong cause. The guards stop the shell at the generator
instead. They are two lines rather than one because a failed command substitution and an
empty-but-successful one are different failures: `node` missing gives the first, a `node`
that prints nothing gives the second. A token that is only whitespace is refused by the
host itself, so that one does not need a guard here.

Do not use a fixed token such as `dev-token`, and do not paste real launch tokens into
issues, logs, screenshots, or test artifacts. The command above discards the host's
stdout handshake because it contains the token; diagnostic stderr stays visible. If you change the host port, pass the same
explicit URL to the UI with `VITE_HOST_URL=ws://127.0.0.1:<port>`.

### The browser UI against the Centralu app already running

To work on the UI while looking at real sessions, run the browser UI against the host of the
app that is open on this machine, with one command and no host of your own. Run it from a session of
that app, or ask one to:

```bash
pnpm dev:live             # http://127.0.0.1:5173/
PORT=5174 pnpm dev:live   # the other origin the host accepts
```

It takes the host's address and the credential of the session it runs in (`CC_HOST_URL`,
`CC_HOST_CREDENTIAL`) and starts Vite for `apps/web` with them set for that Vite only
(`VITE_HOST_URL`, `VITE_HOST_TOKEN`). It never prints the credential. Open the address it prints
with `127.0.0.1`, not `localhost`: the host accepts browser connections only from
`http://127.0.0.1:5173` and `:5174`, so the port is strict and a taken port is an error, not a
move to another one. Every host start makes its own token, so run it again after a host restart, an
update, or when Centralu was fully quit and opened again.
It says in one line when it does not run inside a Centralu session and when the port is taken.
Outside a session, use the shell recipe above.

The credential has the limited one's rights (#1405): the page reads everything and does the everyday
things, but deleting for good, trusting, installing and answering Centralu's own cards are for
its own window. Such a click raises a card in that window, or is refused. A loopback port is
not per user: on a machine with other users, any of them can read the credential from the page
and every conversation with it, so use this on a single-user machine only. See
[security rules](docs/security.md#local-transport).

For the real app rather than the browser:

```bash
pnpm app:dev      # ← the normal one. Save a UI file and it is on screen (HMR)
pnpm app          # build and open the release app (~60s incremental)
pnpm app:open     # open an already-built app
```

### How a change reaches the running app

Which of those you need depends on what you touched, and getting it wrong looks like
your change silently not working.

| Changed | Reaches the app by |
|---|---|
| `packages/ui`, `packages/platform` | saving, under `app:dev` (HMR) |
| `packages/agent-host`, `packages/protocol`, `packages/common` | restarting the app — the host is not watched (the screen takes `packages/common` live) |
| `apps/desktop/src-tauri` (Rust) | recompiling, then restarting itself |
| anything touching PATH, the bundle, or native modules | `pnpm app` — those only reproduce in the packaged app |

## What has to pass before you send it

```bash
pnpm verify      # lint + dependency rules + types + unit/integration tests
pnpm e2e         # Playwright scenarios
```

CI runs in two tiers ([docs/releasing.md](docs/releasing.md#what-ci-does)). A pull request runs
the **quick tier**: `pnpm verify` on Linux and the unit tests on Windows. Everything else (the UI
scenarios in both engines, the bundles, the keeper, the host's tests on the remotes' Node) is the
**full tier**, which runs on main. A change lands after the **fast tier**
(#1259, the owner's decision of 2026-10-19): the merge queue (`queue_merge`) lands a pull request
through a batch built on main that runs the quick tier on what lands, a batch of one included, and
the e2e shards of both browsers too when the batch holds a change to the screen (#1538, the owner's
decision of 2026-10-26: `screenFiles` in `.github/scripts/ci-changes.mjs`); the full tier then runs on
main, after it landed. So, unless your change reaches the screen, nothing has run the UI scenarios, the
bundles or the keeper on it before it is on main: run `pnpm verify` locally anyway, all of it, before
you push, and `pnpm e2e` for anything the UI shows. Runs on main are never cancelled by a newer push, and the queue holds landing while
too many of them are unfinished. When main's full run fails, the board's main guard finds the commit
that broke it among those since main was last fully green (after rerunning once a job that failed in the runner's own setup, a browser install say, and
only if it fails again inside the test steps; an infrastructure failure is reported and never reverted), leaving out what it already reverted and
the reverts (the only one, or by running the full tier on candidates: a suspect by the failed job's
paths is confirmed that way too), reverts it in a pull request queued at the front of the merge queue,
files an issue with the failure and tells the session that queued it: fix it
on a new branch and queue it again. A release still needs a fully green commit of main. To run the
full tier on your branch before queueing it (UI work, a change to the keeper or the bundles):

```bash
gh workflow run build.yml --ref <your-branch>   # every job, on the branch's head; its checks show on the PR
```

**An auto-tier change lands without a pull request of yours** (#1259 step 3). When everything
your branch changes is auto ([below](#review-before-you-say-done): documents and images, fixture
data, UI icons and fonts, only the kinds the auto rules list), push the branch, made from main, and hand it over with the board's `integrate` (the branch,
the title, which becomes the squash subject, Why and Not exercised) instead of `open_pr` and
`queue_merge`. The integrator judges the tier itself, with main's `pnpm tier` and rules on GitHub's
copy of your branch, and refuses anything that is not auto, naming the files: then open a pull
request as usual. Auto, it opens the pull request itself as the record (labelled `tier:auto`, and a
draft until the queue squashes it, so nothing else can merge it: leave it a draft, even if an older
board's message says to mark it ready) and queues it for your session; it lands after the fast tier like any queued change, and the queue's
news (landed, a conflict, a failure, a later push that is no longer auto, a `tier:<name>` label above
auto) comes to your session. One branch per change: no stack. Push a fix to the same branch and call
`integrate` again; to land it as a pull request of its tier instead, `unqueue` it, mark it ready and
`queue_merge` it.

**A red run in the queue**: the queue reruns only what failed for the infrastructure's sake (a run
cancelled with no failed job, a job that hit its timeout, a lost runner, a job on the board mini app's
`queue.flakyJobs`). A test or build failure, also in a full run CI cancelled after `verify` failed
(fail fast), comes back to the queuing session at once, naming the job and its first failure line:
fix it and push; the queue takes the new head.

**A conflict with main in the queue** (#1182): the queue merges main into your branch itself. When
only files a command regenerates conflict (the lockfile, the schema doc, the migration goldens,
Tauri's generated permissions: `queue.conflicts` in the board mini app's `project.json`), it regenerates
them and pushes the merge, which runs CI again. Anything else, the UX baseline and store migration
steps always, comes back to the session that opened the pull request (`queue_merge` `author`) as
"merge main and push again; conflicted files: …". Merge main and push; the fixed pull request goes
to the front of the queue. A pull request stacked on one the queue just landed as a squash is
rebased onto main without that one's commits instead (`git rebase --onto`, pushed with
`--force-with-lease`); only when that rebase conflicts does it come back to you, saying how.

**A stack's lower pull requests are drafts** (#1066). The merge queue lands a stack through its top
(`queue_merge` with `lowers`), on the top's run and its batch, which test the whole stack; a lower's
own run only waits in line for runners. A draft runs no CI but the `changes` job. So open every
pull request of a stack but the top as a draft, bottom first as usual:

```bash
gh pr create --draft --base main --head part-1        # a lower
gh pr create --draft --base part-1 --head part-2      # a lower
gh pr create --base part-2 --head part-3              # the top: CI runs here
```

Stacking onto a pull request that is open and ready already, turn it into a draft
(`gh pr ready <n> --undo`); the board's `open_pr` does that by itself. When the top is closed and
a lower becomes the top, mark it ready (`gh pr ready <n>`): that starts its CI. The board's
`rebase_stack` says when the pull request it restacked is such a draft.

CI's full tier also runs the keeper's end-to-end scripts on macOS, the parts that need no model and
no network (`scripts/keeper-*integration.mjs`, the `keeper e2e` job).

CI's full tier runs the whole Playwright suite **in both engines the desktop app is**: WebKit (WKWebView on
macOS, WebKitGTK on Linux) and Chromium (WebView2 on Windows), each split across parallel shards
(the `e2e (webkit i/n)` and `e2e (chromium i/n)` jobs). Locally `pnpm e2e` runs in Chromium, plus
the `-webkit.spec.ts` twins in WebKit (on Windows in Chromium alone, leaving grid-ring.spec.ts to CI too: Playwright's WebKit there keeps only the
text types of a drag, so every scenario that drags fails in it, #2022); `E2E_BROWSER=webkit pnpm e2e` or `E2E_BROWSER=chromium pnpm
e2e` runs it the way one CI engine does. When a shard fails, the `e2e report` job uploads
one HTML report per engine (`e2e-report/<engine>/`), with traces of the failed tests (`pnpm exec playwright show-report
<folder>` after unzipping it). A twin repeats its base spec in WebKit and adds nothing, since CI
leaves it out (`tooling/e2e-webkit-twins.test.ts` checks this): a scenario that only means
something in WebKit goes in the shared fixture and skips itself in other engines.

`CI=1 pnpm e2e --affected` runs the specs a branch changed under one lock (#2373), in the engines the config says a run
is in (its `metadata.e2eBrowser`): for `pnpm e2e` the one `E2E_BROWSER` names, else Chromium alone on Windows (WebKit
there fails the scenarios that drag, #2022, above), else Chromium and then WebKit; for `pnpm ux --affected` its one
engine. Each engine keeps its results in `test-results/<engine>` beside the config. A spec is picked when it, or a file
it imports through the repository's own files at any depth (its fixture, a helper, a package's source), differs from where
the branch left main, uncommitted and untracked files included. Not followed: a file read without an import (a JSON
fixture), an imported asset (a `.png`), a module loaded through `createRequire`, and an `import()` of a path built at run
time. Each engine runs the picked specs Playwright lists for it, so a `-webkit.spec.ts` twin is left out as in any
one-engine run. A change that reaches the config or a file it imports or names (its setup and teardown, its reporters, the
web server script its commands name; read from the config itself) runs every spec. A file the config names other than
by a path starting `./` or `../` (one it builds with `join`, or one quoted inside a command) is not followed. Only a few specs import the window's or
the host's code (the theme, for one), so most changes to the UI pick no spec; the run then says so and, when the change
reaches the screen by CI's definition (`screenFiles`), asks for the specs near it by name (`CI=1 pnpm e2e <filter>`).
`--affected` takes no filter of its own: one given with it widens the run. Any local run with failures also says which
of them the known intermittent failures issue lists (#368, the board's project.json `ci.knownFailuresIssue`), read and
matched by the board as `ci_status` reads and matches it (its body and comments), each with the quote it matched, and
whether the issue is closed; they are still failures. When the issue cannot be read the run says "known-failures list
unavailable", with why, and sets nothing apart.

Inside Codex's macOS seatbelt sandbox, run local `pnpm e2e`, `pnpm ux` and `pnpm perf` with
`E2E_BROWSER=chromium` only and leave WebKit to CI. Unset `STYLE_SNAPSHOT_BROWSER=webkit`
if present: that override selects WebKit even in a Chromium run. The perf specs respect
`E2E_BROWSER=chromium`; their default remains WebKit. macOS strips `DYLD_*` from sandboxed
launches, so Playwright's WebKit loads the
system framework and crashes with a dialog. The runner refuses WebKit and mixed runs before
launching a browser when `CODEX_SANDBOX=seatbelt` on macOS; the UX config checks at load time,
before starting its server. `CI=1` does not bypass either check. This repository's `AGENTS.md`
carries the local runner instructions; Centralu's child frame stays independent of the repository.

**A change to how a task is done is measured in operations.** `pnpm ux` runs the core tasks
(`e2e/ux/*.task.ts`) and prices each in keyboard and mouse operations with the Keystroke-Level
Model; CI's `ux tasks` job fails when a task goes over its budget. A new feature a person does
often gets a task, by the keyboard and by the mouse where both exist; a change that makes a task
cost more raises its budget in the same pull request and says why. How to write one, read the
numbers and what a pull request's **Usability** field holds: [docs/usability.md](docs/usability.md).

**Centralu's JS is compared with main's, and held under a ceiling** (#1181). `tooling/styles.test.ts`
builds the release bundle, and CI's `verify` job compares it with the size main's newest push run
recorded (or measures main when no run has a record): a change may add 30 KB without saying
anything, and the whole may not pass the ceiling in `tooling/bundle-budget.mjs`, however small
each step. Over either, find out what grew first; if the growth is meant, add a file of its own,
`tooling/bundle-growth/<your-branch>.json`, `{ "bytes": <n>, "reason": "<what grew and why>" }`, in
the same pull request (the test's message gives the number). It counts once against main, until
main's record lists it, and raises the ceiling for good, so CI fails new declarations that add more
than the change grew, rounded up to whole KB. In CI a missing or unreadable record of
main fails the test with the reason; rerun once main's record exists. A local run checks the ceiling
only, and says it did not compare with main; `pnpm pre-pr` runs it too (`tooling/guards.ts`), so the
number shows before the merge queue. A new declaration is light (`.centralu/tiers.json`
"bundle-growth"), so it leaves a UI change's tier as it was; editing or deleting one is deep.

**Lint reads types, and what predates that only shrinks** (#1339). `pnpm lint` runs typescript-eslint's
type-aware rules on everything the root `tsconfig.json` compiles: no `any` flowing on from `JSON.parse`
or a catch, no assertion that narrows (`as T` from `unknown`, `x!`) in shipped code, no promise left
floating. Data from outside the process goes through a zod schema or a narrowing guard, and a caught
value's text through `errorMessage(e)` from `@cc/protocol`, not `(e as Error).message`. The findings that
were there when these rules came in are listed in `tooling/lint-allowlist/`, one list per package, a
sorted line per file and rule with the number of findings it may hold. A new finding fails, in a listed
file as anywhere else: fix it, do not list it. A file holding fewer than its line passes, and so does a
line for a file that is gone: a change that only fixes things need not touch a list, and two that fix one
finding each in the same file do not fail together. `pnpm lint:tighten` lowers such lines (run it when you
fix listed findings), and a weekly job (`.github/workflows/lint-tighten.yml`) opens a pull request with
whatever is left. A count moves only with a file git sees renamed: rename a file (with `git mv`, or `git add` the
move) and run `pnpm lint:tighten`, which moves its lines to the new path and says so. A file added at a path
main still has a stale line for holds nothing. Code moved into another file is a
new finding there, and a count freed in one file is not credit for another. `tooling/type-aware-lint.test.ts`
compares the lists with main's at the merge base (a push to main with its parent) and refuses any line that
is new or higher than main's but a renamed file's own (CI's `verify` fetches main's history for it and fails
without it; elsewhere, without one, the test says it did not compare).
No comment configures a rule in either pass (`noInlineConfig`, #2866): an exception is a block of eslint.config.js whose `name`
says why, or a line of `tooling/guard-exceptions.js`. The guard pass (below) counts the type assertions
(`as T`, safe ones too) in each package's shipped code, and `pnpm lint` fails over `ASSERTIONS` in `tooling/lint-allowlist.ts`: what the package holds, with no room, so one
more fails. A change that removes some runs `pnpm lint:tighten`, which lowers the numbers; one that needs another removes one
or checks the value instead. `tooling/type-aware-lint.test.ts` refuses a number above main's. `eslint` run by itself, and an editor, do not read the lists and show the old findings too. The
lint runs on two threads (`pnpm lint` on one under 12 GB of memory, which two programs crowd) and without `--cache`: each
thread builds the whole program (six took 13.6 GB), and ESLint's cache keys a file on its own content while a type-aware finding can come from a type
another file changed.

**A guard over the source is a lint rule in a pass of its own** (#1602, #1606). What used to be a unit test
that read every source file of a folder (no hand-split paths, hidden children, one place that starts git,
the type scale, no data folder written by hand in a test) is a `guard/*`, `test-env/*` or `test-limits/*`
rule (`tooling/eslint-guards.js`), which `pnpm lint` runs after the main pass in a configuration of its own
(`tooling/eslint-guard-pass.js`) that reads no comment as configuration: no `eslint-disable`, no
`/* eslint rule: off */`, in any file, can turn one off, and a rule cannot switch itself off. `eslint` run by
itself, and an editor, do not run it. What a rule lets through is a line of `tooling/guard-exceptions.js`
(or the rule's own `EXCEPTIONS`) with its reason and the count it may hold, per kind of finding; a count
that is too high or too low fails, and `tooling/guards-checks.test.ts` caps the list. A word the archive wording lets through
(`ARCHIVE_ALLOWED`) that no file of the whole run uses any more fails `pnpm lint`. A new guard is
a rule there, tried on virtual files that fail without it, not a test that walks the tree.

**A new test must fail when the fix it guards is disabled.** Disable the fix, watch the test
fail, quote the failure in the commit or the PR, then restore it. A test that still passes
with the fix removed is not testing the fix.

**A change that is only a look (a color, a size, spacing, alignment, a font, the style of an
animation) is shown by before and after pictures in the pull request, not by a test.**

**Code with a boundary gets a sweep, not one typical value.** Buffers, batches, caps, pages and
limits fail at sizes nobody picks by hand: the keeper's handoff failed on macOS only when about
8,000 bytes sat in the socket buffer before a descriptor batch, while 4,000 and 20,000 passed
(#387). Run the code across the boundary (every step from zero to a few times the limit, plus the
values right around it) and at the scale people actually reach (several agents, terminals and mini app
views, long sessions, a large store), not only the smallest state that exercises the path.

**A list that mounts and unmounts rows is tested by scrolling through it, and asserted on the
DOM.** The conversation showed one passage several times while storage held it once (#64): two
rows shared a React key, and each time the virtual list unmounted and remounted them while
scrolling, React left the old node behind. The probes at the time looked at one moment (a row was
missing, not repeated) and counted items in the store, so they never saw it. Drive the list from
end to end and back, then count what the DOM holds (`e2e/fixtures/conversation-copies.ts`).

The desktop app is WKWebView. If a UI bug does not reproduce in Chromium, try
`test.use({ browserName: 'webkit' })`. Playwright's WebKit forces overlay scrollbars, so
scrollbar bugs need the real app.

**A test that waits on wall-clock time fails under load.** Wait for the event with `eventually`, and give
generous bounds scaled by `SLOW` (the guard pass's `test-limits/scaled-by-slow` checks a test's own limits).
A test waits for time only when the time is its subject, mostly to see that nothing happens: `quietFor(ms)`
says so (both in `tooling/test-timing.ts`). `guard/no-sleeps` reports any other pause in a test, a test helper or
an e2e file, apart from the measurements (`e2e/perf-*`). The pauses from before it are counted
per file in `tooling/guard-exceptions.js`, and the counts only fall: change one, and lower its count.

**A test starts a host through its one starter.** A host process comes from `startHostProcess`
(`tooling/host-process.test-helpers.ts`), a hub and its links from `hubSide`
(`packages/agent-host/src/links/linked-pair.test-helpers.ts`): they wait for it to be ready and end it.
`guard/one-test-host` reports one started by hand; a host that must refuse to start is read by its exit code
(`refusedHost`, `packages/agent-host/src/lifecycle/host-process.test-helpers.ts`).

**Where the keyboard goes is tested by typing the way a person does.** `locator.fill()` and
`locator.press()` focus their target before they type, so a test written with them cannot see
focus that went missing. That is how #115 (the composer silently stopped taking keys) passed every
suite: tests opened and closed the inbox, the palette and the settings screen and asserted on the
layer, never on what the next key did. For anything that opens, closes, hides or moves over
something, type with `page.keyboard`, pass through the path, type again, and assert on what the
person sees (`e2e/fixtures/composer-focus.ts`), in both engines. A new layer that takes focus
gives it back: it uses `Modal` or `useOpenLayer`, or `useFocusReturn` for a layer of its own.

**Two operations that write the same state are tested interleaved, not one after the other.**
Reading back through a conversation lost rows for good when a page of older messages landed after
a re-read had moved the cursor, and a re-read in the middle of reading threw away the pages already
read (#79). Every test ran each read alone, so the pair was never seen. Hold one answer back (a
gate in the mock, as the `#79` tests in `store-history.test.ts` do), run the other operation, then
release it, and assert that nothing is missing or repeated.

**A test takes `memoryOs({as})` as its OS** unless it is about the OS: a real process or OS only for a shim, a signal, a
process tree or a handle Windows holds.

**A fixture that starts processes starts them inside `try`/`finally`** (#281).

**Linux's `sh` is dash:** a fixture that needs job control runs `bash` (#301).

If you touched Rust: the first line for a change inside `apps/desktop/src-tauri/keeper/` that changes nothing public (functions, types, fields,
constants: the window crate uses them all); it compiles no Tauri. Else the second:

```bash
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml -p centralu-keeper-core --lib
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib
```

A debug build keeps file and line for our crates and no debug information for dependencies. A debugger that has to show
variables needs `CARGO_PROFILE_DEV_DEBUG=full` for the window crate and the keeper, and
`--config 'profile.dev.package.<crate>.debug="full"'` for each other crate.

The macOS shell that holds permissions (`apps/desktop/src-tauri/shell`)
is not a default member of that workspace, so the lines above skip it. If you touched it, or the
verifier or the keeper start it uses:

```bash
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml -p centralu-shell
pnpm exec tsx scripts/shell-integration.mts   # the real binary against signed test content
```

**Some defects only reproduce in the packaged app.** If you changed anything to do with
PATH, bundling or native modules, run `pnpm app` and check the real `.app` — dev mode
inherits PATH from your terminal, so it will never reproduce that class of bug.

### Adapters

- **Adapter tests replay recordings of real runs.** A new tool lands with recordings of a plain turn, a tool call with an
  approval, a refused or failed turn, an interrupted turn, a long answer, a compaction (if it has one), a resumed session,
  and each answer the adapter branches on that a real run can send. A change that depends on what the tool sends adds or
  cites the recording that shows it; a value copied into a fake is not evidence (#2031).
- **A new recording needs three places:** its adapter's `<tool>/replay.test.ts`, an entry in `REPLAYS` or a reason in
  `NOT_PLAYED`, and a reader of its frames in `HELD` (`e2e/fixtures/replay-scenarios.ts`).
- **On a CLI bump**, run `pnpm frames:canary <tool>` and re-record what it names. Before an SDK or CLI upgrade, run
  `pnpm codex:bindings --check`, `pnpm drift:claude`, `pnpm drift:acp-schema` and `pnpm drift:opencode-usage`, and the
  live probes `packages/agent-host/scripts/probe-resume-cache.mts` and `probe-cross-session.mts`; only the weekly
  `pnpm drift:surface` runs by itself.
- **A vendor name the adapter starts to depend on joins its drift contract in the same PR**, and a message type newly
  wired or ignored moves onto the known list in the same PR: the drift checks catch only names the adapter stopped using.

## Before opening a pull request

**Run `pnpm pre-pr` first** (#1181). It checks what reviewers kept sending back that a machine can
see, on your branch's commits (not the working tree), each in a temporary worktree. The checks run
cheapest first, and the run **stops at the first one that finds something**, naming the ones it did
not run; it prints each step's time as it goes. In that order:

- `commits`: every commit message on your branch since main (merge commits aside) against `docs/commit-conventions.md` as main has it,
  with the board's `commit_check` rules (`rules.mjs` of the board mini app, the one definition, #2906): a subject over 72 characters
  fails here, before the pull request (the queue judges only its title, the squash subject). Body lines past the wrap are warnings. The private word list is the
  board's own data, so only `commit_check` holds a message to it;
- `lint`: `pnpm lint` on the files your branch changed and every file that imports one of them, directly or
  through others (dependency-cruiser's list, plus the tests and tools it leaves out), with the type-aware rules, allowlists and per-package type-assertion ceilings CI uses (the ceilings
  count the whole repository, a few seconds more); more files than one command holds: the whole repository. A finding in any other file is left to CI;
- `tsc` at every pull request head of a stack, oldest first: a lower pull request lands on its own,
  so it must build on its own;
- dependency-cruiser's orphans as errors (`orphans`; `pnpm verify` fails on them too), and every other rule it fails `pnpm depcruise` on (`deps`: a
  cycle, a layer rule);
- `repo-guards`: the repository-wide guards `tooling/guards.ts` declares (the document references, the OS allowlist, the old name, Centralu's JS ceiling,
  the tiers' globs and more), at your head: they fail on a file your branch did not touch. A guard is declared there with the files
  it reads, and the names of its tests (its describes', when all of the file's are the guard), which every run of it passes to vitest. Every test under `tooling/` is named there once:
  a guard holds the files of a folder, or of the repository, to a rule, and any other test is listed in `NOT_GUARDS` under why it
  is not one; `tooling/guards.test.ts` fails on a test named nowhere;
- `store-step`: a store step number your branch adds (a new `to: N,` under `packages/agent-host/src/dev-services/store/migrations/`)
  that main already has or another open pull request adds (#1203): two parallel changes picking the
  same number each pass CI alone and clash when the second lands. It reads the open pull requests
  with `gh pr list` and `gh pr diff`, leaves out your stack's own, and names the one it clashes with.
  The numbers themselves come from the brief that gave you the work; a session whose brief names
  none and that finds it needs a step stops and asks (this check is only the backstop);
- `readers`: the test files your branch did not change that quote, word for word, a sentence it took out of a file that is not
  a test (a quoted string of 24 characters or more on a removed line, no longer in that file), run at the head: a test in another
  folder that asserts on a tool definition's old sentence otherwise fails only in CI (#2495).
- `quality`: the code-quality ratchet on the source files your branch touches (#2626). It fails when:
  - a file's complexity (fta) crosses 60, or rises by more than 2 in a file already over 60;
  - your branch adds a copied block (jscpd) the base did not have, or a function or a sentence like one in another file;
  - your branch adds a helper with the name of one another file already defines: search [docs/reuse-index.md](docs/reuse-index.md) first.

  It reads the shipped source (`packages/*/src`, `apps/desktop/src`), not tests, fixtures or generated code.
- `quality-baseline`: `quality-baseline.json` only goes down, and a hub only sheds imports. Lower a number your change lowers in
  the same pull request. The thresholds are constants in `scripts/quality.mjs`; a raise exempts `quality-baseline` with the
  reason in **Verified**, and `quality` stays on for the rest; `pnpm quality --baseline` / `--tighten` / `--reuse-index` do the rest.
- `revert`: each new or changed test file, run with every other change of the pull request reverted to its
  base: a new test that passes there protects nothing, and is reported. The run stops at the first such test (one more
  may finish with it). A test the base's file had skipped (`skip`, `todo`, `skipIf`) counts as there, so un-skipping one is not reported.
  A file under `e2e/` that a changed test outside `e2e/` reaches through imports, at any depth, is reverted too: there it is the
  code under test. A changed test file whose base version does not load with the rest reverted (it needs a test helper your branch
  changed) is left out, with a warning: which of its tests are new cannot be told, and **Verified** says how many were not judged;
- `guards`: a guard of `tooling/guards.ts` your branch changes (its test, or a file it reads: the OS allowlist, a document
  that loses a section, heading or anchor) is run against each other open, non-draft pull request, its head merged with your branch: a
  guard breaks another pull request through what that one adds, in files yours need not touch. A branch that changes
  no guard skips this check, with a line saying so. The ones it would fail are listed with the first line of the
  failure: only a guard's own tests count, as at your head. This never refuses: the list is printed and goes into **Verified**
  (as warnings), so you fix those pull requests in the same change or tell their authors. It is bounded:
  `--guards-limit <seconds>` (default 600), only the guards you changed, and a pull request that does not
  merge cleanly with your branch, or whose lockfile (merged with yours) is not the one your checkout last installed
  (`node_modules/.pnpm/lock.yaml`; a guard run installs nothing), is skipped and named as not checked. One
  that merges is started only with as much time left as your guards took in the revert check's run (a run
  cut off half way says nothing); the ones left are named with that time and what was left.

Before the checks it warns, without refusing (the merge queue merges main in anyway), when the
branch does not contain main, and names what a merge would conflict on.

After a fix, rerun only the check that failed: `pnpm pre-pr --only lint` (any check above, and
`--only` again for another). Run the whole of it once more before the pull request: the checks
after the one that failed have not run yet.

It also prints the change's **risk tier** ([below](#review-before-you-say-done)), and the board's
`open_pr` writes it into **Verified** as a `Tier:` line and labels the pull request `tier:<name>`.

`pnpm pre-pr --base <branch>` checks a pull request stacked on another branch; `--head <ref>`
checks a branch other than the one checked out. When one check's finding stands for a reason (a
test that cannot fail without the change, and why), leave that check out with the reason:
`--exempt revert="<why>"` (or any other check above). The board's `open_pr` runs it on the pushed branch
and refuses with what it finds; its `prePrExempt: { "revert": "<why>" }` leaves one check out, and
`skipPrePr: "<why>"` all of them. Either reason goes into **Verified**. A head you push after `open_pr` (a review fix, a
rebase onto main) needs the board's `pre_pr` before `queue_merge` takes it: that posts the `pre-pr` status the queue asks for,
and a `pnpm pre-pr` run by hand posts nothing. Interrupted (Ctrl-C, Ctrl-Break), it knows it by
how the tool it was running ended, removes its worktrees itself and exits 130; killed outright, the next run does (or `pnpm pre-pr --cleanup <run-id>`, which also deletes the pull request heads
that any run whose folder and process are gone fetched for the guards). Do not
delete a `cc-pre-pr-*` folder by hand with a recursive delete: its worktrees hold links to your checkout's
`node_modules` (each workspace package's link points at the worktree's own copy, so `tsc` sees one
declaration of each class), and a recursive delete may follow them.

**Screenshots** (#2901): a change on screen can show itself in the pull request, dark and light. Call
`screenshots(page, '<name>')` (`e2e/fixtures/screenshots.ts`) in the spec that already exercises the change, at the moment
worth showing, and run that spec with `E2E_SCREENSHOTS=<folder> E2E_BROWSER=chromium CI=1 pnpm e2e <spec>`: it writes
`<name>-dark.png` and `<name>-light.png` there, switching the theme between them and back after, and does nothing without the
variable. Give the files to the board's `open_pr` (or `comment`) as `images` (`[{ path, alt }]`): it stores them as one commit
under `refs/pr-assets/<branch>` in the repository (a ref, not a branch, kept after the merge so the pictures stay) and puts
them at the end of **What changed**, dark beside light. The scenarios run the mock or demo app, so a picture holds no real
names, paths or machine names; nothing checks a picture for them.

Then ask these against your change. Put anything you could not check in **Not exercised**.

- **What earlier state could still be there?** The keeper could still report a stale swap
  ([#621](https://github.com/ijun17/centralu/pull/621)).
- **What runs at the same time?** A parent's note raced with a child's turn
  ([#594](https://github.com/ijun17/centralu/pull/594)).
- **What does it do on Windows, and with the person's own config?** Worktree checks had to
  account for Windows short paths and git's `log.diffMerges`
  ([#620](https://github.com/ijun17/centralu/pull/620)).
- **What literal will go stale (versions, dates, ports)?** A hard-coded test version broke
  a release bump ([#625](https://github.com/ijun17/centralu/pull/625)).
- **Can it wait forever?** A script waited on workflows that might never run
  ([#622](https://github.com/ijun17/centralu/pull/622)).
- **Does an adapter change rest on what the tool really sends?** A fix tested on a fake's value passed
  every test and did nothing on the real Codex, which answers another status
  ([#2031](https://github.com/ijun17/centralu/pull/2031)). Add or cite a recording of a real run
  ([Adapters](#adapters)).
- **Is every planned item built, carried or dropped?** Umbrella issues closed by hand left about 40
  planned items with no owner (#2488). **Planned, not built** names each item of the issue this change
  does not build, with the issue that carries it or `dropped: <why>` (`None` when it builds all of it). A contract step due
  a release later ([compatibility.md](docs/compatibility.md#the-store))
  gets its issue when the expand step merges, named in that pull request's **Planned, not built**. Close an
  issue with the board's `close_issue`: it refuses while an item went nowhere, and `queue_merge` refuses a
  Closes of such an issue.
- **Does the test fail for the right reason without the fix?** A helper-only test did not
  support that claim ([#619](https://github.com/ijun17/centralu/pull/619)); use the
  [test guidance above](#what-has-to-pass-before-you-send-it).

### The diff review before the pull request

Before opening the pull request, have a sub-agent read your diff for what reviews sent back most
often (#2373), and fix what it finds. A deep review reads the diff for the same list.

- **The same fact computed in two places.** One definition per concept, and the UI derives nothing
  the host or a selector already answers ([What is expected of code](#what-is-expected-of-code)).
- **The same shape declared twice.** A type, a schema or a list of names written out again where it
  could be imported or derived.
- **What the change left behind.** Dead code, an export or a parameter nothing uses, a flag or a
  fallback nothing sets any more.
- **A file past about 800 lines, or a function past about 80**, because of this change.
- **The questions above**, and whether each new test fails with its fix disabled.

### Situations checked

Before opening a pull request that changes behaviour, attack it yourself: walk each situation
below and write what your change does in it, one line each, under **Situations checked** in the
pull request. Review rounds were the largest delay in landing work, and much of what reviewers
sent back was one of these (#1181). "Does not apply, because …" is an answer; a blank is not. A
change with no behaviour (documents, a pure refactor) writes n/a.

- **Two builds on one store.** An older build opens the store a newer one wrote: the person goes
  back a release, or a linked machine's update is rolled back (`Store.migrate()`,
  [docs/compatibility.md](docs/compatibility.md#the-store)). What does each of them do with what the other wrote?
- **Link loss and reconnect.** The window, a remote or a child loses its connection in the middle
  of this and comes back. What is resent, what is lost, what is done twice?
- **An older build reading what this one writes.** A field, a message or a file this change adds,
  read by the build before it (a rollback, a remote not yet updated).
- **Two of the same thing at once.** Two sends, two deletes, two sessions, two windows doing this
  at the same moment ([the interleaving rule above](#what-has-to-pass-before-you-send-it)).
- **The person using the same session.** They type, approve, stop or switch while this runs.
- **Data loss.** What is deleted, what is kept, and what a crash halfway through leaves behind.

### Review before you say done

Every change has a risk tier by the paths it touches (#1259): `pnpm tier [--base origin/main]`
prints it and the files that put it there. The rules, one reason each, are in
[`.centralu/tiers.json`](.centralu/tiers.json); a change takes the highest tier of its files, and
a test (`x.test.ts`) takes the tier of the file it tests (`x.ts`). A symbolic link or a submodule is deep, and a file that is executable in the change at least light, whatever its name. A new test file (`x.test.ts`) that only adds plain tests is at most light too (#2563), judged by its syntax:
- each top-level statement is either an import that binds names, or a call of the bare `it`, `test` or `describe`;
- it imports only `vitest` (`it`, `test`, `describe`, `expect`) and the repository's own modules by a relative path, never a built-in or a package;
- it has no `import.meta`, `vi`, hook, `process`, `globalThis` or `constructor`;
- it uses no `.skip`, `.only` or other member of `it`, `test` or `describe`.

That is a speed check, not a trust boundary. The light review still reads the new file for what it reaches (the disk, the network, other processes) and for checks that check nothing. A relative module it imports can do anything: an existing one was reviewed at its own tier.

A change to `tooling/guard-exceptions.js` that only tightens it is at most light too (#2618): within its ceiling, `EXCEPTIONS`, each changed line lowers an entry's own number (`'key': N`, `count: N`), or whole entries go. Anything added, raised or reworded, a `count` taken out of its entry, and any change to its other lists stays deep (an inline `counts: { … }` included, though it tightens too).

An edit to a test file that was there, and any helpers, setup, config or fixture file, keep their tier: a line slipped into a test, or a hook or mock added above it, weakens the test without removing a line. Any other file, Rust included, keeps the tier of its name. No rules, rules that cannot be
read, or a skipped `pnpm pre-pr` make it deep.

| Tier | What falls in it | Review, inside the author's loop |
|---|---|---|
| auto | only harmless kinds, listed by extension: documents and images under `docs/**` (`.md`, `.txt`, images; not `security*.md`), fixture data (`.json`, `.txt`, `.sql`, `.csv`, `.yaml`, …), UI icons, images and fonts; any other file there (code, a script, a binary, a Makefile, anything unknown) is light | none beyond the checks; it lands without a pull request of yours, through the board's `integrate` ([how](#what-has-to-pass-before-you-send-it)) |
| light | everything no rule names, and anything in an auto folder of a kind its rule does not list: ordinary code and its tests, UI scenarios, CSS, copy inside `.tsx` | one review by another model in the author's session: a sub-agent reads the diff against the self-check above |
| deep | the store and migrations, `docs/security.md`, `docs/security-known-gaps.md`, trust and permission code and its tests, links, keeper and `centralu serve`, releases, `packages/protocol`, `tooling/**` guards, what CI runs the UI scenarios with, dependencies, `.github/**` and the board's merge gates | a separate review session that runs real-environment cases (packaged app, remote, Windows, a swap) |
| person | never by path: the label `tier:person`, set by hand for product direction or trust policy | the owner decides on the board |

The author runs that review before saying done and fixes what it finds; nobody relays review
rounds. **Verified** records who reviewed (which model or session) and what they found, fixed
or left; it does not restate `pnpm pre-pr`'s output, which `open_pr` sums up in one line of its own.
A pull request that changes code (`.ts`, `.tsx`, `.js`, `.mjs` and the like: `isCode` in `scripts/tier.mjs`)
also names its unit tests at its head, as "At <sha>: N files, M tests passed" (`vitest run --changed
origin/main` and `vitest related`): `queue_merge` refuses it otherwise (#2900), and the fix is an edit of the
description, with the sha of the head or of a commit with the same tree.
Raise a tier by hand when the paths understate the risk; never lower it.

**One report.** Work given by a brief is reported once, in the answer to whoever gave it: the pull
request, what changed, the review's verdict and what it found, what was not exercised, and each part
of the task not done with the issue that carries it or why it was dropped (every brief's frame asks
it: `ANSWER_GROUNDS`, `packages/agent-host/src/tools/machine-ask-texts.ts`). The
pull request carries its own record in **Verified**; neither is repeated in pull request comments.

## Commits and pull requests

- Commit messages follow [docs/commit-conventions.md](docs/commit-conventions.md):
  Conventional Commits, `<type>(<scope>): <description>`, with a body when the reason does not
  fit the subject.
- Pull requests use the template (Why / What changed / Verified / Situations checked / Usability /
  Not exercised / Planned, not built / Closes).
  **Not exercised** names the surfaces you did not run: the packaged app, another platform, a
  live model session, a logged-out tool.
  **Closes** names each issue the merge closes with its own keyword (`Closes #N`), or says
  `None: <why>` (a sweep, part of #N): an issue named without a keyword stays open after the
  merge. `open_pr` writes the keywords from `closes`, and `queue_merge` refuses a section that
  does neither, and a stack whose top does not close what its lower pull requests do: they close as
  landed, so only the top's keywords close anything. It also refuses to close an open issue whose
  planned items (task-list boxes, and numbered steps or table rows under a heading of work such as
  Proposal or To do, in its body) are not each ticked, carried by an issue
  or pull request (`#N`), or `dropped: <why>`: GitHub closes it on merge whatever it still plans. Account for them in the issue, or write `None: part of #N`
  and close it later with `close_issue`.
- **A move-only refactor lands when nothing is in its way.** A pull request that relocates or
  splits files (moving a module, splitting a test file) conflicts with every open pull request that
  touches those files, and each of them has to be redone by hand. Land it when the merge queue is
  empty, or after checking that no open pull request touches the files it moves:
  `gh pr list --state open --json number,files --jq '.[] | select(any(.files[]; .path == "<path>")) | .number'`
  for each moved path. Keep it move-only, so whoever does have to rebase over it can redo the
  move instead of reading a diff.
- When your session has the project board mini app's tools, they carry these rules as code: `open_pr`,
  `comment`, `file_issue`, `close_issue`, `commit_check`, `rebase_stack`, `ci_status`, `queue_merge` (many pull
  requests or a stack), `mark_ready` (without merge rights), `release`. Use them instead of `gh`
  by hand; `help` says which for what.

## Running things safely

Development here starts real hosts, agents and mini apps on a machine where Centralu itself may be
running, possibly the very session doing the work.

- **Never touch real data.** Tests and scripts point `CC_DATA_DIR` at a temporary folder, never
  `~/.centralu`. A host given `--db` alone makes the folder of that file its data folder, sweeps included (the oldest attachments
  past 500 MB are removed), so name a folder of its own; one given `--memory` alone keeps its data in a temporary folder of its own.
- **Link a real machine with a temporary data folder there too.** A linked machine's host uses that machine's own
  `~/.centralu` unless the link names another folder. Start the hub on a temporary `CC_DATA_DIR` and add the machine by
  its call, as no screen offers the folder: `machines.add` with `dataDir` (`client.call` in
  `packages/agent-host/scripts/host-client.mjs`), such as `/tmp/centralu-try` or `C:\centralu-try`. Every command the link
  runs there then sets `CC_DATA_DIR` to it. It excludes `command`. Two hosts on one computer need no link:
  `startPair` in `e2e/fixtures/linked-hosts.ts`, with `mail: true` for a mailbox on both sides;
  for mail from one host to the other, `rig` in `packages/agent-host/src/links/reverse-link.test-helpers.ts`.
- **Never install a release from a test.** Hosts a test or script starts carry `TEST_HOST_ENV` / `SCRIPT_HOST_ENV` (updates off).
- **Tests leave nothing in the temporary folder.** Each test file runs with a temporary folder of its own as its
  `tmpdir()`, removed when the file ends, and the run fails, naming what is left, if one cannot be removed
  (`tooling/vitest-data-dir.ts`, #1957). Make folders under `tmpdir()` and leave them to that; remove one inside a test only
  when the test needs it gone, with `removeTree` (`tooling/remove-tree.ts`), never `rmSync` with `maxRetries`: Node 20 and 22
  do not retry the EBUSY of a held folder in it, and `rm`'s retries multiply with the depth of the tree.
- **Never stop what you did not start.** Signal only process ids you started yourself. No
  `pkill`/`killall` by name: the installed app, its keeper and its host match the same names.
- **One `pnpm e2e` per machine at a time**; parallel runs share ports and fail each other. `pnpm e2e`, `ux`, `perf` and
  `perf:memory` take one lock themselves (`tooling/e2e-lock.ts`: `/tmp/centralu-e2e-lock.json.<n>` on macOS and Linux and
  `centralu-e2e-lock.json.<n>` in `C:\ProgramData` on Windows, naming the holder's process id and when it started; WSL and
  native Windows are two machines to it, so a run in each does not wait for the other). A second run waits and prints who holds it; a lock whose holder
  is gone (killed) is taken over, with a line saying so. There is no time limit: a long run holds it as long as it runs.
  Run `CI=1 pnpm e2e`; do not start `playwright` by hand, which skips the lock, and do not wrap the runners in a
  waiting loop of your own: the runners' lock is the only one. Every checkout's `pnpm dev` takes the suite's port 5174:
  a local run reuses that server only when it serves this checkout, and refuses any other (`tooling/dev-server-checkout.ts`).
- **Several agents on one machine:** limit test workers (`pnpm exec vitest run --maxWorkers=4`).
  Unlimited, each run takes every core, and timing-sensitive tests fail for load, not for bugs.
- **Ask before anything that raises an OS permission prompt** (screen capture, camera,
  protected folders). A tool started under Centralu asks in Centralu's name.
- **Do not run `tauri build` / `pnpm app` unless asked**: it rewrites the bundle a running app
  may be using.

## What is expected of code

- **One hazard is fixed once, at its owner.** Find the one place that owns the thing that went
  wrong and fix it there; route the existing checks of the same thing through it, rather than
  adding a guard beside each caller.
- **One definition per concept.** A state, a count or a rule is computed in one place and reused.
  If two places seem to need different definitions, stop and ask before writing a second one.
- **Less code for the same behaviour.** No dead code, and no new code on a path that is slated for
  removal. A file you grow past about 800 lines, or a function past about 80, is split in the same
  change.
- **Fix the root cause.** A stopgap is only for unblocking, and comes with an issue filed the same
  day for the real fix.
- **Review yourself with the reviewer's criteria first.** Read your diff against the
  [self-check](#before-opening-a-pull-request) before you ask anyone else for a review.
- **A claim says what it was checked against.** In a report, a pull request or a review, each
  claim names what it was checked against and marks what was not checked. Relaying someone
  else's report keeps its qualifiers.
- **Raising a tool-definition budget is the owner's decision, not headroom.** Every word of a
  tool definition or server instructions rides in every request; a `*_BUDGET_CHARS` ceiling goes
  up only after the owner agrees on the issue, with the measured numbers
  ([docs/agent-interface.md](docs/agent-interface.md)).
- **Code carries no comments** (owner's decision on #2866, 2026-12-13). A reason the code cannot
  show is a name, or a test that fails without the handling and whose title says why: an outside
  fact (an OS, a vendor) is a test that replays what the platform does. `guard/no-comments`
  (tooling/eslint-no-comments.js) refuses every comment in TypeScript and JavaScript but a shebang,
  a triple-slash reference and `/* @vite-ignore */`, and its fix takes them out
  (`pnpm exec eslint -c tooling/eslint-guard-pass.js --fix <files>`). The mini app template a new mini app
  starts from (`packages/agent-host/app-template/`) keeps its comments: it is the person's file to
  edit, and they teach whoever edits it. Rust, CSS, shell scripts and YAML carry none either:
  `tooling/no-comments-files.ts` refuses them but a shebang, and
  `pnpm exec tsx tooling/no-comments-files.ts --fix <files>` takes them out. An Action's version
  is the `version` beside its SHA in `tooling/action-pins.json`, which `tooling/actions-pinned.test.ts` holds
  every `uses:` to.
- **A promise of later work is an issue, never a sentence in code** (#2488).
- Tests are titled with the behaviour they describe. When one breaks, the title alone
  should tell you what fell over.
- Documents are written in English — see [Language](#language).

### Language

**English is the language of this repository**, for everything that is written down:

- code comments, test titles and documents
- commit messages
- issues, issue comments, pull requests and review comments

The project is open source, and a decision recorded in a language most readers cannot read
is a decision they cannot check. Quote non-English text verbatim when the exact words matter —
a user-facing string, an error message, a test title under discussion — and say what it
means next to it.

### Documentation

`docs/` holds rules and procedures that code and tests cannot express; a fact the code holds
lives only in code, and a generated doc only where a person needs the overview.
[AGENTS.md](AGENTS.md) is the map: which document to read before changing what.
[docs/README.md](docs/README.md) has the writing conventions.

- Change a rule **in the same PR as the code.**
- **One glossary:** [docs/domain-model.md](docs/domain-model.md); do not add a second.

## Contributor Licence Agreement (CLA)

**Sending a pull request is taken as agreement to what follows.**

For the contribution you send, you grant the project owner, and anyone who later
succeeds to the ownership of this project:

1. A **perpetual, worldwide, royalty-free, irrevocable, non-exclusive right** to use,
   reproduce, modify, distribute, **sublicense**, and make derivative works of that
   contribution, and to **transfer these rights** to a successor of the project
2. The right to **distribute that contribution under a different licence** (relicensing)
3. A patent licence to any relevant patents you hold

And you confirm that:

- The contribution is your own work, or you have the right to submit it this way
- No employment or other agreement prevents you from granting this

### Why this is asked for

Stated plainly: **to keep open the possibility of a paid licence for companies later.**

Once copyright in the contributions is spread across many people, changing the licence
means **getting every one of them to agree again.** A single contributor who cannot be
reached closes that road. So it is settled now, before contributions accumulate.

For individual users this means nothing. The code in this repository is MIT and stays
MIT. What could differ is the terms of **features added in the future**.

If you cannot agree to this, open an issue with the suggestion instead of a PR. Ideas do
not need a CLA.
