// Which of build.yml's jobs a commit needs: its tier, then the files it changes (2026-10-17, tiers 2026-10-18).
//
// About 25 jobs run per push and the free plan runs about 20 at once, so runs queue one behind
// another. Two tiers (the owner's decision of 2026-10-18):
//
//   quick   a pull request: `changes`, `verify` (with its test shards), the Windows unit tests and the macOS tests, the jobs that catch most
//           problems cheaply. Every other job is left out, and reports nothing.
//   full    everything else: a commit already on main, a manual run (workflow_dispatch: a person
//           asking for it on a branch, or the main guard's bisect). Inside the full tier the files still leave out what they cannot affect.
//   batch   a manual run that asks for the quick tier (input `tier: quick`), off main: the merge queue's batches
//           (#2729, the owner's decision of 2026-12-10). The checks its files can affect, and nothing else: `verify`
//           always; the jobs a group below names, by the files, the OS test jobs with their whole lists (what a test
//           starts by its path cannot be read from its source completely, #2740 review; the lists shrink as fewer tests touch the OS, #2730);
//           and in the UI scenarios and ux tasks every spec when the files reach the screen or a file is not code, else
//           the specs that import a changed file (`changed`, `e2e_affected`). The rest of
//           the full tier (Windows lint and types, the `full tier` job) runs on main after the batch lands.
//   none    a draft pull request (#1066): `changes` alone. A stack's lower PRs are drafts
//           (CONTRIBUTING.md): the top's run, and the merge queue's batch, are what prove the
//           stack, and a lower's own run only queued behind them. Marked ready for review (a lower
//           that became a top), it runs the quick tier again.
//           Also a push to main whose exact tree a full run has already passed (#2625, `passedOnTree`): a manual run of
//           this workflow (a bisect probe, a person's full run; never a batch, which runs the batch tier) that succeeded with its `full tier` job passed. The same
//           tree is the same files, so that run is this commit's full tier, provided main's previous commit passed its
//           own run (`passedOnTree` says why). Anything less runs the full tier: a batch that ran the quick tier, a tree one
//           file apart, a run not finished, a parent red or still running, an answer GitHub did not give.
//
// What lands on what (#1259, the owner's decision of 2026-10-19): the merge queue lands a pull request
// after the fast tier, its own quick run and its batch's run on what lands
// (.centralu/apps/project-board/batch.mjs, project.json `ci.landTier`); the full tier runs on main after
// it lands, and a red main is bisected and reverted (the board's main guard). The full tier's `full tier`
// job is how the two are told apart: it passes only on a full run.
//
// Inside the full tier, this answers on $GITHUB_OUTPUT what each group of jobs reads:
//
//   bundle      the product's sources (anything but documents and tests): the four bundles
//   host        the product's sources outside the window (packages/ui, core, platform, apps/web), and
//               the few test inputs the keeper's Rust tests read (HOST_TEST_INPUTS): the keeper end to
//               end, macOS and Linux, and the content verifier. The host shares only protocol and common with the
//               window (docs/architecture.md §2), and none of them read any other test
//   host_tests  anything but documents outside the window and e2e/: the macOS job's whole run of the tests of
//               the host, the protocol and tooling/ that reach the OS
//   remote_node what the host's tests on the remote's Node read (REMOTE_NODE_READ): the three host packages, the launcher's
//               and key pairing's tests, and every file outside them those tests import or read by a literal path (#2794)
//   code        anything but documents: the UI scenarios in Chromium and the UX tasks; on a batch run,
//               in WebKit too
//
// Each is `true` or `false` on a full or batch run (`false` runs the job's stand-in, which reports its checks
// as passed), and `off` on a quick one (neither runs). `fail_fast` (2026-10-19, the owner's decision) is `true` on a
// manual run alone, the merge queue's batches: there a failed `verify` cancels the rest of the run (build.yml's
// `fail fast` job), since no other job can make that run land. `false` on every other run, and on a manual run that is on main, or
// whose files are not known. `full` is `true` on a full run: the jobs every
// full run has (the WebKit UI scenarios, the Windows lint and types, the `full tier` job), and `off`
// on a quick or batch one. `quick` is `true` on all three: `verify`, the Windows unit tests and the macOS tests; `off`, with every
// other answer, for a draft. `batch` is `true` on a batch run alone. On it, `changed` is the changed files but documents as a JSON
// list, which the UI scenarios and ux tasks pick their specs by, or empty when they run every spec (the files not known, a
// file that makes everything run, a list too long for an environment variable); `e2e_affected` is `true` when the files
// reach no screen file (`screenFiles`), so the scenarios and ux tasks run only the specs that import a changed file.
//
// Which files: everything a commit adds to main. A commit already on main (a push to main, every
// commit of a rebase merge) runs everything: per-commit filtering, with newer pushes cancelling
// older runs, could leave main green without a bundle ever built for a host change. Any other
// commit (a pull request's merge commit, a batch, a branch) is compared with its merge-base with
// main, whatever the pull request's base branch is: a pull request stacked on another one is judged
// by the whole stack, since the merge queue lands a stack on the top pull request's checks alone.
// Renames count as a deletion and an addition (--no-renames), so moving a host file into docs/ is a
// host change.
//
// One fact comes from the event, and only after everything else is decided: whether a pull request is
// a draft (`pull_request.draft` in $GITHUB_EVENT_PATH). Whether a commit is on main is a fact of the
// history, and a manual run is the one with the `everything` input set. When main or the merge-base is not in the checkout, everything runs.
// The runs a push to main asks GitHub for are found by the commit's tree, also a fact of the history; the workflow
// names the repository (`PASSED_RUNS_REPO`), and without it nothing is asked.
//
// Local check: node .github/scripts/ci-changes.mjs   (prints the answer; GITHUB_OUTPUT unset)

import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

/** Documents: read by people and by `verify`'s tests, never built into anything */
const DOCS = [/^docs\//, /^[^/]+\.md$/, /^\.github\/ISSUE_TEMPLATE\//, /^\.github\/PULL_REQUEST_TEMPLATE\.md$/]
/** Tests and what only tests run: no bundle includes them */
const TESTS = [/\.test\.(ts|tsx|mts|mjs)$/, /\.test-helpers\.(ts|mts)$/, /^e2e\//, /^tooling\//, /^vitest\.config\.ts$/]
/**
 * Tests' inputs outside the product that the host jobs' tests read: the keeper's Rust tests take them in with
 * `include_str!`, and only the keeper jobs run those. So a change to one alone runs the host jobs (and the host's
 * tests, which read them too), though no bundle carries it.
 */
const HOST_TEST_INPUTS = [/^tooling\/fixtures\/node-floor\.json$/, /^tooling\/fixtures\/host-lock-store-work\.json$/, /^tooling\/fixtures\/node-flags\.json$/]
/**
 * What the host's tests on the remote's Node read (build.yml `host-tests-remote-node`, which picks its shard with
 * tooling/test-shards.ts and runs `REMOTE_NODE_TESTS` with vitest.config.ts): the three host packages and the launcher's and
 * key pairing's tests, and outside them each file those import or read by a path built from literals, found by the walk in
 * tooling/build-workflow.test.ts, which fails on one this leaves out and on an entry it no longer finds. A change to anything
 * else cannot change what that job runs or reads.
 */
const REMOTE_NODE_READ = [
  /^packages\/(agent-host|protocol|common)\//,
  /^tooling\/(launcher-|key-pairing-vector)/,
  // What the job's own steps read: the Node it pins, the shard picker and the times it splits by, the test runner's setup
  /^packaging\/remote-runtime\.json$/,
  /^tooling\/(test-shards\.ts|test-durations\.json)$/,
  /^vitest\.config\.ts$/,
  /^tooling\/(aliases|vitest-data-dir|vitest-stall-setup|vitest-stall-watch|vitest-tmp-root|test-timing)\.ts$/,
  // What the tests import or read outside the three packages
  /^packaging\/npm\/centralu\/(bin\/[\w-]+\.mjs|package\.json)$/,
  /^scripts\/(frames-[\w-]+\.m?[jt]s|is-main\.mjs|stamp-version\.mjs|app-version\.mjs)$/,
  /^tooling\/(free-port|remove-tree)\.ts$/,
  /^tooling\/pure-calls\.mjs$/,
  // The fixtures the host's tests share with the keeper's Rust tests
  ...HOST_TEST_INPUTS,
  /^docs\/(domain-model\.md|generated\/(routes|method-rights|schema)\.md|theme\.schema\.json)$/,
  /^apps\/desktop\/src-tauri\/keeper\/src\/host_proc\/tests\.rs$/,
  /^LICENSE$/,
]
/** The window: what the host, the keeper and the content verifier never load */
const WINDOW = [/^packages\/(ui|core|platform)\//, /^apps\/web\//]
/** The product the UI scenarios start and speak to besides the window: the host and the protocol between them, and the helpers both run (packages/common) */
const HOST_PRODUCT = [/^packages\/(agent-host|protocol|common)\//]
/**
 * What the UI scenarios render or read from outside the window and the host (2026-10-26, #1538, found by walking what
 * `e2e/` and `apps/web` import or name; tooling/build-workflow.test.ts walks it again, so a new such file that is not
 * listed here or above fails there): the desktop shell's TypeScript that the harness pages mount (`apps/desktop/src`),
 * the two shell files the scenarios read as text, the project board's screen and its bundled runtime that fixtures
 * serve in a real frame, the script that runs every dev server (`.centralu/tiers.json`, e2e-harness, counts it), the
 * tools Vite's config loads to build the window, and the test helpers the hosts a fixture starts by its path run
 * (`e2e/fixtures/linked-host-main.ts`, the replay host): no spec imports them for that run, so the import walk of
 * `pnpm e2e --affected` cannot see that a change to one reaches a scenario (#2740 review).
 */
const SCREEN_INPUTS = [
  /^packages\/agent-host\/src\/(links\/scripted-agent|adapters\/frames\/(replay-agent|replay|scenarios|fakes)|adapters\/(claude|codex)\/recorded|adapters\/claude\/own-answers|adapters\/codex\/no-git|mail\/(mail|host-mail|mail-tool|mail-texts|messages|old-wake|delivery)|apps\/apps|machines\/machines|usage\/usage)\.test-helpers\.ts$/,
  /^tooling\/pure-calls\.mjs$/,
  /^apps\/desktop\/src\//,
  /^apps\/desktop\/src-tauri\/(tauri\.conf\.json|src\/traffic_lights\.rs)$/,
  /^\.centralu\/apps\/project-board\/(ui\/|runtime\/mcp-app\.js$)/,
  /^scripts\/e2e-web-server\.mjs$/,
]
/**
 * The runner of the UI scenarios and ux tasks (`pnpm e2e`, `pnpm ux`: package.json's tooling/with-e2e-lock.ts) and what it
 * imports: it picks the specs a batch runs, so a change to it alone runs every spec rather than none (#2740 review).
 * tooling/build-workflow.test.ts holds the runner's imports to this list.
 */
const E2E_RUNNER = [/^tooling\/(with-e2e-lock|e2e-affected|e2e-lock|dev-server-checkout)\.ts$/]
/** What the builds, the type checker or CI itself read, wherever it sits: a change to one runs everything */
const EVERYTHING = [
  /(^|\/)tsconfig[^/]*\.json$/,
  /(^|\/)package\.json$/,
  /^pnpm-(lock|workspace)\.yaml$/,
  /^\.npmrc$/,
  /^\.nvmrc$/,
  /(^|\/)vite\.config\.[cm]?[jt]s$/,
  // Both Vite builds and vitest read the alias map
  /^tooling\/aliases\.ts$/,
  /^\.github\/(workflows|scripts|actions)\//,
]
const matches = (patterns, file) => patterns.some((p) => p.test(file))
const ALL = { bundle: true, host: true, host_tests: true, remote_node: true, code: true }
/** The groups a file list answers; the order of the outputs. */
const GROUPS = Object.keys(ALL)

/** What a list of changed files needs. `null` (the files are not known) needs everything. */
export function classify(files) {
  if (files === null || files.some((f) => matches(EVERYTHING, f))) return { ...ALL }
  const nonDocs = files.filter((f) => !matches(DOCS, f))
  const product = nonDocs.filter((f) => !matches(TESTS, f))
  return {
    bundle: product.length > 0,
    host: product.some((f) => !matches(WINDOW, f)) || nonDocs.some((f) => matches(HOST_TEST_INPUTS, f)),
    host_tests: nonDocs.some((f) => !matches(WINDOW, f) && !f.startsWith('e2e/')),
    // Documents too: a test there compares a generated one
    remote_node: files.some((f) => matches(REMOTE_NODE_READ, f)),
    code: nonDocs.length > 0,
  }
}

/**
 * The `classify` group each of build.yml's jobs runs under (its `if:` asks that output), by the job's name or the start of a
 * matrix job's names. A job not listed runs whatever the files changed (`verify` and its shards, the Windows and macOS tests,
 * the `full tier` job): any change can reach it. tooling/build-workflow.test.ts holds this to build.yml.
 */
export const JOB_GROUPS = [
  ['linux-x64', 'bundle'],
  ['linux-arm64', 'bundle'],
  ['darwin-arm64', 'bundle'],
  ['windows-x64', 'bundle'],
  ['content verify', 'host'],
  ['keeper e2e', 'host'],
  ['host tests, remote Node', 'remote_node'],
  ['e2e (webkit', 'code'],
  ['e2e (chromium', 'code'],
  ['ux tasks', 'code'],
]

/** The group a job of build.yml runs under (`JOB_GROUPS`), or null for one that runs whatever the files */
export function jobGroup(name) {
  const hit = JOB_GROUPS.find(([key]) => name === key || name.startsWith(`${key} `) || name.startsWith(`${key}(`))
  return hit ? hit[1] : null
}

/**
 * Whether a change of `files` can reach any of `jobs` (build.yml's job names): one with no group always can, one with a group
 * when `classify` answers it for the files. The main guard asks it (`--reach`) of each commit a red main could blame, and
 * leaves out one that cannot reach what failed, as the merge queue's batches already run only what their files reach (#2729).
 */
export const reaches = (files, jobs) => {
  const needs = classify(files)
  return jobs.some((job) => {
    const group = jobGroup(job)
    return group === null || needs[group] === true
  })
}

/**
 * The files of a change that can alter what the UI scenarios (e2e, both browsers) see (2026-10-26, #1538): the part of
 * `code` that is behaviour. The window and the host and protocol it talks to, outside their tests, and what the
 * scenarios otherwise render or read (`SCREEN_INPUTS`); the scenarios and
 * their fixtures (`e2e/`) themselves; the runner that picks their specs (`E2E_RUNNER`); and whatever makes `classify`
 * run everything (the builds, the lockfile, CI itself). Not documents, and not a unit test or a tool's own tests (`tooling/`): those are in `code`, but no
 * scenario can see them. `null` when the files are not known.
 *
 * This is the one definition of "a change to the screen": a batch that holds one runs every UI scenario and ux task
 * (`e2e_affected` false), and `pnpm e2e --affected` asks it too (`--screen`, the files as a JSON list on stdin). A test
 * holds it inside `code`: a change that reaches the screen is always one the UI scenarios run for.
 */
export function screenFiles(files) {
  if (files === null) return null
  return files.filter((f) => !matches(DOCS, f) && (matches(EVERYTHING, f) || f.startsWith('e2e/') || matches(SCREEN_INPUTS, f) || matches(E2E_RUNNER, f) || (!matches(TESTS, f) && (matches(WINDOW, f) || matches(HOST_PRODUCT, f)))))
}

/** Whether a change reaches the screen (see `screenFiles`); files that are not known are taken to. */
export const screenChanged = (files) => screenFiles(files)?.length !== 0

/**
 * The tier of a run (see the header), with why. `onMain`: HEAD is already on main. `dispatch`: a
 * manual run (the workflow_dispatch input `everything` is set, true or false). `files`: what HEAD adds
 * to main, or null when that is not known. `draft`: the run is a draft pull request's, which is
 * asked last. `passed`: on a push to main, the full run that passed the same tree (`passedOnTree`), or null.
 */
export function tierOf({ files, onMain = false, dispatch = false, dispatchTier = 'full', draft = false, passed = null }) {
  if (onMain && !dispatch && passed) return { tier: 'none', why: `run ${passed.id} on ${passed.branch} passed the full tier on this exact tree (${passed.url})` }
  if (onMain) return { tier: 'full', why: 'the commit is on main' }
  // A manual run that asks for the quick tier (#1259): the merge queue's batch, which runs the checks its files can affect (#2729)
  if (dispatch && dispatchTier === 'quick' && files !== null) {
    return { tier: 'batch', why: 'a manual run that asked for the quick tier, as the merge queue starts for a batch: the checks its files can affect' }
  }
  if (dispatch) return { tier: 'full', why: 'a manual run (workflow_dispatch)' }
  if (files === null) return { tier: 'full', why: 'the changed files are not known' }
  if (draft) return { tier: 'none', why: "a draft pull request, as a stack's lower PRs are: nothing runs until it is marked ready for review" }
  return { tier: 'quick', why: 'a pull request: the full tier runs in the merge queue' }
}

/**
 * The longest `changed` answer, in characters: the UI scenario and ux task jobs read it from an environment variable, and
 * Linux holds one string to 128 KiB (MAX_ARG_STRLEN). Longer, they run every spec.
 */
export const CHANGED_MAX = 16_000

/** The answers build.yml's jobs read, as strings: see the header. `files`: what the run changes, null when not known. */
export function outputs(tier, needs, files = null) {
  const full = tier === 'full'
  const batch = tier === 'batch'
  const listed = batch && files !== null && !files.some((f) => matches(EVERYTHING, f)) ? JSON.stringify(files.filter((f) => !matches(DOCS, f))) : ''
  const changed = listed.length <= CHANGED_MAX ? listed : ''
  return {
    quick: tier === 'none' ? 'off' : 'true',
    full: full ? 'true' : 'off',
    batch: batch ? 'true' : 'off',
    ...Object.fromEntries(GROUPS.map((g) => [g, full || batch ? String(needs[g]) : 'off'])),
    changed,
    e2e_affected: batch ? String(changed !== '' && !screenChanged(files)) : 'off',
  }
}

/**
 * Whether a failed `verify` cancels the rest of the run (see the header): a manual run (`dispatch`) off main whose
 * files are known. Everything else keeps every job running to its end.
 */
export function failFastOf({ files, onMain = false, dispatch = false }) {
  return dispatch && !onMain && files !== null
}

/** Whether the event that started the run is a draft pull request's ($GITHUB_EVENT_PATH). Unreadable: not a draft. */
export function draftOf(eventPath) {
  if (!eventPath) return false
  try {
    return JSON.parse(readFileSync(eventPath, 'utf8'))?.pull_request?.draft === true
  } catch {
    return false
  }
}

const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })

/**
 * The files HEAD adds to `main` (see the header), with why. `files` is null when everything should run: HEAD is
 * already on main (`onMain`), or main or the merge-base is not in this checkout.
 */
export function changedFiles(cwd = process.cwd(), main = 'origin/main') {
  try {
    git(cwd, ['rev-parse', '--verify', '--quiet', `${main}^{commit}`])
  } catch {
    return { files: null, why: `${main} is not in this checkout` }
  }
  try {
    git(cwd, ['merge-base', '--is-ancestor', 'HEAD', main])
    return { files: null, onMain: true, why: `HEAD is on ${main}` }
  } catch {
    // Not on main: compared with where it left main
  }
  let base
  try {
    base = git(cwd, ['merge-base', 'HEAD', main]).trim()
  } catch {
    return { files: null, why: `HEAD shares no history with ${main} here` }
  }
  const out = git(cwd, ['diff', '--name-only', '--no-renames', '-z', base, 'HEAD'])
  return { files: out.split('\0').filter(Boolean), why: `against its merge-base with ${main}, ${base.slice(0, 12)}` }
}

/** The check a full run passes and a quick one skips (build.yml's `full-tier` job; the board's project.json `ci.fullTier`) */
export const FULL_TIER_CHECK = 'full tier'
const WORKFLOW_PATH = '.github/workflows/build.yml'
const WORKFLOW_FILE = WORKFLOW_PATH.split('/').pop()

/**
 * Whether a run, as GitHub's REST API gives it, can stand for a push to main's full tier on `tree` (#2625): a manual run of
 * this workflow in this repository that concluded success on a commit with that tree. Whether its full tier ran is in its
 * jobs (`fullTierPassed`). The board's release asks the same of the run named in `sameTreeNote` (release-tools.mjs
 * `standsForTree`; tooling/ci-same-tree.test.ts holds the two together).
 */
export const standsForTree = (r, { repo, tree }) =>
  r.event === 'workflow_dispatch' && r.status === 'completed' && r.conclusion === 'success' && r.path === WORKFLOW_PATH && r.head_repository?.full_name === repo && r.head_commit?.tree_id === tree

/** Whether a run's jobs (its latest attempt) show the full tier passed */
export const fullTierPassed = (jobs) => jobs.some((j) => j.name === FULL_TIER_CHECK && j.conclusion === 'success')

/**
 * The annotation a skipped push run leaves on its `changes` check: the record of which run stands for it, which the board's
 * release reads (release-tools.mjs `SAME_TREE_NOTE`) rather than search for one itself.
 */
export const sameTreeNote = (run) => `Ran no job: run ${run.id} on ${run.branch} passed the full tier on this exact tree.`

/**
 * A command's JSON answer. GitHub's page of 100 runs is over a megabyte (1.18 MB on 2026-11-29), past Node's default buffer of
 * 1 MiB, which fails the call (ENOBUFS); 64 MiB is room to spare.
 */
export const jsonOf = (command, args) => JSON.parse(execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000, maxBuffer: 64 * 1024 * 1024 }))
const ghApi = (path) => jsonOf('gh', ['api', path])

/**
 * The newest full run that passed `tree` (see `standsForTree`), on a push to main whose first parent `parent` has a
 * successful push run of its own: `{ run: { id, branch, url } }`, or `{ run: null, why }`, and then the full tier runs.
 *
 * The parent's own run must have passed because a manual run judges its files against where it left main, and leaves out the
 * jobs they cannot affect (`everything: false`): a job red on
 * main and left out there would come back green here, and the main guard would stop looking for what broke it. A parent whose
 * run is green was itself checked in full, or skipped by this same rule, so each skip stands on a green main.
 * `api(path)` answers GitHub's REST JSON; a call that fails is a `why`.
 */
export function passedOnTree({ repo, tree, parent, api = ghApi }) {
  try {
    const own = (api(`repos/${repo}/actions/workflows/${WORKFLOW_FILE}/runs?event=push&branch=main&head_sha=${parent}&per_page=10`).workflow_runs ?? [])[0]
    if (own?.status !== 'completed' || own.conclusion !== 'success')
      return { run: null, why: `main's previous commit ${parent.slice(0, 12)} has no successful run of its own${own ? ` (${own.conclusion ?? own.status})` : ''}, and a skip never stands on a main that is not green` }
    const runs = api(`repos/${repo}/actions/workflows/${WORKFLOW_FILE}/runs?event=workflow_dispatch&status=success&per_page=100`).workflow_runs ?? []
    for (const r of runs.filter((x) => standsForTree(x, { repo, tree }))) {
      if (fullTierPassed(api(`repos/${repo}/actions/runs/${r.id}/jobs?filter=latest&per_page=100`).jobs ?? [])) return { run: { id: r.id, branch: r.head_branch, url: r.html_url } }
    }
    return { run: null, why: 'no manual run passed the full tier on this tree' }
  } catch (e) {
    return { run: null, why: `GitHub's runs could not be read: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}` }
  }
}

/** On a push to main (`onMain`, not a manual run) with `repo` named: the run that stands for it, said in the log, or null */
function passedRun({ onMain, dispatch, repo, cwd = process.cwd() }) {
  if (!onMain || dispatch || !repo) return null
  const at = (rev) => git(cwd, ['rev-parse', rev]).trim()
  const found = passedOnTree({ repo, tree: at('HEAD^{tree}'), parent: at('HEAD^') })
  if (found.run) console.log(`::notice title=Same tree::${sameTreeNote(found.run)}`)
  else console.log(`The full tier runs on this commit of main: ${found.why}.`)
  return found.run
}

/** `--screen`: whether files reach the screen (see `screenFiles`). Reads a JSON list of file names on stdin, answers `{ screen, file, count }`. */
function screenMain() {
  const files = JSON.parse(readFileSync(0, 'utf8'))
  if (!Array.isArray(files) || !files.every((f) => typeof f === 'string')) throw new Error('a JSON list of file names was expected on stdin')
  const hits = screenFiles(files)
  console.log(JSON.stringify({ screen: hits.length > 0, file: hits[0] ?? null, count: files.length }))
}

/**
 * `--reach`: which commits can reach the failed jobs (see `reaches`). Reads `{ jobs, commits: [{ sha, files }] }` on stdin, answers
 * `{ groups: { <job>: <group or null> }, reach: { <sha>: boolean } }`.
 */
function reachMain() {
  const input = JSON.parse(readFileSync(0, 'utf8'))
  const names = (list) => Array.isArray(list) && list.every((f) => typeof f === 'string')
  if (!names(input?.jobs) || !Array.isArray(input.commits) || !input.commits.every((c) => typeof c?.sha === 'string' && names(c.files)))
    throw new Error('{ jobs, commits: [{ sha, files }] } was expected on stdin')
  const groups = Object.fromEntries(input.jobs.map((j) => [j, jobGroup(j)]))
  console.log(JSON.stringify({ groups, reach: Object.fromEntries(input.commits.map((c) => [c.sha, reaches(c.files, input.jobs)])) }))
}

function main() {
  if (process.argv.includes('--screen')) return screenMain()
  if (process.argv.includes('--reach')) return reachMain()
  // A manual run sets the workflow_dispatch input; a push or a pull request leaves it empty
  const dispatch = process.env.EVERYTHING === 'true' || process.env.EVERYTHING === 'false'
  const changed = changedFiles()
  // The tier a manual run asks for (input `tier`, empty elsewhere): `quick` for the merge queue's batches (#1259)
  const dispatchTier = process.env.DISPATCH_TIER === 'quick' ? 'quick' : 'full'
  // A push to main: a full run that already passed its exact tree is its full tier (#2625)
  const passed = passedRun({ onMain: changed.onMain === true, dispatch, repo: process.env.PASSED_RUNS_REPO })
  const { tier, why } = tierOf({ files: changed.files, onMain: changed.onMain === true, dispatch, dispatchTier, draft: !dispatch && draftOf(process.env.GITHUB_EVENT_PATH), passed })
  // A manual run of the full tier builds everything unless it asks otherwise (`everything` unticked); a batch is its files
  const files = process.env.EVERYTHING === 'true' && tier !== 'batch' ? null : changed.files
  const failFast = failFastOf({ files: changed.files, onMain: changed.onMain === true, dispatch })
  const lines = [...Object.entries(outputs(tier, classify(files), files)).map(([k, v]) => `${k}=${v}`), `fail_fast=${failFast}`]
  console.log(`The ${tier} tier: ${why}.`)
  if (failFast) console.log('A failed verify cancels the rest of this run (a manual run).')
  if (tier === 'full' || tier === 'batch') console.log(files === null ? `Every job runs: ${process.env.EVERYTHING === 'true' ? 'a manual run asked for everything' : changed.why}.` : `${files.length} changed file(s), ${changed.why}:\n${files.map((f) => `  ${f}`).join('\n')}`)
  console.log(lines.join('\n'))
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join('\n')}\n`)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main()
