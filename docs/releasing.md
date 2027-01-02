# Releasing

How a version of Centralu reaches users, and the CI it passes first. Publishing is npm-only; there is no download page
and no update server.

## CI runner and action pins

- Every workflow names an explicit hosted runner label, matrix values included; `tooling/workflow-runners.test.ts`
  refuses `ubuntu-latest`, `macos-latest`, `windows-latest` and every retired macOS image. Native Linux bundles stay on
  the oldest Ubuntu the matrix uses, because the runner's glibc is the users' floor.
- An OS label pins the OS generation, not GitHub's weekly image revision. Try a new runner generation across the whole
  matrix in its own pull request before changing a pin. The Rust cache keys carry the runner image, so a runner move
  rebuilds every dependency.
- The oldest macOS the app runs on is not the runner's: `bundle.macOS.minimumSystemVersion` in `tauri.conf.json`, which
  the macOS builds repeat in their environment. `scripts/macos-minos.mjs` fails on any Mach-O file of the bundle or the
  staged package that asks for more, and `build.yml` fails on the linker's "was built for newer" warning
  (`tooling/workflow-runners.test.ts`).
- The arm64 Linux runner is free only for a public repository. If the repository ever goes private, comment out the
  `linux-arm64` entry of `build.yml`'s matrix first: `build.yml` runs on every push with nobody approving the bill.
- JavaScript actions are pinned to full commit SHAs. Each SHA stands in `tooling/action-pins.json` beside the version it
  is, and `tooling/actions-pinned.test.ts` fails on a `uses:` whose SHA is not the table's: move a pin in the workflow
  and the table together. When updating pins, read the upstream release notes and `action.yml`, and exercise the
  artifact upload/download pair together.

## The packages

`centralu` is a small launcher (the shim). It declares one platform package per supported platform
(`@centralu/<platform>`) as `optionalDependencies` with `os`/`cpu`, so npm installs exactly one bundle. The host-only
packages (`@centralu/host-<platform>`) are for remotes ([Host-only packages](#host-only-packages)).

- **The pins are exact versions, not ranges**, so the launcher and the app never drift apart. Every platform package must
  be on the registry at the version being released before the shim goes out.
- **A bundle is built only on the platform it ships to.** `scripts/release-npm.mts` refuses to package one it did not
  build there, because its checks (code signature, exec bit, machine type) read the real artifact.
- **Publishing is irreversible**: npm blocks unpublish after 24 hours. The release script rehearses by default and
  nothing publishes automatically.
- The Linux packages carry the bundled host a second time, unpacked as `host/` beside the AppImage, so `centralu serve`
  runs it without mounting the AppImage.

## What CI does

- `.github/workflows/build.yml` builds every platform on every full run, and uploads the bundles as artifacts. It is the only place a Linux build is exercised; GitHub's zip drops the exec bit, so `chmod +x` the
  AppImage after unzipping. On macOS it builds only the `.app` (`--bundles app`), never a DMG; Windows uploads the
  portable folder and the NSIS installer.
- **Two tiers.** A pull request runs the **quick tier**: `changes`, `verify` and its test shards, the Windows unit tests
  and the macOS tests. The **full tier**, every job, runs on a push to main, on a manual run
  (`workflow_dispatch`) and on a batch whose files reach every job.
  The `full tier` job passes only on a full run; a skipped job counts as passed, so that job is how the board tells the
  two apart.
- **A change lands after the quick tier.** The merge queue lands a pull request through a batch built on main, whose
  manual run asks for `tier: quick`. A batch also runs the checks its files can affect, decided by `ci-changes.mjs`:
  `verify` always; the bundles, the keeper end to end and the content verifier by their files; the OS test jobs with
  their whole lists, never narrowed to the tests a change reaches (a test reaches code by path as well as by import); the
  UI scenarios and ux tasks for every spec when the files reach the screen (`screenFiles`, held by
  `tooling/build-workflow.test.ts`), else the specs that import a changed file. Main's push run then runs the full tier,
  unless the batch did.
- **The whole runs once on a tree.** A batch whose files reach every job runs the full tier itself, so main does not
  repeat it on the same tree ([below](#a-tree-a-full-run-already-passed)). Main
  repeats it all the same when the change touches a build file, a lockfile or CI (`CACHED_BY_MAIN`): only a run on main
  writes caches that other branches can read. A batch of several
  lands one commit each, and only the last has the tree it passed: the runs of
  the ones before end themselves ([below](#a-commit-the-next-one-answers-for)). A fault that shows only now and then gets
  one look this way, not two.
- A batch whose exact tree a full run already passed runs no job ([below](#a-tree-a-full-run-already-passed)).
- **The main guard** is the net for what a batch left out: when main's full run fails twice (its failed jobs are rerun once), the
  board files one issue with the failure and the commits since the last fully green one, says which of them reach the failed
  jobs, and tells the sessions that landed those. They decide between a repair and a revert.
- **A release needs a fully green main commit**: the release's gate reads main's own push run on that commit, and a
  batch's run only where that push run names it ([Release CI evidence](#release-ci-evidence)).
- To run the full tier on a pull request yourself: `gh workflow run build.yml --ref <branch>`.
- **`changes`** (`.github/scripts/ci-changes.mjs`) decides the tier and, inside the full tier, leaves out what a run
  cannot affect, judged by the files the run adds to main (from its merge-base, so a stacked pull request is judged
  whole). A build or CI config runs everything; a commit already on main runs everything, except a tree a full run
  already passed ([below](#a-tree-a-full-run-already-passed)). On a full run a left-out check still reports under its
  name, so a required set sees it. A required set, if branch protection ever names one, must include `changes` and
  `full tier`. A draft pull request runs `changes` alone. A manual run runs everything unless `everything` is unticked.
- **Check names stay** when a job is split into shards (`macos tests`, `windows tests`), because `ci.quickChecks` and any
  required set name them.
- **How many jobs.** GitHub gives this account 40 runners at once, five of them macOS, so a full run asks for no more than
  41 jobs and five Macs: a job over that waits for another to end. To add one, give another job the work of two
  (`tooling/build-workflow.test.ts` counts them).
- **Flaky tests.** A failed Playwright test runs once more in CI. A test that passes on the retry is flaky, not green,
  and still one to fix (`e2e/flaky-report.ts`).
- **Time limits.** Every job that does real work has a `timeout-minutes` near its slowest green run with about half
  again on top. Linux jobs install apt packages through `.github/actions/apt-packages`, so a stuck mirror fails a setup
  step, which the merge queue reruns once, instead of holding the job to its limit.
- **Fail fast.** On a batch's run or a manual run whose files are known, a failed `verify` job cancels the rest through
  the `fail fast` job; the failed check stays `failure`, which is how the queue tells it from a run cancelled for
  nothing. A pull request's run and main's runs are not cancelled for a failed job.
- **Scheduled workflows** (`drift.yml`, `lint-tighten.yml`): GitHub sends a failed scheduled run's
  notice to whoever last edited its cron line, so after editing one check your own Actions notification settings. In a
  public repository GitHub turns scheduled workflows off after 60 days with no activity, silently: re-enable them in the
  Actions tab after a quiet spell.
- `.github/workflows/release.yml` is **the release**: a `v*` tag push publishes every package, in order, from one run;
  `workflow_dispatch` rehearses it without a tag. A rehearsal runs `pnpm verify` on each platform's runner and the shim's
  in the `verify` jobs, and builds and packs beside them; it succeeds only when all of them do. A tag push runs no
  `verify` job and builds nothing: it publishes the builds of a rehearsal of that version on that commit, and the guard
  refuses it without one. Nothing that differs between runners may decide a result: `pnpm typecheck` gives tsc a fixed
  heap, not a share of the machine's memory.

A push to a branch or a merge publishes nothing. A `v*` tag does.

### A tree a full run already passed

A push to main, or a merge queue batch, whose exact tree (`git rev-parse HEAD^{tree}`) a manual run of `build.yml`
already passed in the full tier runs `changes` alone (`passedOnTree` in `ci-changes.mjs` decides for both). All must
hold:

- **The run that stands for it** concluded `success`, is a manual run of `build.yml` in this repository on a commit with
  that very tree, and its `full tier` job passed in its latest attempt. A merge queue batch
  qualifies when its files reached every job.
- **The commit of main below** has a push run that concluded `success`, so every skip stands on a green main: for a push,
  the merge-base with main of the run that stands for it; for a batch, its own.
- **For a push, the run changed nothing caches are made from** (`CACHED_BY_MAIN`).

Anything else, GitHub not answering included, runs as it would without this. The skipped run's `changes` check names the
run that stands for it.

**A manual run skips only when it asks to** (`skip_passed`, off by default). It means one thing: the caller reads the
note on `changes` and checks the named run itself. A skipped run passes no check but `changes`, so a caller that does
not would wait for checks that never come. A manual run without it always runs its jobs.

**The merge queue** sets it, and lands a batch that ran no job only when the run the note names stands for the tree the
queue recorded when it built the batch (`standIn` in the board's `stand-in.mjs`, the release's check too). The queue, the
`merge-queue` status and the batch's message name that run. When it does not stand, nothing lands.

**The main guard** reads the skipped run as green. **The release** reads the named run in place of the push run, after
checking that it stands for the commit's tree (`standsForTree`, held together by `tooling/ci-same-tree.test.ts`); a red,
cancelled or unfinished push run is never replaced.

### A commit the next one answers for

A batch of several lands one commit each. Main's push run on one in the middle ends itself before any job but `changes`
starts, and the run on the last one answers for all. It is in the middle when a `queue/` branch has its tree below the
branch's last commit (`landingBatch` in `ci-changes.mjs`). A run that starts only after the branch is gone runs in full.

It ends as **cancelled**, which is neither green nor red: the main guard waits for the next run that says something, a
release passes the commit over, and no skip stands on it. If the batch stops there, nothing has tested that commit until
the next landing, whose run on main is then a full one. To test it sooner, rerun all jobs of the run
(`gh run rerun <run-id>`): it then runs in full. Rerunning only its failed jobs ends it again.

### The release commit

A release does not wait for main's head: the **release commit** is the newest commit of main's first-parent history since
the newest tag whose own push run of CI is fully green, the full tier included. `rehearse` and `tag` take it by default,
or a `commit` of that history with such a run, from any clean checkout. Its gates are its own: its push run of CI fully
green, a successful rehearsal of the version on it, the version untagged and after the last tag. What lands after it does
not matter. When main has moved on, `rehearse` pushes the release commit to `release.branchPrefix` plus the version and
runs the workflow there; a leftover branch at another commit is refused, not moved.

### Release CI evidence

- Release CI reads only check suites of the configured CI workflow files, for the run's commit and the push event on
  main (or the same-tree run [above](#a-tree-a-full-run-already-passed)). Release or rehearsal checks with the same job
  names never stand for build checks. A failing check on the commit blocks, and every call reads CI again.
- Tagging does not authorize publication. Before every `npm-publish` approval, `approve` requires the tagged commit's
  **own** CI green, the full tier included. Later commits on main do not gate approval. Pending, absent or failed CI
  refuses approval. Direct approval in GitHub's UI is outside this check.
- A cancelled build refuses approval with a recovery command, `gh run rerun <run-id> --repo ijun17/centralu`; the tag
  stays. Once the new attempt succeeds, approval accepts it.
- `ci_status` with a ref filters checks to the configured build workflows, so passing release checks cannot hide a
  failed build.

## One-time setup

1. Create an npm token with **Bypass 2FA** (npmjs.com → Access Tokens → Granular). A token that asks for a one-time code
   fails in a workflow with a bare `EOTP`, since nobody is there to type it.
2. Repo → Settings → Environments → **New environment** named `npm-publish`. Add yourself as a required reviewer. Add the
   token there as the secret `NPM_TOKEN`, in the environment and not at repo level, so no other workflow can reach it.
   Its deployment policy admits only the `main` branch and `v*` tags; keep that if the environment is ever recreated.

## Releasing a version

The project board mini app (`.centralu/apps/project-board`) carries these steps as tools: `release_status` says where the
release stands and what is next, and `release` takes `step` `rehearse`, `tag` or `approve`. Each step is for a login with
maintain or admin permission, checks everything first, refuses with every reason, and does nothing without
`confirm: true`. The board's "Release" dialog shows the same state.

Before rehearsing, wait for main's checks with `node .centralu/apps/project-board/bin/wait-checks.mjs --ref main` (a
commit SHA works too; `--timeout-minutes <minutes>` changes the deadline). It prints why it ended; exit 0 means the
checks passed. A pull request's checks are waited on the same way, with its branch or head SHA, run in the background.

The steps by hand:

1. **Rehearse.** Actions → `release` → Run workflow, `dry_run` left checked, `version` the next prerelease after the
   newest tag and without a `v`, on the release commit. A run with `version` left empty tries the workflow out, and no
   tag can follow it. A rehearsal builds every platform, packs every package and publishes nothing, and asks for no
   approval. Publishing from a branch is refused by the `npm-publish` environment's branch policy. Read the `npm pack`
   output for each package. The shim job ends with a warning that the platform packages are not on the registry at this
   version: that is the truth about a rehearsal, not a fault.

2. **Tag it.** The tag is the release:

   ```bash
   git tag -a v<version> -m "Centralu <version>" <release commit> && git push origin v<version>
   ```

   `release.yml` checks the tag before anything is built. To fix a wrong tag: `git push --delete origin <tag>`,
   correct, tag again.

3. **Approve.** Publishing waits on the `npm-publish` environment. GitHub asks twice: once for the platform jobs, which
   wait together, and again for the shim job after all of them succeeded. That second approval is the last moment
   anything is reversible. The board's `approve` checks its gate each time (the tagged commit's own CI green; before the
   shim, every other job of the run succeeded and every platform and host-only package is on the registry at this
   version, published from the tagged commit). With `wait: true` it waits for that gate and approves the moment it
   passes; what cannot pass by itself refuses at once. Call it once after the tag and once more after the platform
   approval. The wait before the shim is npm's malware scan of the new versions, usually 5 to 12 minutes and sometimes
   25; a shim approved by hand on GitHub during a scan that outlasts the job's own wait of about 10 minutes fails, and
   can be run again.

4. Verify from a machine that has never had it: `npm i -g centralu@beta && centralu`.

### The tag scheme

The version is stamped at build time from the tag, so no file carries it and there is no bump commit. The tag goes on a
commit of main that is already fully green.

- **Where a build's version comes from.** `scripts/app-version.mjs`: `CENTRALU_VERSION`, else the newest `v[0-9]*` tag
  reachable from HEAD, else a packaging build refuses. The carriers are committed as the placeholder `0.0.0-dev`
  (`tooling/brand.test.ts` fails on a stamped one). `scripts/stamp-version.mjs` writes the version and `--restore`
  puts the placeholder back. `release-npm.mts` runs `pnpm verify` at the placeholder, then stamps; `pnpm app` stamps,
  builds and restores, also on failure. A build at `0.0.0-dev` is `dev`: it installs nothing on linked machines and
  never installs a release by itself.
- **Which commits.** `release.yml`'s guard (`scripts/release-guard.mjs`) reads `brand.ts` with `sourceScheme` and needs
  positive evidence of the tag scheme; any other declaration of `APP_VERSION` stops the run, since a guess would let a
  tag of any version publish.
- **Only a tag push publishes.** A manual run is always a rehearsal, whatever `dry_run` says, and is named
  `rehearse <version>` so the board can tell which version it was.
- **What the guard holds a tag to**: it is the newest `v[0-9]*` tag; the previous one is an ancestor of the tagged
  commit; the checkout is not shallow; the commit is on the default branch; the version is after every version of
  `centralu` on the registry; the previous version's `centralu` is on the registry; a rehearsal of this version succeeded
  on this commit, by a run GitHub still lists, and still has its build of every platform; and `centralu@<version>` is absent, or from this very commit (a re-run).
- **The board's `tag`** needs the newest rehearsal of that version on that commit to have succeeded, refuses while the
  newest tag is not released yet, and pushes an annotated tag whose message is the release notes.

### What the job graph guarantees

```
guard ──┬── verify (each target × part; a rehearsal only) ─────────────────────┐
        └── build (each target; a rehearsal only) ──┬── linux-x64 ─────────────┤
                                                    ├── linux-arm64 ───────────┤
                                                    ├── darwin-arm64 ──────────┤
                                                    └── win32-x64 ─────────────┴── centralu (shim)
```

**A tag builds nothing: it publishes the builds its rehearsal kept.** Each `build` job compiles the app and the bundled
host, uploads both as the artifact `build-<target>-<attempt>`, and says the artifact's id and SHA-256 in a notice on its
own job. The platform job looks that notice up (`scripts/release-github.mjs`: the rehearsal's for a tag, its own run's
in a rehearsal), downloads the artifact by that id, and refuses it before unpacking when it hashes to anything else,
takes nothing but the app and the host out of it, and refuses it when it was built from another commit, version or
platform (`scripts/kept-build.mts`). Signing the content, packing, the checks and `npm publish` run there, so a
rehearsal runs the very path a tag takes, on a machine that did not build. GitHub keeps the artifacts for 90 days; the
guard refuses a tag whose rehearsal has lost one. The one thing a tag may still compile is the macOS shell, when
`shell.lock` has no entry for its version.

Nothing is published before every `verify` part on every runner passed: a tag gets past the guard only after a rehearsal
in which they did. A rehearsal takes five macOS runners at once, all this account has, so start no other CI beside it.

The shim needs the whole platform matrix, so it goes out only once every platform succeeded, which stays true when a
platform is added.
`scripts/release-npm.mts` re-checks the registry itself before publishing the shim. `tooling/release-workflow.test.ts`
holds the matrix and the shim's `optionalDependencies` to the same list, in both directions.

### When a job fails halfway

Nothing is undone, and nothing needs to be. **Re-run the failed jobs from the same run**: a platform job takes the kept
build again and publishes it, and the shim job re-runs once every platform is green. Before each publish,
`release-npm.mts` asks the registry for that exact version (`scripts/release-registry.mts`):

| On the registry at this version | What the job does |
|---|---|
| Nothing | Publishes |
| A package whose `gitHead` is this commit | Skips it: an earlier attempt of this release published it |
| A package from another commit, or one npm recorded no commit for | Stops before publishing anything more. Bump to the next prerelease |

The tarball's integrity cannot stand in for `gitHead`: a rebuild is not byte for byte the same. The shim job waits for
the registry to list every platform and host-only package before it publishes; a rehearsal asks once and warns.

### Publishing by hand

**While GitHub is down, a release waits.** `release.yml` refuses a tag whose rehearsal it cannot read, and publishing by
hand does not replace it:

- **macOS** cannot be published by hand while `shell.lock` pins a shell, as it does now. The signing key exists only as a
  GitHub secret, and the script stops before anything is published when it would sign with a throwaway key.
- **The shim** cannot go out either: `--publish` refuses it while any platform package it pins is missing from the
  registry.
- **Linux and Windows** can, each on its own machine, at the version `CENTRALU_VERSION` names. The script first runs
  `pnpm verify` there, on Windows only lint, the dependency rules and the types:

```bash
pnpm release:npm --platform-only             # rehearsal: verify, build, copy, check, npm pack
pnpm release:npm --platform-only --publish   # publishes the platform package, on Linux its host-only package first
```

A release builds only the `.app`, never the `.dmg` a plain `pnpm app` makes: a release builds what it publishes, and the
DMG step drives Finder and fails without a GUI session.

| Flag | What it does |
|---|---|
| `--skip-build` | reuse the bundle already in `target/release/bundle` |
| `--build-only` | build the app and keep it as `target/release/kept-build.tar.gz`: what each build job runs |
| `--kept-build=<sha256>` | take that file instead of building, if it hashes to this |
| `--otp=<code>` | a one-time code, for a token that asks for one |
| `--platform-only` | the platform package, not the shim: what each platform job runs |
| `--shim-only` | the shim alone; runs anywhere, and the registry check keeps it last |
| `--also-latest` | also point the `latest` dist-tag at this prerelease |

`--also-latest` is on in `release.yml` because `latest` is empty while no stable release exists, and `npm i -g centralu`
then fails. **At 1.0, turn it off**: change `also_latest=true` in the workflow's `guard` job and the input's default to
`false` in the same change as the first stable release, or betas reach everyone who asked for stable.

## Host-only packages

`@centralu/host-<platform>` is the bundled host and nothing else, for each platform a hub installs Centralu on over ssh:
the platforms `packaging/remote-runtime.json` pins a Node for. macOS has none, since a hub does not install on a Mac.

- `release-npm.mts`, in that platform's job, copies the host the build just bundled into
  `packaging/npm/host-<platform>/host/`, checks it (`scripts/host-package.mts`) and publishes it **before** the platform
  package: a new package name is the publish most likely to be refused, and refused first it leaves nothing of that
  platform published.
- The shim job will not publish until every host-only package is on the registry, though the shim does not pin them (an
  npm install already gets the host inside its platform package).
- The hub's installer (`machines/install.ts`) asks for `@centralu/host-<platform>` at exactly its own version and checks
  its signature. A version without that package cannot be installed from a hub.
- `tooling/host-package.test.ts` holds the package folders, the Node pin's platforms, the shim's table and the
  installer's name to one list; `tooling/release-workflow.test.ts` holds that each has a platform job.

## The content manifest

The darwin job stages the bundle's host and `centralu-keeper` into `apps/desktop/src-tauri/target/release/content/` and
writes a signed `content-manifest.json` there (`scripts/content-manifest.mts`; the rule: [security.md](security.md)
§7.7), copied into the bundle as
`Contents/Resources/content/`.

- A rehearsal signs with a key generated in memory. A publish runs with `--require-content-key`, signs with
  `CONTENT_SIGNING_KEY` from the `npm-publish` environment, and checks the result against `packaging/shell/keys.json`
  **before** anything is published, so a mismatched secret stops the release while it is still reversible.
- To check one by hand: `pnpm exec tsx scripts/content-manifest.mts verify <folder>`.
- The writer and the verifier are held to each other by one fixture: content-verify's `tests/writer.rs` verifies
  `tests/fixtures/writer/content` as signed, and `tooling/content-manifest.test.ts` checks the writer still produces those
  bytes. After a deliberate format change, re-sign the fixture:
  1. `pnpm exec tsx scripts/content-manifest.mts sign apps/desktop/content-verify/tests/fixtures/writer/content --app-version 0.0.0-fixture.1 --platform darwin-arm64`
     (a throwaway key).
  2. Put the public key it prints in the fixture's `key.pub`.

## Local maintainer updates

`pnpm local-update` builds macOS arm64 content from the maintainer's checkout (dirty and unpushed source allowed), has
only its `content-manifest.json` signed by `.github/workflows/local-content-sign.yml`, and installs it. It uploads no
executables, launches no host, and gives every build subprocess a temporary `CC_DATA_DIR`.

```bash
pnpm local-update --plan        # read the installed version and check the version bounds
pnpm local-update --dry-run     # local build + throwaway signing; no dispatch or install
pnpm local-update               # build, dispatch, wait for approval, verify, install
pnpm local-update --target <path to Centralu.app>   # a copy elsewhere than /Applications/Centralu.app
```

1. The command checks the version bounds before building and again before installing: `<base>.local.N` must be above the
   installed copy and below the next release. A stable base is refused.
2. It builds in a disposable checkout below the system temporary folder, dispatches the signing workflow from `main`
   (the workflow must be merged there first), prints the run URL and waits. It never approves itself.
3. The maintainer or their agent reads the validation job's summary (manifest hash, version, reported provenance) and
   approves the pending `npm-publish` deployment:

   ```bash
   gh api repos/ijun17/centralu/actions/runs/RUN_ID/pending_deployments
   gh api --method POST repos/ijun17/centralu/actions/runs/RUN_ID/pending_deployments \
     -F 'environment_ids[]=ENVIRONMENT_ID' -f state=approved \
     -f comment='Approve the reviewed local content manifest'
   ```

4. The command verifies the signed manifest and every local file against `packaging/shell/keys.json`, carries the pinned
   shell from `shell.lock`, and swaps the bundle in. A rejection, a failed run, a mismatched signature or a newer
   installed version stops it before replacement. It never stops the app or the keeper; the window offers
   **Apply now**.
5. An interrupted run may leave its `lock` directory: remove only that directory, after confirming the previous command
   has ended.

**Local content signing is advisory.** Whoever can dispatch on main and approve `npm-publish` can get unreviewed
dirty-tree code signed with the release key: the manifest's commit, dirty flag and installed version are self-reported,
and the signature proves the listed hashes, not a reviewed checkout. The workflow's check that it runs on main is
advisory; what keeps the key to main is the environment's deployment policy, a repository setting. The environment has
one required reviewer, allows self-review and lets administrators bypass it. A local signature is not machine-bound: it
verifies on any `darwin-arm64` machine trusting the key whose highest-seen version is lower. The accepted risk is
[security-known-gaps.md](security-known-gaps.md) §4.4.

To rehearse the workflow without the real key, from the manifest the local dry run printed (preserve its exact bytes):

```bash
node --input-type=module -e 'import {readFileSync} from "node:fs"; console.log(JSON.stringify({manifest:readFileSync(process.argv[1],"utf8"),dry_run:"true"}))' \
  <manifest path> | gh workflow run local-content-sign.yml --ref main --json
```

`dry_run` skips the environment and its secrets and signs with a throwaway key; its artifact cannot be installed by
`local-update`. Locally: `node --experimental-strip-types scripts/content-manifest.mts sign-local <manifest> --dry-run`.

## The Node remotes run

A host the hub installs on another machine runs on a Node the hub downloads there. `packaging/remote-runtime.json` is
the one place it is named: the exact version, the SHA-256 of the archive per platform, the releaser whose key signed
`SHASUMS256.txt`, and the `nodejs/release-keys` commit that key is read from. `release.yml`'s `guard` checks the pin
(`node scripts/node-pin.mjs`) before anything is built; `release-npm.mts` fails a package whose host carries no copy of
the pin or a different one; `build.yml`'s `host-tests-remote-node` runs the host's tests on that version.

**Moving it** (a security release, say):

1. `node scripts/node-pin.mjs --set <version>`. It reads the current key list of `nodejs/release-keys`, checks the new
   `SHASUMS256.txt` against it, and writes the pin with the signer and the commit it used.
2. Review the diff: the signer should be a name in that repository's README.
3. Let CI run the host's tests on the new version in the same pull request.

Another major is a decision, not a bump: `NODE_MAJOR` in the script refuses it.

## The macOS shell

The shell (`apps/desktop/src-tauri/shell`, [security.md](security.md) §7.8) is not built per release.
macOS identifies it by its cdhash, so its bytes are built **once per shell version** and pinned in
`packaging/shell/shell.lock`; every new shell version asks every person for their permissions again.

- A darwin release (`scripts/bundle-stage.mts`) puts the shell, its `shell.json` and the signed content into the bundle,
  re-signs the bundle ad hoc without `--deep`, and verifies it again (`tooling/bundle-stage.test.ts`).
- **A publish** takes the asset `shell.lock` pins for the source's shell version and checks its zip's sha256 and cdhash.
  **Without a lock entry**, in a rehearsal, and in `pnpm app`, the shell is built on the spot and marked unpinned; the
  window neither installs nor opens an unpinned shell.

Publishing a shell version:

1. The source says the version: `SHELL_VERSION` in `shell/src/lib.rs` and `CentraluShellVersion` (and `CFBundleVersion`)
   in `shell/Info.plist`, merged on `main`. `tooling/shell-bundle.test.ts` keeps them equal.
2. Check a local build of the shell: a keeper it starts is judged as the shell, grants hold after the shell exits, and
   the shell is not listed as "not responding" while it waits. It goes through LaunchServices and real permission
   prompts, so it is done by hand.
3. Actions → **shell release** → Run workflow on `main` with that version. `guard` refuses a version already in
   `shell.lock` or already released; `build` builds, signs ad hoc, checks and zips reproducibly, and prints the zip's
   sha256, the cdhash and the `shell.lock` entry; `publish` creates the prerelease `shell-v<N>` (never marked latest).
4. Add the printed entry to `shells` in `packaging/shell/shell.lock`, in a pull request. The first release with it
   switches people over and macOS asks for the permissions once more, in the shell's name: say so in that release's
   notes.
5. On the release that first carries it, check on a real Mac what the tests cannot (plan §10.2 "Checked by hand"): the
   shell is installed into `~/.centralu/shell/`, a fresh start goes through it (`[shell] started the keeper` in
   `keeper.log`), the window keeps focus, the Dock shows one icon, and Screen Recording granted once survives the
   next update.

Never rebuild a published version. If a run fails before `publish`, run it again. If the release exists but its entry
was never merged, delete the `shell-v<N>` release and its tag, then run again. Once an entry is merged, a fix is a new
shell version.

`pnpm exec tsx scripts/shell-bundle.mts build --out <dir> --target-dir <dir>` makes the same bundle locally, for looking
at only: a local build is a different identity to macOS.

## Adding a platform

1. Add an entry to `TARGETS` in `scripts/release-npm.mts`: bundle location, how to copy it, and the checks that prove the
   copy is intact, executable and the right machine. Do not skip a check because the platform has no equivalent; find
   what it was standing in for (Linux has no code signature, so it checks the AppImage magic).
2. Add `packaging/npm/<id>/package.json` with matching `os`/`cpu`/`files`. If a hub should install on it, also pin a Node
   for it in `packaging/remote-runtime.json`, add `packaging/npm/host-<id>/` ([Host-only packages](#host-only-packages)),
   and teach the installer's preflight to name it.
3. Add it to `optionalDependencies` and `os` in `packaging/npm/centralu/package.json`.
4. Add it to the list in `tooling/brand.test.ts` so the version pin is enforced.
5. Teach the launcher to resolve and start it: an entry in `TARGETS` in `packaging/npm/centralu/bin/platform.mjs` (held
   to the shim's pins by `tooling/launcher-platform.test.ts`), and whatever starting it takes in `centralu.mjs`.
6. Add it to the matrix in `.github/workflows/build.yml`, so every push builds it.
7. Add it to the matrix in `.github/workflows/release.yml`, so every release publishes it.

Steps 3 and 7 land in one change: `tooling/release-workflow.test.ts` fails on either alone. A pin with no job strands a
half-published release (the shim refuses while a pinned platform is missing), and a job with no pin ships a launcher that
cannot find its own app.

## Windows

`@centralu/win32-x64` carries the portable folder: `Centralu\centralu.exe` beside `Centralu\resources\host\`. Tauri finds
its resources next to the exe, so the folder runs where npm unpacked it. ARM64 Windows is not supported; the launcher
says so.

The release job differs from the other targets in three ways, each where `scripts/release-npm.mts` makes it:

- It builds with `tauri build --no-bundle`: the NSIS installer is not what ships.
- It runs `pnpm lint`, `pnpm depcruise` and `pnpm typecheck` instead of `pnpm verify`; the full `pnpm verify` runs in the
  `verify` jobs on every other runner, and no package goes out unless they all pass.
- Its checks read the PE header instead of a code signature and exec bit: the file is a PE, its subsystem is GUI (a
  console exe would open a console window on every start), the machine is x86-64, and the host's entry and ConPTY files
  sit beside it.

A rehearsal in `release.yml` also starts the packed window with an empty data folder (`scripts/first-start.mjs`) and
fails unless it connects. Such a window runs the host it carries. One with a `centralu.cmd` in its data folder, as on a
linked computer, uses that host instead and hides a fault in the carried one.

The launcher (`packaging/npm/centralu/bin/platform.mjs`, `tooling/launcher-platform.test.ts`) runs the app from the copy
`centralu install` makes, not from the npm package, because Windows will not replace a running program's files.

**Unsigned: SmartScreen.** There is no Windows code signing. When SmartScreen shows "Windows protected your PC", click
**More info → Run anyway**.

**WebView2.** An npm install cannot install the runtime, so the launcher checks the registry first and points at the
Evergreen Bootstrapper when it is missing. A check that cannot run answers "unknown" and the app starts anyway: a broken
check must not block a launch.
