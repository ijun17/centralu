# Releasing

How a version of Centralu reaches users. Publishing is npm-only; there is no download
page and no update server.

## CI runner and action pins

All workflows use explicit hosted runner labels, including matrix values; the guard in
`tooling/workflow-runners.test.ts` rejects floating `ubuntu-latest`, `macos-latest` and
`windows-latest` labels. General Linux jobs use `ubuntu-24.04`. Native Linux bundles keep
`ubuntu-22.04` / `ubuntu-22.04-arm` for their glibc floor; macOS stays on `macos-15`
(arm64), and Windows on `windows-2022`. GitHub retires the macOS 14 images on 2026-11-02 (and fails every job on them
during the brownouts before it, runner-images#13518), so the same guard rejects `macos-14` and older. The app's
oldest macOS is not the runner's. `bundle.macOS.minimumSystemVersion` in `tauri.conf.json` is 11.0 (the Tauri CLI
sets `MACOSX_DEPLOYMENT_TARGET` from it, and it is what `LSMinimumSystemVersion` in the app's Info.plist says), and the
macOS builds repeat it in the environment. Nothing reaches the files that are only copied (node-pty and better-sqlite3
arrive as upstream prebuilds), so `scripts/macos-minos.mjs` reads every Mach-O file (`minos` in `otool -l`) and fails on
one that asks for more than 11.0: `build.yml` runs it on the built bundle and `release-npm.mts` on the staged package,
the keeper copy in the content folder and the shell included. `build.yml` also fails on the linker's "was built for
newer" warning, which a compiled object can raise without changing the file's number. 11.0 is what macos-14 produced
(measured on a main build and in 0.1.0-beta.45), so moving to macos-15 changed no supported macOS. The Rust cache keys
carry the runner image, so a runner move rebuilds every dependency. What CI no longer runs is macOS 14 itself (see
runtime-lessons/testing.md TE4, runtime-lessons/files.md FI8).

Confirmed from the **Runner Image** sections of [build run 38417790949](https://github.com/ijun17/centralu/actions/runs/38417790949)
and [local signing run 38431334485](https://github.com/ijun17/centralu/actions/runs/38431334485)
on 2026-10-14. An OS label pins the OS generation, not GitHub's weekly image revision. Those runs show the macOS
image of the time, `macos-14`; the move to `macos-15` is confirmed from [build run 41108759817](https://github.com/ijun17/centralu/actions/runs/41108759817)
on 2026-10-30 (image `macos-15-arm64`, version 20261028.0489.1).
The Ubuntu 26 migration of `ubuntu-latest` starts on 2026-10-19 (#639); a separate PR
should try `ubuntu-26.04` across the matrix before changing these pins.

JavaScript actions use Node 24 releases pinned to full commit SHAs. Each SHA stands in
`tooling/action-pins.json` beside the version it is, and `tooling/actions-pinned.test.ts` fails on a `uses:` whose
SHA is not the table's: a pin moves in the workflow and the table together. This action runtime is separate from the host/build Node 22 selected by
`setup-node`. When updating pins, check upstream release notes and `action.yml`, and
exercise the artifact upload/download pair together.

## Why the packages are shaped this way

Eight packages go to npm:

| Package | Contents | Installed on |
|---|---|---|
| `centralu` | a launcher script, a few KB | every supported platform |
| `@centralu/darwin-arm64` | `Centralu.app` | macOS, Apple Silicon |
| `@centralu/linux-x64` | `Centralu.AppImage`, `icon.png`, `host/` | Linux, x86-64 |
| `@centralu/linux-arm64` | `Centralu.AppImage`, `icon.png`, `host/` | Linux, arm64 |
| `@centralu/win32-x64` | a `Centralu\` folder: `centralu.exe`, `resources\host\` | Windows, x86-64 — from 0.1.0-beta.9 |
| `@centralu/host-linux-x64`, `@centralu/host-linux-arm64`, `@centralu/host-win32-x64` | `host/` only, about 3.7 MB packed | a remote a hub installs on, never by npm ([below](#host-only-packages)) |

**The platform packages are scoped (`@centralu/…`) from 0.1.0-beta.10.** The first publish of an unscoped `centralu-win32-x64` (0.1.0-beta.8) was refused with `403 … Package name triggered spam detection`; the `@centralu` scope belongs to the owner's npm organization, so nobody can take or squat a name under it. Up to 0.1.0-beta.9, macOS and Linux shipped as `centralu-darwin-arm64`, `centralu-linux-x64` and `centralu-linux-arm64`; those stay on the registry, marked deprecated, so older shims that pin them keep installing. The shim itself stays the unscoped `centralu`, because it is the name people type; it is managed by the organization through its `developers` team. Users never type a platform package's name.

The Linux packages carry the bundled host a second time, unpacked, as `host/` beside the AppImage. `centralu serve`
(the remote mode's headless host, [agent-host/remote/serve.md](agent-host/remote/serve.md)) runs it with the system Node; the copy inside
the AppImage is only reachable by mounting the AppImage (FUSE, which servers often lack) or extracting it on every
start. It costs about 11 MB. macOS and Windows need no second copy: `Centralu.app/Contents/Resources/resources/host`
and `Centralu\resources\host` are plain folders already. `scripts/release-npm.mts` copies it from
`src-tauri/resources/host` and checks that `main.mjs`, `bundle-info.json` (for this machine) and both native modules
are there.

`centralu` declares the others as `optionalDependencies` and carries `os`/`cpu`
fields on each of them, so npm installs exactly one bundle for the machine doing the
installing. This is the same layout esbuild and swc use, and the reason is size: nobody
downloads a macOS bundle onto a Linux box.

Two consequences that shape the procedure below:

- **The pins are exact versions, not ranges.** A range would let a platform package
  update on its own, leaving the launcher and the app it launches at different versions.
  So every platform package must exist at the version being released *before* the
  `centralu` shim that points at them goes out.
- **A bundle can only be built on the platform it ships to.** `scripts/release-npm.mts`
  refuses to package one it did not build here, because all of its checks — code
  signature, exec bit, machine type — read the real artifact. There is no cross-build
  switch on purpose: it could only produce something unverified.

Publishing is irreversible. npm blocks unpublish after 24 hours. That is why the release
script rehearses by default and why nothing publishes automatically.

## What CI does

- `.github/workflows/build.yml` — builds every platform on every push to main and every full run (below) and uploads
  the bundles as artifacts. Since nobody on the project owns a Linux machine, this is the
  only place a Linux build is ever exercised. Download the artifact to try it; GitHub
  artifacts are zips and drop the exec bit, so `chmod +x` the AppImage after unzipping.
- **Scheduled workflows** (`drift.yml`, `lint-tighten.yml`, `test-durations.yml`): GitHub sends a failed
  scheduled run's notice to whoever last edited its cron line, so after editing one check your own Actions
  notification settings. In a public repository GitHub turns scheduled workflows off after 60 days with
  no activity, silently: re-enable them in the Actions tab after a quiet spell.
- **Two tiers** (owner decision, 2026-10-18): a full run is about 24 jobs and the free plan runs 20
  at once, so every push of every pull request used to queue a whole run behind the others. A pull
  request now runs the **quick tier**: `changes`, `verify` (and its test shards, `verify (vitest i/n)`, since #2153), the Windows unit tests and the macOS tests
  (`windows tests (vitest i/n)`, the job that caught the most failures `verify` did not: 53 of the
  94 failed pull request runs from 2026-10-11 to 2026-10-18 that passed `verify`). Every other job
  is left out and reports nothing. The **full tier**, every job, runs on a push to main, on a manual
  run (`workflow_dispatch`: a person, or the main guard's bisect). Its
  `full tier` job passes on a full run only and is skipped on a quick one: that is how the board
  tells the two apart, since a skipped job counts as passed and a quick run alone looks green.
  **A change lands after the fast tier** (#1259, owner decision 2026-10-19): the merge queue lands a
  pull request through a batch built on main whose manual run asks for the quick tier (input
  `tier: quick`; a commit on main still runs in full), a batch of one included, and
  the full tier runs on main once it has landed. **A batch waits only for the checks its files can affect**
  (#2729, owner decision 2026-12-10, in place of #1538's full tier for a batch that changed the screen; batches
  of 2026-12-09 took 9 to 24 minutes, the last job always a Windows, macOS or remote Node test shard). `ci-changes.mjs`
  answers the batch tier for such a run: `verify` and its test shards always; the bundles, the keeper end to end and the
  content verifier by the files, as on any full run (`bundle`, `host`); the Windows unit tests, the macOS tests and the
  remote Node's tests whenever their group runs, each with its whole list. They are not narrowed to the tests a change
  reaches: a test reaches code by starting it by its path as well as by importing it, and three review rounds of #2740
  found starts no reading of the source catches (an argument list forwarded through a helper, a path built from an
  environment value, a name another file shares), against a gain of 5 of main's last 20 commits. The OS lists shrink
  the sound way instead: as the OS calls left outside the OS layer move behind it, fewer tests touch the OS (#2730). The UI scenarios in both browsers and the ux
  tasks run every spec when the files reach the screen (`screenFiles` in `ci-changes.mjs`, the one definition, which
  `tooling/build-workflow.test.ts` checks by walking what `e2e/` and `apps/web` import and read: every scenario loads the
  whole app, so no import walk sees that reach), else the specs that import a changed file (`pnpm e2e --affected` with the
  files `changes` names), every spec when one of them is not code (a file read by its path, which no import walk sees).
  What the scenarios start by a path (the host's `main.ts`, `e2e/fixtures/linked-host-main.ts` and the test helpers it
  runs, the web server script, Vite's config and the tools it loads) is a screen or build file, and so is the runner that
  picks the specs (`tooling/with-e2e-lock.ts` and what it imports): a change to one runs every spec, never none.
  `tooling/build-workflow.test.ts` walks what the fixtures start and what the runner imports, and fails on a file of
  either that `screenFiles` leaves out. Left to main: the Windows lint and types
  (the same lint and tsc `verify` runs on Linux, on the same files) and the `full tier` job. Main's push run therefore
  runs every job after a batch lands: the batch never passed `full tier`, so it stands for no push run (below, "Main's run
  on a tree a batch passed"). The main guard is the net for what the batch left out, as it is for every landing. The
  board starts every batch the same way (`tier: quick`) and keeps no list of paths. The board says which tier a batch ran (its line, its events, the message a
  session gets). A batch that stops only because main moved while it ran (a merge outside the queue) is
  batched again on the new main by itself, up to 3 times per head (#1548). When main's full run fails, the board's main guard finds the culprit among the commits
  since the last fully green one, reverts it in a pull request at the front of the queue and files an issue. A run that failed only in a setup step (a browser install, a
  checkout, a cache) is rerun once first and never reverted for the runner's failure. A release still needs a fully green commit: the release's CI gate
  reads main's own push run on that exact commit, never a batch's quick run on it (below). **Main's run on a tree a batch passed runs
  no job** (#2625): see [below](#mains-run-on-a-tree-a-batch-passed). To run the full tier
  on a pull request yourself (before queueing UI work, say):
  `gh workflow run build.yml --ref <branch>`. It runs on the branch's head, and its checks show on
  the pull request.
- **`macos tests (vitest i/n)`** (#1704; two shards since #2167; their one result keeps the name `macos tests`, the check the board's `ci.quickChecks` requires, so a board started before the split still finds it) runs the host's tests on a Mac, on the runner and the Node the release's darwin build uses
  (`macos-15`, Node 22), because until it existed the release rehearsal was the first place any unit test ran on macOS: the
  differences it found there (#1650's contract cases, #1713's file times under libuv 1.51) failed the release instead of the
  pull request. In the quick tier it runs the tests that reach the OS the most (the OS layer, the process adapter, apps,
  dev services, lifecycle, transport, links, the keeper, a few single files such as `ends-with-host`, and three tooling tests:
  the npm launcher's, `e2e-lock` and `screen-protocol-rules`, the two that failed on a Mac and nowhere else in #1695: 158 test
  files, about 5.5 minutes); on a full run that changes the host's tests, the tests of the host, the protocol and `tooling/` that
  reach the OS: the ones Windows picks (`tsx tooling/os-tests.ts`) and those that make folders in the temp folder, where a Mac
  answers differently (`--macos`; a test or a module it imports that calls `mkdtemp`, `realpath` or `tmpdir`, or reads `TMPDIR`); the tests of pure logic run once, on Linux; on a full run that cannot affect them, nothing, and the check reports as passed. `ci.quickChecks` names the shards' one result, `macos tests`, which passes
  only when every shard passed, so a batch lands only with every shard. Two shards (#2167): as one job it was the last job of 7 of the 10 merge batches to 2026-11-10 (19.1
  minutes median, 23.0 at most, of a limit of 25), which made it every landing's wait. Both the full run's list and the quick tier's
  filters are split by vitest's own `--shard`, by count, whose longer shard held 2.6% more file time than a split by time
  ([os-layer.md §6.4](plans/os-layer.md#64-shards-balanced-by-measured-time)). It does not run on the Node the remotes are pinned to: the hub's installer serves Linux and Windows only
  (`machines/install.ts` refuses a Mac), so a Mac linked as a machine runs the host on the Node the person installed, which is
  the Node this job runs. The release's darwin job still runs `pnpm verify` whole. Its `pnpm test` stays until a change decides otherwise: `tooling/` has Mac-only failures (#1695), and the UI and core tests run on Linux only.
- Its first job, `changes` (`.github/scripts/ci-changes.mjs`), decides the tier and, inside the full
  tier, leaves out what a run cannot affect, by the files it adds to main (compared with its
  merge-base with main, whatever its base branch, so a stacked pull request is judged by the whole
  stack; renames count as both paths): documents alone run `verify`, the `windows tests` jobs and the
  WebKit UI scenarios only; tests alone skip the bundles, the keeper end to end and the content
  verifier; the window alone (`packages/ui`, `core`, `platform`, `apps/web`) skips the keeper, the
  content verifier and the host's tests on the remotes' Node; a build or CI config (`tsconfig*.json`,
  `package.json`, the lockfile, a vite config, `.github/`) runs everything. **A commit already on
  main runs everything**, so main's own runs never leave a job out by its files; the one exception is a commit whose
  exact tree a full run already passed, which runs no job (below). On a full run a left-out check still reports
  under its name (`skipped`, or a `…-skipped` stand-in for a matrix job), so a required set sees it;
  on a quick run neither runs. If branch protection or a ruleset ever names the required checks, it
  must include `changes` (the gated jobs and their stand-ins wait on it, and without it a failed
  `changes` leaves both skipped) and `full tier`, and since a quick run never reports the full tier's
  matrix jobs, such a set could only name what every pull request runs; the board's own rule is what
  keeps a quick run from landing. A draft pull request (a stack's lower, #1066) runs `changes`
  alone; marked ready, it runs the quick tier. A manual run (`workflow_dispatch`) runs everything unless
  `everything` is unticked, then what its files need, still the full tier.
- On macOS, CI passes `--bundles app` and uploads `Centralu-app.tar.gz`, preserving the app's
  executable bits and signature. It no longer creates or uploads a DMG (#628): intermittent
  `bundle_dmg.sh` failures blocked otherwise valid builds, and no workflow consumes that image.
  `release.yml` builds its own app through `release-npm.mts`; npm publishes the staged `.app`,
  never a DMG, so there is no release DMG step to retry.
- The same workflow builds **windows-x64** (#14) and uploads two artifacts:
  `centralu-windows-x64`, a portable folder (`Centralu\centralu.exe` beside
  `Centralu\resources\host\`), and `centralu-windows-x64-setup`, the NSIS installer
  (per-user, no admin rights). The folder is what an npm package can ship, the way the
  AppImage ships for Linux: npm can unpack a folder and start an exe, but cannot run an
  installer. The installer's one advantage is that it installs the WebView2 runtime on a
  machine without it. Neither is signed, so SmartScreen asks before the first start. The
  Windows job also runs the Rust unit tests, and separate jobs run the four parts of
  `pnpm verify`, each blocking as on the other platforms: `windows tests` the lint, the
  dependency rules and the types, and `windows tests (vitest 1/4)` to `(vitest 4/4)` the
  unit tests in shards side by side, split by each file's measured time (#1035: as one job it took 16.5
  minutes, the longest of every run; two shards then, three from #2167, when the two took 14.4 and 16.5
  minutes, median of 10 merge batches; four from #2697, when the three took 8 to 10.4 minutes and were
  among the last jobs of the run). The name `windows tests` stayed with the first, so a
  required set read from main's workflow before the split still finds it. (The unit-test step
  did not block until the W2 failures listed in #307 were fixed.) The host's own tests also
  run on the Node remotes are pinned to ([below](#the-node-remotes-run-82)). The npm
  package `@centralu/win32-x64` ships the same folder, built again by `release.yml`'s own
  Windows job (see [Windows](#windows-14-w3) below).
- The same workflow runs the Playwright suite (`e2e/`) on ubuntu-24.04 in WebKit and in
  Chromium, the two engines the desktop app renders in, each split into shards that run side by
  side (the `e2e (webkit i/n)` and `e2e (chromium i/n)` jobs). In CI a test that fails runs
  once more (Playwright's `retries: 1`, owner decision 2026-10-19; until then a failed shard ran
  whole a second time inside its job, about 6 minutes each time). A test that passes on the
  retry is flaky, not green, and still one to fix: `e2e/flaky-report.ts` puts a `::warning::`
  at the test, a table in the shard's summary, and has `e2e report` run. When a shard fails or
  a test was flaky, `e2e report` merges each engine's shard reports into one HTML report with
  traces (its Flaky filter shows the failed attempt), lists the flaky tests per engine in its
  summary, and uploads the reports as the `e2e-report` artifact, a folder per engine.
- **Time limits** (2026-10-19: one e2e shard hung 35 minutes and held a merge batch). Every job
  that does real work has a `timeout-minutes` near its slowest green run of the last 20 full runs
  with about half again on top: the e2e shards' tests 12 minutes (slowest 7.2 on 10 shards), `verify` 20 (10.8; 17.9 by 2026-11-09, when it became the lint and types job, 10, and three test shards, `verify (vitest i/3)`, 15 each, #2153), the
  Windows unit tests 25 (13.1); the Rust builds more, for a run that misses the cache (bundles
  30, keeper end to end 20). `build.yml`'s comment above the `e2e` job has every number. A job
  that hits its limit ends with GitHub's "has exceeded the maximum execution time" annotation
  (worded "of 20 minutes" until 2026-11-05, "of 20m0s" since; the queue reads both), which the merge
  queue counts as an infrastructure failure (rerun once), not a test failure, and names the step the
  limit ended: one that sets the job up (an install, a cache) is the runner's, one that does the
  job's work (a test) is reported as a timeout in that step. A run cancelled by a newer push has
  no such annotation and stays "cancelled, with no failed job".
- **System packages** (2026-11-05, #1603): the Linux jobs that install apt packages beyond the
  Playwright ones (`keeper e2e (linux)`, the Linux bundles, the release's Linux platforms) use `.github/actions/apt-packages`:
  the `.deb` files of an earlier run of the same runner image are put back first (a cache keyed by
  OS, image version, architecture and a hash of the job's sorted list, so a changed list is a cold
  cache once and not the old files for ever), each try of `apt-get update && install` is
  limited to 3 minutes by `.github/scripts/apt-install.sh` and tried once more, and the calling
  step has a `timeout-minutes` of 9. A stuck mirror then fails a step named `Install … system
  dependencies`, which the queue reads as setup and reruns, in under 9 minutes, where it had held
  a job until its 20-minute limit twice. The second try asks mirrors outside Canonical (OCF Berkeley, MIT, Leaseweb)
  (`.github/scripts/apt-fallback-mirror.sh`, #2198: on 2026-11-11 Canonical's mirrors were down for
  2.5 hours), in the `playwright install-deps` steps too; the packages stay checked against Ubuntu's
  archive keys. `release.yml` uses the same action and the same list as the
  bundle job (and so the same cache when the image is the same).
- **The remote Node's Windows host tests** (2026-11-06): `host tests, remote Node` runs the
  whole set on Linux (7 to 10 minutes of tests) and in three shards on Windows, split by each file's
  measured time (`tooling/test-shards.ts --remote-node --shard`). One Windows job took 13.2 to 18.6
  minutes of tests (the limit, 20, with its setup) and was cancelled at the limit in 18 of the 34
  runs of main from 2026-11-04 to 2026-11-05. Two shards took 6.0 and 9.1 minutes of tests in the
  first full run, once the split had each file's time (below); three from #2697, when the two jobs
  took 9.6 and 10.7 minutes and were the last of the run.
- **Fail fast** (owner decision 2026-10-19): on a manual run (the merge queue's batches, or
  `gh workflow run build.yml` by hand), a failed `verify` (the lint and types job, or one of its test shards, #2153) cancels the rest of the run,
  through the `fail fast` job: nothing lands from such a run, and its other jobs held the batch
  and the shared runners about 10 minutes more. The cancel comes once both `verify` jobs have ended (a lint failure no longer saves the tests' time either: they run beside it), so the failed check stays
  `failure` while the run ends `cancelled`: that failed check is how the queue tells this from a
  run cancelled for nothing, and it does not rerun it. `changes` decides (`fail_fast`,
  `.github/scripts/ci-changes.mjs`): a pull request's run (quick tier), main's own runs, and a manual run whose
  files are not known all keep every job to its end. The job cancels its own run by id and leaves the concurrency groups alone.
- `.github/workflows/release.yml` — **the release.** A `v*` tag push publishes every
  package, in order, from one run. `workflow_dispatch` rehearses the same thing without a
  tag (`dry_run`, default on). See below. `pnpm verify` runs on each platform's runner and the shim's in the
  `verify` jobs, in parts side by side (lint and types, then the tests in shards: two on macOS, whose five runners
  are shared with CI, three elsewhere; #2723: unsharded in the platform jobs, darwin's took 27.7 minutes of a 49.5-minute
  rehearsal), and every platform job and the shim's publish wait for all of them: what a release verifies is unchanged,
  only when. A tag push skips the `verify` jobs when a rehearsal passed on the same tree (#1042, owner decision 2026-10-18):
  `guard` asks GitHub for a successful `workflow_dispatch` run of
  `release.yml` on a commit whose tree is the tagged commit's (`scripts/release-rehearsal.mjs`),
  so a tag pushed by hand skips nothing it has not earned, and anything GitHub does not answer
  runs verify. The rehearsal stays the one place verify runs on macOS, ubuntu-22.04 and arm64.
  So what differs there must not decide a result: `pnpm typecheck` gives tsc a fixed 4 GB heap
  (package.json), not Node's default of a quarter of the machine's memory, which on the 7 GB
  macOS runners is under what tsc needs (0.1.0-beta.43's rehearsal ran out of heap on `macos-14`; `macos-15` has the same
  7 GB).

A push to a branch or a merge still publishes nothing. **A `v*` tag now does** — that is what
the tag is for.

### Main's run on a tree a batch passed

A push to main whose exact tree (`git rev-parse HEAD^{tree}`) a manual run of `build.yml` already passed in the full tier runs
`changes` alone, and every other job skips, as for a draft (#2625). Both must hold:
- **The run that stands for it** concluded `success`, is a manual run of `build.yml` in this repository on a commit with that
  very tree, and its `full tier` job passed in its latest attempt. In practice that is a main guard bisect probe or a person's
  full run on a branch: a merge queue batch runs the batch tier, which never passes `full tier` (#2729).
- **Main's previous commit** (the first parent) has a push run of its own that concluded `success`. A manual full run may be
  started with `everything: false`, so it leaves out the jobs its files cannot affect, judged against where it
  left main. A job red on main and left out there would come back green on the skip, and the main guard would stop looking for
  what broke it. With a green parent (checked in full, or skipped by this same rule), every skip stands on a green main.

Anything else runs the full tier as before: a batch (the batch tier), a tree one file apart (an earlier pull
request of the same batch, or main moved under it), a run still going or red, a parent red or still running, an API that did
not answer. `changes` asks the Actions API (`passedOnTree` in `ci-changes.mjs`, with `actions: read` on that job only) and
says in its log why the full tier runs. It reads the newest 100 successful manual runs; a batch older than that is not found, and
the full tier runs. A parent run that GitHub cancelled (a pending run on main gives way to a newer push) is not green either,
so the skip helps landings that follow one another, not a burst of them.

Why: measured over 2026-11-26 to 2026-11-29, 27 of 41 main runs re-ran a tree a full-tier batch had passed: about 5,300
runner-minutes, more than all branch runs, and the largest share of what batches waited on (#2625). The same tree is the same
files, so the batch's run is the same evidence. What is lost: that commit gets no bundle artifacts of its own (the batch's run
has them).

- **The record.** The skipped run's `changes` check carries a notice, "Ran no job: run <id> on <branch> passed the full tier on
  this exact tree." That run is the evidence; nothing searches for another.
- **The main guard** reads the skipped run as green: it concluded `success`, and it can only follow a green commit. It
  finishes in seconds, so it adds next to nothing to the unfinished runs the queue waits on (`queue.guard.maxMainRuns`).
- **The release** reads the named run in place of the push run where the push run finished, with no check failed or still
  running, and skipped the full tier. Not green: a job skipped at its `if:` reports under its workflow name with
  `${{ matrix.… }}` unfilled, so the matrix checks the required set names (`verify (vitest 1/3)`) are never reported on a run
  that ran no job, and it reads as pending (`tooling/fixtures/skipped-push-run-checks.json`: such a run's checks, as GitHub
  listed them). `release_status`, `rehearse`, `tag` and `approve` check that the run stands for the commit's tree (as `changes` did:
  `standsForTree` on both sides, held together by `tooling/ci-same-tree.test.ts`), then judge that run alone by the same rules
  (every required check of the commit's own workflow reported and passed, `full tier` included), and name it. A red, cancelled
  or unfinished push run is never replaced. `approve` asks for the full tier too, not green alone, since a push run that
  skipped is green without it.

### The release commit (#1350)

The merge queue lands a change every 15 to 30 minutes, so by the time a release is checked and rehearsed, main has moved
on. A release does not wait for main's head: the **release commit** is the newest commit of main's first-parent history
since the newest tag whose own push run of CI is fully green, the full tier included (the board looks through the newest
20). A push run that ran no job counts through the run it names ([above](#mains-run-on-a-tree-a-batch-passed)). `rehearse` and `tag` take it by default, or a `commit` of that history with such a run, from any checkout of the
repository (it must be clean; its branch and how far it is from main do not matter, as the tag is pushed by commit from
GitHub's history). The gates are that commit's: its own push run of CI fully green, a successful rehearsal of the version on
it or on its rehearsal branch at a commit with the same tree, the version untagged and after the last tag. What lands
after it does not matter: not its CI, and not a rehearsal of main's head (only runs on the release commit itself, or on the
rehearsal branch at a commit with the same tree, count; a run on main's head does not, even with the same tree). The notes
and `release_status` list what merged from the last tag to the release commit as this release, and what came after it
apart as "Not in this release". `release_status` names the release commit and how many commits behind main it is.
When main has moved on, `rehearse` pushes the release commit to `release.branchPrefix` plus the version and runs the
workflow there (a workflow is dispatched on a branch, not on a commit); a branch left over with another tree is refused,
not moved. Once the tag is pushed, a branch the board made at the release commit is deleted.

### Release CI evidence

Release CI reads only GitHub Actions check suites belonging to the configured CI workflow files, matching their run's
commit and the push event on main: a batch's run of the same workflow (a manual run on a `queue/batch-N` branch) is not
main's own, except where main's push run ran no job: then the run it names ([above](#mains-run-on-a-tree-a-batch-passed)). Release/rehearsal checks with the same job names cannot replace build checks; check names alone are not
evidence of their source. A failing check on the commit blocks, and every call reads CI again.

Tagging does not authorize publication. Before every `npm-publish` approval (platform jobs and the later shim job),
`approve` requires CI on the tagged commit, using only the tagged commit: its **own** CI green, the full tier included (or
the same-tree run above). No pull request's run stands for it. Unrelated later commits on main do not gate platform or shim approval and cannot strand a partially
published release. Pending or absent CI, and failed CI, refuse approval, and tagged `release_status` explains this gate
before suggesting approval. Direct approval in GitHub's UI is outside this tool's enforcement.

A cancelled build refuses approval with the tagged SHA and a recovery command:
`gh run rerun <run-id> --repo ijun17/centralu`. The tag stays on that commit. Once the new attempt succeeds, approval
accepts it; an older cancelled attempt cannot override the newer success. Tagged status shows the same recovery
instructions.

`ci_status` with a ref also filters checks to the configured build workflows, so newer passing release checks cannot hide
a failed build. PR merge checks retain their existing behavior.

## One-time setup

1. Create an npm token with **Bypass 2FA** (npmjs.com → Access Tokens → Granular). What the
   UI used to call an *automation* token is now this checkbox. A publish-type token still
   demands a one-time code, and a workflow has nobody to type it: the first release found
   this as a bare `EOTP` after a full build (#29).
2. Repo → Settings → Environments → **New environment** named `npm-publish`. Add yourself
   as a required reviewer. Add the token there as the secret `NPM_TOKEN` — in the
   environment, not at repo level, so no other workflow can reach it.

## Releasing a version

The project board app (`.centralu/apps/project-board`) carries these steps as tools (#386):
`release_status` says where the release stands and what is next, and `release` takes `step`
`rehearse`, `tag` or `approve`. Each step is for a login with maintain or admin
permission, checks everything first (for a tag, a clean checkout and the release commit, #1350; green CI on it,
the version untagged, a successful rehearsal before the tag) and refuses with every reason, and
does nothing without `confirm: true`. The board's "Release" dialog shows the same state.

Before rehearsing, wait for main's checks with
`node .centralu/apps/project-board/bin/wait-checks.mjs --ref main` (a commit SHA works too).
The ref is resolved once; output includes its pinned SHA, such as `repo@main (abc1234)`.
It allows workflow runs to register and waits for active runs to complete before deciding
on checks, including jobs that register late.
A pull request's checks are waited on the same way, with the pull request's branch or head SHA as `--ref`, run in the background.
The default deadline is 90 minutes; use `--timeout-minutes <minutes>` to change it. Waiting for approval (`waiting` or `action_required`) ends immediately with an
action-needed message. No workflow runs and no checks for two minutes means "nothing to wait
for". Cancelled runs have their own outcome; "superseded by a newer push (cancelled)" is shown
only when a newer run on the same workflow, branch, event, and repository has a different SHA.
A failed `gh` request gets three retries after 1, 2, and 4 seconds. Polling, retries, and `gh`
subprocesses all share the overall deadline.

| Exit | Meaning |
|---|---|
| 0 | Checks passed |
| 1 | Checks failed |
| 2 | Invalid arguments or GitHub error after retries |
| 3 | Approval or other action required |
| 4 | Nothing to wait for after the registration grace period |
| 5 | Cancelled, with supersession reported when confirmed |
| 6 | Overall timeout |

Release tools still enforce the required-check set.

The steps by hand:

1. **Rehearse.** Actions → `release` → Run workflow, `dry_run` left checked, `version` the next prerelease after the
   newest tag (left empty, the guard counts it up). Run it on a commit of main whose own push run of CI is fully green
   (the release commit, #1350): it builds every platform, packs every package and publishes nothing. The board's
   `rehearse` does that, from a branch at the release commit once main has moved on. `guard` checks the ref only for a tag
   push, so a dispatch on any branch rehearses (`scripts/release-guard.mjs`, run by `tooling/release-guard.test.ts`);
   publishing from a branch is refused by the `npm-publish` environment's branch policy (main and `v*` only). It asks for
   no approval: `npm pack` needs no token, and gating a rehearsal costs an approval per attempt — three were spent that
   way on the first release.

   Read the `npm pack` output for each package. The shim job ends with a yellow warning that
   the platform packages are not on the registry at this version; that is the truth about a
   rehearsal, not a fault.

2. **Tag it.** The tag is the release:

   ```bash
   git tag -a v0.1.0-beta.3 -m "Centralu 0.1.0-beta.3" <release commit> && git push origin v0.1.0-beta.3
   ```

   `release.yml` checks the tag against the previous release before anything is built, so a tag on
   the wrong commit costs seconds rather than four Rust release builds. To fix:
   `git push --delete origin <tag>`, correct, tag again.

3. **Approve.** Publishing waits on the `npm-publish` environment. GitHub asks twice: once
   for the four platform jobs, which wait together, and again for the shim job after all of
   them have succeeded. That second approval is the last moment anything is reversible.

   The board's `approve` checks its gate each time: the tagged commit's own CI green, and
   before the shim also every other job of the run succeeded and every platform and host-only
   package on the registry at this version, published from the tagged commit (`gitHead`).
   With `wait: true` (and `confirm: true`) it waits for that gate and approves the moment it
   passes, instead of a person noticing later (#1035: 5–6 min before the platforms and 14
   min before the shim on 0.1.0-beta.26). It waits up to `waitMinutes` (default 45, at most
   60), and a timeout approves nothing and says what it was still waiting for. What cannot
   pass by itself (failed CI, a failed platform job, a package from another commit) refuses at
   once, as without `wait`. Call it once after the tag and once more after the platform
   approval; both approvals stay.

   The gate reads the tagged commit's required checks from that commit's own `build.yml`, not
   main's: a job main gained later never reports on the tagged commit. A required check still
   missing once every build run on that commit completed refuses at once. A wait approves only
   what its first read found: the version, the tagged commit and the release run; if any of
   them changes, or GitHub lists no waiting job yet (so it cannot tell the platforms from the
   shim), it does not approve. A cancelled call approves nothing.

4. Verify from a machine that has never had it: `npm i -g centralu@beta && centralu`.

### The tag scheme (#1501)

Three full CI runs per release (main after the last merge, the bump PR, main again on the bump's squash) become one:
the version is stamped at build time from the tag, so no file carries it and no bump PR or bump commit exists. The tag
goes on a commit of main that is already fully green. The design and its review are on #1501. **This repository is on
the tag scheme** (`brand.ts` importing the version); the version-bump path of releases up to 0.1.0-beta.37 is gone (#1143).

- **Where a build's version comes from.** Git holds none. `scripts/app-version.mjs` resolves it: `CENTRALU_VERSION`,
  else the newest `v[0-9]*` tag reachable from HEAD, else a packaging build refuses (a shallow checkout, a fork). The
  carriers are committed as the placeholder `0.0.0-dev` (`tooling/brand.test.ts` fails on a stamped one):
  `packages/protocol/src/version.generated.ts` (`APP_VERSION` for the UI, the host and the scripts),
  `tauri.conf.json`, `apps/desktop/package.json`, `Cargo.toml` and `Cargo.lock`, and every
  `packaging/npm/*/package.json` with the shim's pins. `scripts/stamp-version.mjs` writes the version into
  `version.generated.ts`, `tauri.conf.json` and the npm manifests, and `--restore` puts the placeholder back.
  `release-npm.mts` runs `pnpm verify` on the tree as committed, at the placeholder and without `CENTRALU_VERSION` (the
  guard tests expect the placeholder: stamped first, 17 of them failed on every Linux job of the beta.38 rehearsal), then
  stamps, before the build, and signs the content manifest with that version (`verifyThenStamp`, `scripts/release-verify.mjs`); `pnpm app` (`scripts/app-build.mts`) stamps, builds and restores, also on failure or
  Ctrl-C; `local-update` stamps its disposable clone. `bundle.mjs` does not call a tree dirty for those version
  fields alone. Nothing is compiled into Rust: the window reads the stamped `tauri.conf.json` at run time
  (`package_info()`) and passes it to the keeper as `--app-version`, which a keeper running a built host now requires.
  `pnpm dev`, `pnpm host`, `pnpm app:dev` and the tests run with `0.0.0-dev`: such a host is `dev`, installs
  nothing on linked machines, never installs a release by itself whatever "Automatic updates" holds (`installsByItself`),
  and its update line shows the latest release as newer.
  `version.generated.ts` is committed, not gitignored and written at install as first designed: `pnpm pre-pr`
  type-checks in worktrees that never install, where a missing file would fail. The stamper is `.mjs`, since
  `bundle.mjs` runs it under plain node. CI's `bundle` job fetches the tags and stamps the newest one before building,
  so its artifacts carry the release their commit was cut from (a fork without tags keeps the placeholder).

- **Which commits.** `release.yml`'s guard (`scripts/release-guard.mjs`) reads `brand.ts` with `sourceScheme`
  (the board's `versions.mjs`, from `project.json` `release.source`). The tag scheme needs positive evidence: the line
  importing `APP_VERSION` from `./version.generated.js`, or no `APP_VERSION` in the file at all. A literal `APP_VERSION`,
  or any other declaration (other quotes, a type annotation, a computed value), stops the run: guessing "tag" would let a
  tag of any version publish. The board reads each commit it would release with the same function.
- **Only a tag push publishes.** A manual run is always a rehearsal, whatever `dry_run` says: a
  manual publish of a free version would leave it on npm with no tag. A rehearsal builds its `version` input, or the next
  prerelease after the newest tag, and is named `rehearse <version>` (`run-name`) so the board can tell which version it was.
- **What the guard holds a tag to** (the tree no longer ties a run to a version, so a tag pushed by hand meets these too):
  it is the newest `v[0-9]*` tag; the previous one is an ancestor of the tagged commit; the checkout is not shallow (the
  guard's has the whole history, `fetch-depth: 0`: a shallow one shows no previous tag, and the checks against it would
  pass unasked); the commit is on the default branch; the version is after every version of `centralu` on the registry,
  and with no previous tag visible the registry has none; the previous version's `centralu` is on the registry (two
  tags at once would race for the dist-tags); and `centralu@<version>` is absent, or from this very commit (a re-run of
  the same release). The guard's `version` reaches the platform and shim jobs as `CENTRALU_VERSION`, at job
  level so `pnpm install` sees it too.
- **The board.** `release_status`, `rehearse` and `tag` take the next prerelease after the newest tag (or
  `version`) and the newest commit of main since that tag whose own push run of CI is fully green, the full tier
  included (or `commit`), passing over a commit whose `brand.ts` still declares the version (the guard would refuse a
  tag there, and its number would be spent). Both refuse while the newest tag is not released yet (its run has not
  succeeded and its shim is not on the registry), which the guard would refuse too. `tag` needs a successful rehearsal of that version on that commit (or its tree), and pushes an
  annotated tag whose message is the notes: with no bump PR, the tag is where they are kept (owner default, 2026-10-24:
  no GitHub Release). `approve` reads only the tagged commit's own CI, which was green before it was tagged; the shim's
  gate is unchanged. Status follows the newest tag until its release run succeeded or its shim is on the registry.
- **Remote dev builds** (`pnpm remote-dev`) are cut from the newest release tag reachable from the working copy's HEAD
  there, as `app-version.mjs` resolves a local build: `<tag>.local.N`. A clone without its tags is refused with a
  pointer to `git fetch --tags` (a commit from before the switch still carries its own version, which is taken then);
  the placeholder is never a base, since `0.0.0-dev.local.N` would be older than every release. Hubs from before the
  switch refuse such a working copy outright: the script that runs there is the hub's.

### What the job graph guarantees

```
guard ── verify (each target × part) ──┬── linux-x64 (ubuntu-22.04) ──────┐
                                       ├── linux-arm64 (ubuntu-22.04-arm) ─┤
                                       ├── darwin-arm64 (macos-15) ────────┤
                                       └── win32-x64 (windows-2022) ───────┴── centralu (shim)
```

`verify` is one matrix: `pnpm verify` in parts on each target's runner and the shim's (#2723). Every platform job and
the shim need all of it, so nothing is built for a release or published before every part on every runner passed
(skipped only on a tag a green rehearsal of the same tree already verified, #1042).

The shim pins its platform packages at an *exact* version, so it may only go out once every
one of them is already on the registry. `needs` on the matrix job means **every** entry
succeeded — which keeps being true when a platform is added, without anyone remembering to
update it. `scripts/release-npm.mts` re-checks the registry itself before publishing the
shim, so the graph is the first line of defence rather than the only one.

`tooling/release-workflow.test.ts` holds the matrix and the shim's `optionalDependencies` to
the same list, in both directions: a pinned platform with no job to build it strands a
half-published release, and a job for a platform the shim never pins ships users a launcher
that cannot find its own app.

### When a job fails halfway

Nothing is undone, and nothing needs to be. **Re-run the failed jobs from the same run**: a
platform job re-runs its own build and publish, and the shim job re-runs on its own once every
platform is green.

A re-run finishes the release rather than tripping over it. Before each publish,
`release-npm.mts` asks the registry for that exact version (`scripts/release-registry.mts`):

| On the registry at this version | What the job does |
|---|---|
| Nothing | Publishes |
| A package whose `gitHead` is this commit | Skips it: an earlier attempt of this release published it. Moves the dist-tag again, which changes nothing if it was already moved |
| A package from another commit, or one npm recorded no commit for | Stops before publishing anything more: the same version from other code. Bump to the next prerelease |

npm records the commit a package was published from as `gitHead` (every package of 0.1.0-beta.14
names the release commit). The tarball's integrity cannot stand in for it: a rebuild is not byte for
byte the same (the macOS bundle is signed again, the AppImage carries build times), so "the same
integrity as what was built" would never hold on a re-run. Before this, a job that published one
package and failed after it failed again on every re-run (`EPUBLISHCONFLICT`), and the shim could
not go out without a bump.

The shim job waits for the registry: it asks for every platform and host-only package at this
version immediately, then up to twenty more times, 30 s apart (ten minutes of waits). The
0.1.0-beta.18 shim exhausted the previous nine waits (4 min 30 s) before the packages appeared;
this matches the update installer's ten-minute retry window (#586). A rehearsal asks once and
warns, since it published nothing.

### Publishing by hand

Still supported, and still the fallback if Actions is down. On an Apple Silicon Mac:

```bash
pnpm release:npm                       # rehearsal: build, copy, verify, npm pack
pnpm release:npm --publish             # publishes @centralu/darwin-arm64, then centralu
```

By hand, the content manifest (below) is signed with a throwaway key and the script says so: the
signing key exists only as a GitHub secret. That is harmless only while the shell the release carries
is unpinned (the window never opens one); once `shell.lock` pins a shell, a publish with a throwaway key
stops before anything is published, so a darwin release has to come from `release.yml`.

Linux and Windows have to come from CI first (`release.yml` on a tag push: a manual run never publishes), because the second command refuses to
publish the shim while any pinned platform package is missing from the registry at this
version.

A release build produces only the `.app`, not the `.dmg` the plain `pnpm app` build also
makes. That is deliberate twice over: a release should build what it publishes, and the
DMG step is the one that can fail for reasons unrelated to the code — Tauri's
`bundle_dmg.sh` drives Finder through `osascript`, so a shell with no GUI session behind
it (an agent, an ssh session) is denied Automation access and exits 64. Losing a release
to that, with a correctly built and signed `.app` already sitting there, is not a trade
worth making. PR and main CI now also build only the `.app`; the default local Tauri
configuration still includes the `.dmg`, but neither CI nor the npm release ships one.

Flags:

| Flag | What it does |
|---|---|
| `--skip-build` | reuse the bundle already in `target/release/bundle` |
| `--otp=123456` | a one-time code, for an account with 2FA and a token that asks for one |
| `--platform-only` | the platform package, not the shim — what each platform job runs |
| `--shim-only` | the shim, nothing else. Needs no bundle and no particular host, so it runs anywhere; the registry check is what keeps it last |
| `--also-latest` | also point the `latest` dist-tag at this prerelease |

`--also-latest` is on by default in `release.yml` and needs to be **turned off at 1.0**. It
exists because `latest` is empty while no stable release exists, and `npm i -g centralu`
(no tag) then fails outright with "No matching version found for centralu@latest". Once a
stable release exists, moving `latest` onto a prerelease hands betas to everyone who asked
for stable: change `also_latest=true` in the workflow's `guard` job and the input's default
to `false` at the same time as the 1.0 bump.

## Host-only packages

`@centralu/host-<platform>` is the bundled host and nothing else, for each platform a hub installs
Centralu on over ssh ([plans/remote-hub.md](plans/remote-hub.md) §10.2, owner decision 2 of §10.9):
the platforms `packaging/remote-runtime.json` pins a Node for, today `linux-x64`, `linux-arm64` and
`win32-x64`. macOS has none: a hub does not install on a Mac.

**Why.** The installer used to fetch the platform package and delete the window after unpacking. On
Linux that was an 88 MB download (the 81 MB AppImage) to keep 12 MB, which cost 9 of the 16 seconds
of an install in WSL (§10.7 of the plan). The host-only package is about 3.7 MB packed (measured
with `npm pack` on a bundled host; 11.6 MB unpacked), so a Linux install downloads about 84 MB less
and a Windows one about 2.5 MB less (`centralu.exe`).

| Who | What it does with them |
|---|---|
| `release-npm.mts`, in the platform job of that platform | Copies `src-tauri/resources/host` (what the build just bundled, the same folder the platform package's host comes from) into `packaging/npm/host-<platform>/host/`, checks it (`scripts/host-package.mts`: `main.mjs`, `bundle-info.json` for this platform, both native modules, `conpty.node` and the ConPTY it loads (`conpty/conpty.dll`, `conpty/OpenConsole.exe`) on Windows, `remote-runtime.json` equal to the pin, `files` exactly `["host"]`, nothing of the window), and publishes it **before** the platform package. Until #1895 step 4 PR 7 a Linux package also carried the AppImage's `centralu-keeper` beside `host/` for [plans/remote-keeper.md](plans/remote-keeper.md) §7 step 1, which nothing ever started; that plan is closed |
| The shim job | Will not publish the shim until every host-only package is on the registry too, though the shim does not pin them |
| The hub's installer (`machines/install.ts`) | Reads `@centralu/host-<platform>@<v>` from the registry and checks its signature; installs it beside the `centralu` package. Only when the registry answers 404 (a version published before these packages existed) does it take the platform package instead, as before. A signature that does not check out refuses, as for any package |
| The shim, in a managed install (`findHostEntry`, `platform.mjs`) | `centralu serve` looks for the host in the platform package first (an npm install), then in `@centralu/host-<platform>/host/` |

**Not pinned by the shim.** An npm install already gets the host inside its platform package, so
pinning these too would download it twice. The exact pin the installer relies on is the version
itself: it asks for `@centralu/host-<platform>` at exactly its own version, and the release
publishes it from the same commit and build as the platform package. `tooling/host-package.test.ts`
holds the package folders, the Node pin's platforms, the shim's table and the installer's name to one
list; `tooling/release-workflow.test.ts` holds that every one of them has a platform job.

**Why first in the job.** A new package name is the publish most likely to be refused (a token that
may publish only the existing packages). Refused first, it leaves nothing of that platform published;
the re-run rule above then finishes the job once the token is fixed.

## The content manifest (#440)

The darwin job also stages the bundle's host and its `centralu-keeper` into
`apps/desktop/src-tauri/target/release/content/` and writes a signed `content-manifest.json` there
(`scripts/content-manifest.mts`, formats in [security-boundaries/signed-content.md](security-boundaries/signed-content.md)). That folder is then copied into the bundle as `Contents/Resources/content/`, which the shell
verifies and starts the keeper from ([plans/thin-shell.md](plans/thin-shell.md) §10.2, next section).

- A rehearsal signs with a key generated in memory. A publish runs with `--require-content-key`, signs
  with `CONTENT_SIGNING_KEY` from the `npm-publish` environment, and checks the result against
  `packaging/shell/keys.json` **before** anything is published, so a secret that does not match the
  public key stops the release while it is still reversible.
- The manifest and its signature are kept as the run's `content-manifest-darwin-arm64` artifact. That
  upload cannot fail the job.
- To check one by hand: `pnpm exec tsx scripts/content-manifest.mts verify <folder>`.
- The writer and the verifier are held to each other by one fixture: content-verify's `tests/writer.rs`
  verifies `tests/fixtures/writer/content` as signed, and `tooling/content-manifest.test.ts` checks the
  writer still produces those bytes. After a deliberate format change, sign it again with a throwaway key
  (`pnpm exec tsx scripts/content-manifest.mts sign apps/desktop/content-verify/tests/fixtures/writer/content --app-version 0.0.0-fixture.1 --platform darwin-arm64`)
  and put the public key it prints in the fixture's `key.pub`.

## Local maintainer updates (#610)

`pnpm local-update` normally builds and installs macOS arm64 content on the maintainer's
selected machine. Only `content-manifest.json` (at most 60,000 UTF-8 bytes) is sent to
`.github/workflows/local-content-sign.yml`; the command uploads no executables. This is
an intended workflow, not a machine restriction: a signed manifest and its matching files
can be copied to any other `darwin-arm64` machine trusting the key with a lower highest-seen
version. The signature is not machine-bound. Full npm releases remain the public update path.

```bash
pnpm local-update --plan        # read the installed version and check the version bounds
pnpm local-update --dry-run     # local build + throwaway signing; no dispatch or install
pnpm local-update               # build, dispatch, wait for approval, verify, install
# For a copy running from a different location:
pnpm local-update --target /path/to/Centralu.app
```

The default target is `/Applications/Centralu.app`, exactly the copy `centralu install`
replaces. The command builds in a disposable checkout below the system temporary directory,
stamps the local version into the UI/host, Rust workspace and Tauri bundle, and runs the
release's `tauri build --bundles app` path (including host and frontend bundling). It reuses
a temporary Cargo cache for incremental updates. Dirty and unpushed source is allowed:
the signed manifest records the original commit and dirty flag, base version, reported
installed version, next release bound and a unique request id. Generated local version
changes do not change that original dirty flag. The tracked and nonignored untracked files
are copied; ignored build inputs are not. Keep the checkout still while the snapshot is taken.
No host is launched and any build subprocess receives a temporary `CC_DATA_DIR`.

**Version bounds are enforced twice**, before building and immediately before installing:
`<current>.local.N` must be strictly above the installed copy and below the next release.
For example, `0.1.0-beta.20 < 0.1.0-beta.20.local.1 < 0.1.0-beta.21` under the existing
SemVer rules. `N` is positive and increments from the installed local copy; `--version`
can request an explicit counter. Moving from `beta.19.local.128` to a `beta.20` checkout
starts at `beta.20.local.1`. The next release increments the final numeric release
identifier (`beta.20` → `beta.21`). Invalid versions, the old `-local.N` spelling,
equal/older candidates and candidates at or beyond the next release are refused. This
format needs a prerelease base: appending `.local.N` to a stable `1.2.3` is not SemVer
and is refused rather than changing the shell/keeper's version rules.

The command dispatches from `main`, so the workflow must first be merged there. A tiny job
validates the JSON and uploads only those exact bytes; its summary shows the manifest hash,
version and reported source provenance. It allows only format 1, shell 1, `darwin-arm64`,
a bounded sorted file list containing the keeper and required host entry points, safe paths,
file sizes, SHA-256 hashes and executable bits. Both validation passes read the base from
the checked-out main commit: the newest release tag reachable from it (`readReleaseBase`,
#1501; both jobs check out the whole history for its tags), require the reported base to match
it, and derive the next release and upper bound from it. The local build takes the same base. Uploaded claims cannot
choose a future base such as `beta.999`. The signing job validates again after download,
then uses `signatureBytes` in `scripts/content-manifest.mts`, the same Ed25519 routine as
`release.yml`. It installs no dependencies and executes no uploaded code. The unmodified
workflow checks `GITHUB_REF == main` for real signing, uses the existing `CONTENT_SIGNING_KEY`,
and waits on `npm-publish` approval. That check in workflow code is advisory; the enforcement
is the environment's deployment policy, which since 2026-10-13 admits only the `main` branch
and `v*` tags (a repository setting, not in this repository's files). A branch carrying an
edited workflow cannot receive the key even after approval. Keep that policy if the
environment is ever recreated.
No npm token or private key reaches the local command; no shell identity, public keys or
keeper trust rules change.

**Local content signing (#610).** Whoever can dispatch on main and approve `npm-publish` can
get arbitrary unreviewed dirty-tree code signed with the release key. The manifest's commit,
dirty flag and installed version are self-reported; the signature proves the listed hashes,
not a reviewed source checkout. Approval is exercised with the owner's `gh` token. The
reviewed environment has one required reviewer, allows self-review, and lets administrators
bypass protection: dispatch and approval can use the same token. A local signature is not
machine-bound and verifies with the matching files on any `darwin-arm64` machine trusting
the same key whose highest-seen version is lower. See [Signed content](security-boundaries/signed-content.md#local-content-signing-610)
for this trust boundary.

The command prints the run URL and waits; it never approves itself. The maintainer or their
agent reviews the validation job's summary and approves the pending deployment:

```bash
gh api repos/ijun17/centralu/actions/runs/RUN_ID/pending_deployments
# Use the npm-publish environment id from that response:
gh api --method POST repos/ijun17/centralu/actions/runs/RUN_ID/pending_deployments \
  -F 'environment_ids[]=ENVIRONMENT_ID' -f state=approved \
  -f comment='Approve the reviewed local content manifest'
```

Only `local-content-signature` is downloaded. The command verifies the exact manifest and
all local files against `packaging/shell/keys.json`, carries the existing pinned shell from
`shell.lock`, stages and checks the bundle, then copies it with `ditto` and the npm launcher's
atomic swap. Rejection, a failed run, a mismatched signature or a newly installed higher
version stops before replacement. The command keeps build artifacts in the temporary folder
it prints. An interruption may leave its `lock` directory: remove only that directory after
confirming the previous command has ended. The app and keeper are never stopped by the command.

A window running from the replaced target checks its bundle on focus and every five seconds
while visible and offers **Apply now**, even without an npm install event. Automatic apply
keeps the existing setting and idle/typing checks. Existing keeper verification and handoff
still decide what runs.

**Applying this change for the first time.** A window built before this PR only checks the
bundle after the host reports an npm install (`restart_required`). A local install emits
no such host event, and replacing files on disk cannot replace the UI code already loaded
in that window. If it already offers **Apply now**, use that button: no separate bootstrap
restart is needed. Otherwise load the newly installed window once by closing and reopening
it. With agents active, first enable Settings → Background → **Keep agents running after
Centralu quits**, and use **Quit**, not **Quit completely**; otherwise wait until they finish.
The reopened window attaches to the existing keeper; use its **Restart into this build** action
to apply the new keeper/host. This is the first application of the new window code, not an
additional **Restart completely**, a shell rebuild or a permission reset. Subsequent local
installs are detected by that window and offer **Apply now**. There is no existing CLI or
app-link endpoint for requesting the old window's relaunch; the command does not force it
to exit or forge an npm-install event.

To rehearse the workflow without the real key after it is available on the default branch:

```bash
# Use the manifest path printed by the local dry run; preserve its exact bytes.
node --input-type=module -e 'import {readFileSync} from "node:fs"; console.log(JSON.stringify({manifest:readFileSync(process.argv[1],"utf8"),dry_run:"true"}))' \
  /temporary/build/content/content-manifest.json | gh workflow run local-content-sign.yml --ref main --json
```

`dry_run` defaults to true, skips the environment and its secrets, signs with an in-memory
throwaway key, and verifies the signature inside that process. Its artifact is deliberately
untrusted and cannot be installed by `local-update`. A real signing refuses a ref other than main, but
that check is advisory: what keeps the key to main is the signing environment's deployment branch rule
on GitHub. CI steps can also be rehearsed locally:
`node --experimental-strip-types scripts/content-manifest.mts sign-local /temporary/content-manifest.json --dry-run`.

## The Node remotes run (#82)

A host the hub installs on another machine runs on a Node the hub downloads there, not on that
machine's own ([plans/remote-hub.md](plans/remote-hub.md) §10.2; Node 24 LTS, owner decision of
2026-10-08). `packaging/remote-runtime.json` is the one place it is named: the exact version, the
SHA-256 of the archive for each platform the installer serves (`linux-x64`, `linux-arm64`,
`win32-x64`), the releaser whose key signed that release's `SHASUMS256.txt`, and the
`nodejs/release-keys` commit that key is read from.

| Who | What it does with the pin |
|---|---|
| `release.yml`, `guard` job | `node scripts/node-pin.mjs`: fetches that version's `SHASUMS256.txt` and its `.sig` from nodejs.org, checks the signature with `gpgv` against the pinned releaser's key, and fails the release before anything is built if a pinned hash differs |
| `bundle:host` | Copies it beside `main.mjs` as `remote-runtime.json`, where the hub's installer reads it |
| `release-npm.mts` | Fails a package whose host carries no copy, or a copy that differs from the pin |
| `build.yml`, `host-tests-remote-node` | Runs the host, protocol and launcher tests on that version, on Linux and Windows, beside the jobs on Node 22 |

**Moving it** (a Node 24 security release, say): `node scripts/node-pin.mjs --set 24.x.y`. It reads
the current key list of `nodejs/release-keys`, checks the new `SHASUMS256.txt` against it, and writes
the pin with the signer and the commit it used. Review the diff (the signer should be a name in that
repository's README), and let CI run the host's tests on the new version in the same pull request.
Another major is a decision, not a bump: `NODE_MAJOR` in the script refuses it.

## The macOS shell (#440)

The shell (`apps/desktop/src-tauri/shell`, [plans/thin-shell.md](plans/thin-shell.md) §3) is not built
by `release.yml` and not built per release. macOS identifies it by its cdhash, so its bytes are built
**once per shell version** and pinned; every new shell version asks every person for their permissions
again.

**What a darwin release carries** (`scripts/bundle-stage.mts`, called by `release-npm.mts` after it
copied and checked the bundle, before anything is packed):

| In the bundle | What it is |
|---|---|
| `Contents/Resources/shell/Centralu.app` | the shell the window installs into `<data>/shell/` |
| `Contents/Resources/shell/shell.json` | `{ "format": 1, "version", "tree", "pinned" }`: the shell version, the hash of the shell's files the window checks its copy against, and whether these bytes are the ones `shell.lock` pins |
| `Contents/Resources/content/` | the signed content: `centralu-keeper`, `host/`, `content-manifest.json` and its `.sig` |

- **A publish** takes the asset `shell.lock` pins for the source's shell version: downloaded, its zip's
  sha256 and the bundle's cdhash checked against the entry, marked `pinned`. A pinned shell refuses
  content signed with a throwaway key, so such a publish stops.
- **Without a lock entry**, in a rehearsal, and in `pnpm app`, the shell is built on the spot
  (`cargo build -p centralu-shell --release`) and marked unpinned. The window neither installs nor opens
  an unpinned shell: it starts the keeper directly, as before, and writes why to `keeper.log`. A publish
  says so in a warning. Until shell v1 is in `shell.lock`, releases therefore behave as before the shell.
- After copying both in, the bundle is signed again ad hoc, keeping what the bundler set (identifier,
  entitlements, flags, hardened runtime), without `--deep`, so the shell and the keeper keep their bytes;
  then the content in the bundle is verified again and must still have the manifest that was signed, the
  shell's files must hash to `shell.json`, and `codesign --verify --deep --strict` must pass.
  `tooling/bundle-stage.test.ts` stages a made-up bundle the same way on every macOS test run.
- A `.dmg` made by the default local `tauri build` precedes this staging and carries neither.
  CI no longer creates it; nothing ships it.

Publishing a shell version (shell v1 is the first):

1. The source says the version: `SHELL_VERSION` in `shell/src/lib.rs` and `CentraluShellVersion` (and
   `CFBundleVersion`) in `shell/Info.plist`, merged on `main`. `tooling/shell-bundle.test.ts` keeps them
   equal.
2. Before building it for good, run the spike's probe against a local build of the shell
   ([spikes/2026-10-thin-shell-tcc.md](spikes/2026-10-thin-shell-tcc.md)): a keeper it starts is judged as
   the shell, grants hold after the shell exits, and the shell is not listed as "not responding"
   (`lsappinfo`, Activity Monitor) while it waits. This is the one check that goes through LaunchServices
   and real permission prompts, so it is done by hand.
3. Actions → **shell release** → Run workflow on `main` with that version. The `guard` job refuses a
   version that is already in `shell.lock` or already has a `shell-v<N>` release. The `build` job (macOS
   arm64, no cache) builds, ad-hoc signs, checks the signature, identity, architecture and linkage, zips
   reproducibly, and prints the zip's sha256, the cdhash and the `shell.lock` entry. `publish` creates the
   prerelease `shell-v<N>` (never marked latest) with the zip.
4. Add the printed entry to `shells` in `packaging/shell/shell.lock`, in a pull request. That entry is
   what every later release ships, and the first release with it is the one that switches people over:
   their windows install the shell and start the keeper through it, and macOS asks for the permissions
   once more, in the shell's name (plan §9 decision 5). Say so in that release's notes.
5. On the release that first carries it, check on a real Mac what the tests cannot (plan §10.2 "Checked
   by hand"): the shell is installed into `~/.centralu/shell/`, a fresh start goes through it
   (`[window] the shell started the keeper` in `keeper.log`), the window keeps focus, the Dock shows one
   icon, and Screen Recording granted once survives the next update.

Never rebuild a published version. If a run fails before `publish`, run it again. If the release exists
but its entry was never merged, nothing has shipped it: delete the `shell-v<N>` release and its tag, then
run again. Once an entry is merged, a fix is a new shell version.

`pnpm exec tsx scripts/shell-bundle.mts build --out <dir> --target-dir <dir>` makes the same bundle
locally (only for looking at it; a local build is a different identity to macOS). The CI checks of the
shell itself (unit tests and `scripts/shell-integration.mts`) run in the `keeper e2e` job.

## Adding a platform

1. Add an entry to `TARGETS` in `scripts/release-npm.mts` — bundle location, how to copy
   it, and the checks that prove the copy is intact, executable and the right machine.
   Do not skip a check because the platform has no equivalent; find what it was standing
   in for. (Linux has no code signature, so it checks the AppImage magic instead: the
   point of the signature check was "this file is what we think it is and is not
   truncated".)
2. Add `packaging/npm/<id>/package.json` with matching `os`/`cpu`/`files`. If a hub should install
   on it, also pin a Node for it in `packaging/remote-runtime.json` and add
   `packaging/npm/host-<id>/` (the host-only package, [above](#host-only-packages)), and teach the
   installer's preflight to name it.
3. Add it to `optionalDependencies` and `os` in `packaging/npm/centralu/package.json`.
4. Add it to the list in `tooling/brand.test.ts` so the version pin is enforced.
5. Teach the launcher to resolve and start it: an entry in `TARGETS` in
   `packaging/npm/centralu/bin/platform.mjs` (which `tooling/launcher-platform.test.ts`
   holds to the shim's pins), and whatever starting it takes in `centralu.mjs`.
6. Add it to the matrix in `.github/workflows/build.yml`, so every push builds it.
7. Add it to the matrix in `.github/workflows/release.yml`, so every release publishes it.
   Steps 3 and 7 have to land together — `tooling/release-workflow.test.ts` fails on either
   one alone, which is the point: a pin with no job strands a half-published release, and a
   job with no pin ships users a launcher that cannot find its own app.

## Windows (#14, W3)

All seven steps above landed together for 0.1.0-beta.8, for the reason the linux-arm64
section below gives: a pin can only be added in the change that publishes what it points at.

**The package.** `@centralu/win32-x64` (`os: win32`, `cpu: x64`) carries the portable folder
`build.yml` has uploaded since W1 (#307): `Centralu\centralu.exe` beside
`Centralu\resources\host\`. Tauri looks for its resources next to the exe when nothing is
installed, so the folder runs where npm unpacked it. ARM64 Windows with native Node skips the
package and the launcher says the platform is not supported yet; nothing is published for it.

**The release job.** `win32-x64` on `windows-2022` in `release.yml`'s platform matrix, under
the same `npm-publish` gate as the others. `scripts/release-npm.mts` runs it like any other
target, with three differences, each commented where it is made:

- It builds with `tauri build --no-bundle`. The NSIS installer is not what ships, and a
  release builds what it publishes.
- It runs `pnpm lint`, `pnpm depcruise` and `pnpm typecheck` instead of `pnpm verify`. The
  unit tests have known failures on Windows (the W2 list in #307). The full `pnpm verify`
  runs on the same commit on every other platform's runner and the shim's (the `verify` jobs), and
  no package goes out unless they all pass. Drop this exception when the W2 list is empty.
- Its checks read the PE header instead of a code signature and exec bit: `MZ` and `PE\0\0`
  (the file is what we think it is), the subsystem is GUI (a console-subsystem exe would open
  a console window on every start), the machine is x86-64, and `main.mjs`, `conpty.node`
  and `conpty/conpty.dll` sit beside it.

**What the launcher does on Windows** (`packaging/npm/centralu/bin/platform.mjs`, tested on
every OS by `tooling/launcher-platform.test.ts`):

| Command | What happens |
|---|---|
| `centralu` | Checks the registry for the WebView2 Runtime. If it is missing, prints the download link and exits instead of starting an exe that would end without a window. Otherwise starts `centralu.exe` **detached**, from the installed copy if there is one and from the npm package if not, and watches it for 3 s: an exe that exits nonzero in that time gets a message with the WebView2 link and the `host.log` path |
| `centralu install` | Copies the folder to `%LOCALAPPDATA%\Programs\Centralu` and writes a Start-menu shortcut (`%APPDATA%\Microsoft\Windows\Start Menu\Programs\Centralu.lnk`). The new copy is assembled beside the old one and swapped in by two folder renames, so a failed copy leaves the working install untouched. The swap works while the app runs (the old copy, still in use, stays as `Centralu.old-<time>` until a later install sweeps it); it is refused only while a process's working directory is inside the folder |
| `centralu update` | `npm i -g centralu@<latest>` (through the shell, because `npm` is `npm.cmd`), then refreshes the installed copy if there is one |
| Update in the app | The same two steps run by the host without a shell ([agent-host/lifecycle/updates.md](agent-host/lifecycle/updates.md)), then "Restart Centralu to finish updating". Builds up to 0.1.0-beta.12 fail here with `spawn npm ENOENT`; on those, `centralu update` in a terminal once |
| `centralu uninstall` | Removes the copy and the shortcut. Leaves `%USERPROFILE%\.centralu` alone |

Why a copy, like macOS, rather than a shortcut into the package, like Linux: Windows will not
replace a running program's files. With the app running from inside the npm package,
`npm i -g centralu@newer` fails with EBUSY. Running from the copy leaves the package free to
update. Either way the launcher says when Windows refused because the app is still running.

Detached is not optional. libuv puts every non-detached child in a job object that kills it
when the parent exits, so an attached app would close when the launcher returns or the
console window is closed. `windowsHide` stays off: it starts the process with SW_HIDE, which a
GUI program applies to its first window.

**Unsigned: SmartScreen.** There is no Windows code signing. SmartScreen keys on the
mark-of-the-web that browsers attach to downloads, and npm does not attach it, so an npm
install is expected to start without a prompt. That is the same reasoning as macOS
quarantine, but unmeasured on Windows. The CI artifact downloaded as a zip does carry the
mark. When SmartScreen does show "Windows protected your PC", click **More info → Run
anyway**. Smart App Control (on by default only on clean Windows 11 installs) can block an
unsigned exe outright with no such button; whether it does for this one is unknown.

**WebView2.** Windows 11 includes the runtime, and current Windows 10 usually has it. The NSIS
installer would install it; an npm install cannot, so the launcher checks first (the three
registry locations in Microsoft's distribution guide) and points at the Evergreen
Bootstrapper. If `reg.exe` cannot be run, the check answers "unknown" and the app starts
anyway, because a broken check should not block a launch.

**What has been run, and what is still unproven.** On Windows 11 (2026-10-08, a temporary
npm prefix): `npm i -g centralu`, `centralu install` with its shortcut, `centralu update` from
0.1.0-beta.10 to beta.12, and the in-app update path from beta.10 to beta.12, each with a
stand-in holding the running app's handles in the installed folder. Not run: an update with
the real app open (the stand-in was an exe and the host's native modules, not the app with its
WebView2), and paths against a long profile name (about 180 characters deep under a default
npm prefix, inside `MAX_PATH` for ordinary names).

## linux-arm64 (#29)

All seven steps above are done as of 0.1.0-beta.3. Three of them (1, 2 and 6) landed early,
because they cost nothing to have ready; the other four had to wait for the release that
publishes the package, for the reason below. The history is worth keeping: this is the shape
every *next* platform will have to move in too.

**Why the runner works, and why it is not just plugged in anyway.** GitHub hosts
`ubuntu-22.04-arm` — the same distro version as the `ubuntu-22.04` pin `build.yml` already
uses for x64, so pointing a matrix entry at it does not raise the minimum glibc for arm64
users the way an arm64 image at a newer distro would have. That label went GA for public
repositories on 2025-08-07
([GitHub changelog](https://github.blog/changelog/2025-08-07-arm64-hosted-runners-for-public-repositories-are-now-generally-available/)),
free, and GA for private repositories followed on 2026-01-29
([GitHub changelog](https://github.blog/changelog/2026-01-29-arm64-standard-runners-are-now-available-in-private-repositories/)) —
usable there too, but *not* free the way public-repo usage is: it draws from the plan's
included minutes and then bills per minute (Tauri's own CI guide independently points at
the same two labels: <https://v2.tauri.app/distribute/pipelines/github/>). `ijun17/centralu`
is a public repo as of this writing, where the runner is free, so `build.yml`'s matrix entry
was turned on (`bb403d1`) and the build is green (run 32381990293). It is written as a plain
matrix entry rather than something conditional on today's visibility, because `build.yml`
runs on every push and every PR with no human approving each run: **if the repo ever goes
private again, comment that entry back out first** — that is the one thing this paragraph
cannot do for you, and a visibility flip would otherwise turn into a silent bill.
`release.yml` is different: publishing is already gated behind the `npm-publish`
environment, so a human already has to choose to run it.

**Why it waited, and why 0.1.0-beta.3 is when it stopped waiting.**
`packaging/npm/centralu/package.json`'s `optionalDependencies` pin exact versions, and
`assertPinnedPlatformsPublished` in `scripts/release-npm.mts` refuses to publish the shim
while any pinned platform is missing from the registry at the release version. Pinning
`centralu-linux-arm64` on an ordinary day would therefore have wedged the *next*
darwin/x64 release behind a package nothing had built — the trap that guard exists to
prevent, aimed at this repo instead of at a user's install. The pin can only be added in
the same change that publishes what it points at, and `release.yml` is what makes that one
change: the arm64 job publishes the package, and the shim job does not start until it has.
That is why all four edits below landed in a single commit for beta.3, and why
`tooling/release-workflow.test.ts` fails on any partial state.

1. `"centralu-linux-arm64": "<version>"` (now `@centralu/linux-arm64`) in `optionalDependencies` in
   `packaging/npm/centralu/package.json` (`os` already listed `linux`).
2. `{ dir: 'linux-arm64', bundle: `${APP_NAME}.AppImage` }` in the `platforms` array in
   `tooling/brand.test.ts`, replacing the parked-package test.
3. `'linux-arm64': { pkg: 'centralu-linux-arm64', artifact: `${APP_NAME}.AppImage` }` in
   `TARGETS` in `packaging/npm/centralu/bin/centralu.mjs`.
4. The `linux-arm64` matrix entry in `.github/workflows/release.yml`.

**What is still unproven.** Run 32381990293 answered both of #29's build questions with
evidence: `node-pty` (no Linux prebuild at any architecture, so node-gyp compiles it on the
runner) and `better-sqlite3` both build on arm64, and the AppImage tooling produces a bundle
of a size consistent with x64. A green build does not prove it *launches*, and nobody has
started one — on either Linux architecture. That is the same thing already true of the x64
package shipped in beta.2, and the README says so on both.
