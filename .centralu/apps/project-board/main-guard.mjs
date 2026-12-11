// The main guard (#1259 step 1): with changes landing after the fast tier (project.json ci.landTier
// "quick"), the full tier runs on main after they land. When main's full run fails, the guard finds the
// commit that broke it among those since main was last fully green, and acts on it (main-revert.mjs):
//
//   none can reach it   no candidate changed a file the failed jobs run for (`reachOf`): none is blamed, nothing reverted
//   one candidate       it is the culprit
//   by what it reaches  the only candidate whose files reach the failed jobs, confirmed with the full tier around it
//   bisect              otherwise: the full tier on candidate commits (a branch queue/bisect-<sha> at the
//                        commit and a workflow_dispatch of build.yml on it), halving the range each time
//
// Decisions are pure functions here; `guardTick` reads GitHub and the checkout for them and keeps its
// state in the queue file (`q.guard`), so it carries on in whichever driver holds the lease, and after
// either restarts. It runs in the same ticks as the queue, at most once per GUARD_MS.
import { createBranch, deleteBranch, GitHubError, FATAL, GUARD_NOTE, isOutage, jobNotes, postComment, readJobLog, readRepo, rerunRun, runJobSteps, workflowRuns } from './github.mjs'
import { failingStepText, failureText, isTestFailure, testName } from './ci.mjs'
import { CI, config, QUEUE } from './config.mjs'
import { fetchRefs, git, GitError, remoteFor, topLevel } from './git.mjs'
import { cancelStray, dispatchOn, strayRuns } from './dispatch.mjs'
import { short, utcMinute } from './util.mjs'
import { pathMatches } from './versions.mjs'
import { commitWithout, prOfSubject } from './main-revert.mjs'
import { CAUSE_TEXT, classifyRun, isFetchStep, jobFailure, looksLikeNetworkError, RERUN_STUCK_MS } from './run-failure.mjs'
import { now as clock } from './clock.mjs'
import { runProgram } from './system.mjs'
import { answerOf } from './pre-pr.mjs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const GUARD_MS = Number(process.env.PROJECT_BOARD_QUEUE_GUARD_MS) || 2 * 60_000
/** A bisect probe whose run has not finished after this long ends the hunt (no runner, a stuck run): an issue says so */
export const PROBE_MAX_MS = Number(process.env.PROJECT_BOARD_QUEUE_PROBE_MS) || 2 * 3600_000
const WORKFLOW = 'build.yml'
const REF_SPACE = 'refs/centralu-guard'

/**
 * Main's state from its push runs (newest first): `green`, the newest commit whose run passed; `red`, the
 * newest completed run that failed, when it is newer than that green one; `unfinished`, how many are still
 * going (the queue holds landing while too many are, `QUEUE.guard.maxMainRuns`). Runs on main are never
 * cancelled by a newer push (build.yml's concurrency, #1259), so every commit's run is seen; one cancelled by
 * hand says nothing, nor does one still running.
 *
 * A push whose exact tree a batch passed in the full tier runs `changes` alone and succeeds (#2625,
 * .github/scripts/ci-changes.mjs): green, since the batch's run tested those very files. It finishes in seconds, so it
 * barely counts against `maxMainRuns`. Only the last landing of a batch can have its tree; the landings before it run
 * in full, as before.
 */
export function mainVerdict(runs) {
  const done = runs.filter((r) => r.status === 'completed' && r.conclusion !== 'cancelled' && r.conclusion !== 'skipped')
  const greenAt = done.findIndex((r) => r.conclusion === 'success')
  const redAt = done.findIndex((r) => r.conclusion !== 'success')
  const green = greenAt >= 0 ? done[greenAt].headSha : null
  const red = redAt >= 0 && (greenAt < 0 || redAt < greenAt) ? done[redAt] : null
  return { green, red, unfinished: runs.filter((r) => r.status !== 'completed').length }
}

/**
 * Which candidates can reach the failed jobs (#2794): the red commit's own `queue.guard.reachScript` (.github/scripts/ci-changes.mjs
 * here: build.yml's jobs by the group of files each runs for, as the merge queue's batches already run them, #2729), run with
 * `--reach` in a process of its own, as `pre_pr` runs main's script. Answers `{ reach }` (by sha, whether that
 * commit's files reach any failed job), or null when the commit has no such script or it gave no answer: then every candidate can.
 */
async function reachOf(root, red, jobs, commits) {
  const script = QUEUE.guard.reachScript
  if (!script) return null
  let text
  try {
    text = await git(root, ['show', `${red}:${script}`])
  } catch (e) {
    // An older commit, from before the script: the guard blames as it did then
    if (e instanceof GitError) return null
    throw e
  }
  const folder = await mkdtemp(join(tmpdir(), 'cc-board-reach-'))
  try {
    // One file alone: a script that imports another of the repository's gives no answer, and every candidate can reach
    const file = join(folder, 'reach.mjs')
    await writeFile(file, text)
    const input = JSON.stringify({ jobs, commits: commits.map((c) => ({ sha: c.sha, files: c.files })) })
    const { stdout } = await runProgram(process.execPath, [file, '--reach'], { cwd: folder, input, timeoutMs: 60_000, tree: true, windowsHide: true })
    const answer = answerOf(stdout)
    const reach = answer?.reach
    if (!reach || typeof reach !== 'object' || !Object.values(reach).every((v) => typeof v === 'boolean')) return null
    return { reach }
  } catch (e) {
    console.error(`[project-board] main guard: ${script} --reach gave no answer: ${e?.message ?? e}`)
    return null
  } finally {
    await rm(folder, { recursive: true, force: true }).catch(() => {})
  }
}

/** The candidates whose files can reach a failed job, by `reachOf`'s answer; all of them without one */
export const reachable = (commits, answer) => (answer ? commits.filter((c) => answer.reach[c.sha] !== false) : commits)

/**
 * The next commit to run the full tier on, or the culprit. `commits` oldest first, the last one the red
 * commit; `good` the index of the last commit known green (-1: main's last green commit, before them all),
 * `bad` the first known red. Answers `{ culprit }` once they are next to each other, else `{ probe }`.
 */
function bisectStep(commits, good, bad) {
  if (bad - good <= 1) return { culprit: commits[bad] }
  return { probe: commits[Math.floor((good + bad) / 2)], index: Math.floor((good + bad) / 2) }
}

/**
 * What the hunt does next: `{ culprit, how }`, or `{ probe, index }` (the full tier on that commit), or
 * `{ refuted }` when a suspect by paths (`hunt.confirm`) turned out not to be the first red commit; the hunt
 * then bisects what is left. A suspect is the culprit only once the commit before it passed and it failed.
 */
export function nextStep(hunt) {
  const { commits, good, bad, confirm } = hunt
  // The red commit carries a known culprit: first the last candidate, without it (red: the bisect's end; green: this red is the known one's)
  if (bad === null) return { probe: commits[commits.length - 1], index: commits.length - 1, end: true }
  if (confirm) {
    const k = confirm.index
    if (good === k - 1 && bad === k) return { culprit: commits[k], how: `${confirm.how}, confirmed: the full tier passed on the commit before it and failed on it` }
    if (good >= k || bad < k) return { refuted: true }
    const index = good < k - 1 ? k - 1 : k
    return { probe: commits[index], index }
  }
  const s = bisectStep(commits, good, bad)
  return s.culprit ? { culprit: s.culprit, how: 'bisected: the full tier passed on the commit before it and failed on it' } : s
}

/** The branch a probe runs on: one per commit, deleted once its run has spoken */
export const probeBranch = (sha) => `queue/bisect-${String(sha).slice(0, 12)}`

/**
 * The commits after `green` up to `red` on main's first-parent line, oldest first, each with its subject
 * and the files it changed. From the checkout: fetched from GitHub's remote into a ref space of the
 * guard's own, so the checkout's branches and work are never touched.
 */
async function commitsBetween(dir, repo, defaultBranch, green, red) {
  const root = await topLevel(dir)
  const remote = await remoteFor(root, repo)
  if (!remote) throw new GitError(`the checkout at ${root} has no remote for github.com/${repo}`)
  await fetchRefs(root, remote, [`refs/heads/${defaultBranch}`], REF_SPACE)
  const shas = (await git(root, ['rev-list', '--reverse', '--first-parent', `${green}..${red}`])).split('\n').filter(Boolean)
  const out = []
  for (const sha of shas) {
    const subject = (await git(root, ['log', '-1', '--format=%s', sha])).trim()
    const files = (await git(root, ['diff-tree', '--no-commit-id', '--name-only', '-r', '-m', '--first-parent', sha])).split('\n').filter(Boolean)
    out.push({ sha, subject, files })
  }
  return { root, remote, commits: out }
}

/**
 * Why a failed run of main failed (#1435), read as the queue reads a pull request's run (run-failure.mjs): the failed
 * jobs' names, the job to quote (the first that failed for real, else the first that did not), and `kind`:
 * `infrastructure` when every failed job failed in a step that sets the job up, hit its timeout or lost its runner
 * (nothing of the commit ran, or the runner went away), else `test`. A failed fetch step (`isFetchStep`) is a setup failure
 * only when its failure names the network or a package source, so its failure text is read for it (`readFetchFailure`).
 */
export async function diagnose(repo, run, { flaky = QUEUE.flakyJobs } = {}) {
  const jobs = await runJobSteps(repo, run.id)
  let failed = jobs.filter((j) => j.conclusion && !['success', 'skipped', 'neutral', 'cancelled'].includes(j.conclusion))
  // A job that ran out of time ends 'cancelled', with GitHub's word for it only in its annotation (#1503: three e2e shards,
  // `playwright install` still running, no failing line). Read those annotations as the queue does, but only when no job
  // failed: CI cancels the rest of a run when `verify` fails (fail fast), and each of those would cost a call to say nothing.
  const cancelled = failed.length ? [] : jobs.filter((j) => j.conclusion === 'cancelled')
  for (const j of [...failed, ...cancelled]) {
    j.notes = j.id != null ? await jobNotes(repo, j.id) : []
    await readFetchFailure(repo, j)
  }
  // Named with the failed jobs: a cancelled job that has a cause (the time limit, a lost runner), not one cancelled with no reason
  failed = [...failed, ...cancelled.filter((j) => jobFailure(j, { flaky })?.cause !== 'cancelled')]
  const why = classifyRun(run, jobs, { flaky })
  const first = (why.job && failed.find((j) => String(j.id) === why.job.id)) ?? failed[0] ?? null
  return { names: failed.map((j) => j.name), first, kind: why.real ? 'test' : 'infrastructure', cause: why.cause, step: why.step, inSetup: why.inSetup, shutdown: why.shutdown }
}

/** How many runs' reruns the guard remembers: a run is rerun once, and the newest are the only ones that can come up again */
const RERUNS_KEPT = 30

/** The reruns by run id with `id` added, the oldest dropped past RERUNS_KEPT (keys keep their insertion order: run ids are too large to be array indexes, which JavaScript would sort) */
const boundedReruns = (reruns, id, record) => Object.fromEntries(Object.entries({ ...(reruns ?? {}), [id]: record }).slice(-RERUNS_KEPT))

/**
 * A failure that passed the rerun of its failed jobs is a flake for now (#1496): main is left alone. It is a break after all
 * when it keeps coming (a race that fails half the time, or a failure that only a cache from the first attempt or the clock
 * clears on a rerun, passes each rerun): the same job's same test failing a third (`FLAKE_REPEATS`) time within main's newest
 * twenty runs (`FLAKE_WINDOW`) is hunted without another rerun.
 *
 * Why 3 and 20, from a simulation of a test failing with probability p on each run, independently of the commits (a run that
 * fails is rerun once; the first rule hunts only a failure that fails twice): to be hunted took, on average, 1443 runs for
 * p = 1%, 403 for 5%, 102 for 10% and 26 for 20% under the first rule alone; with 3 within 20 it takes 1317, 115, 34 and 12. So
 * a 1% flake is hunted as seldom as before, and a failure that comes 5% of the time or more is hunted within about a hundred
 * runs, a 20% one within a dozen. Two within 20 hunted a 1% flake every 603 runs (twice as often), four needed 235 runs at 5%.
 * What this costs: a flake of 5 to 10% is now hunted about three times as often as under the first rule, and nothing tells it
 * from a break that fails that often. So a hunt of this kind starts with the full tier on the red commit itself (`retest`):
 * a failure that does not come again there is reported as intermittent and blames nothing, where a rerun of the failed
 * jobs, which this rule skips, would have been that check. Only a failure that comes again is bisected. A hunt uses up the flakes
 * it counted (`counted`), so the same test failing again is counted afresh, not hunted again at its next failure.
 */
export const FLAKE_REPEATS = 3
export const FLAKE_WINDOW = 20

/**
 * Which test failed, for telling a failure from another in the same job: its failing line without the time it took. Empty for
 * a line that names no test (a log with none gives the step's error, "Process completed with exit code 1."): two crashes
 * or hangs are not the same test, and a failure that names none is never counted.
 */
const failureOf = (line) => {
  const text = String(line ?? '').replace(/^\s*First failure:\s*/, '')
  return isTestFailure(text) ? testName(text).replace(/\s+\d+(?:\.\d+)?\s*m?s$/, '') : ''
}

/**
 * The runs among main's newest `FLAKE_WINDOW` where the same failure (the same test) passed its rerun: the records in `reruns` that
 * `noteFlakes` marked and no hunt has counted yet, as run ids. Keyed by the test, not the job: the vitest shards (`verify (vitest i/3)`)
 * hand a file to another shard when files are added, and a flake that moved shard is still the same flake (#2153 review). A failure
 * that names no test is never the same as another.
 */
export function earlierFlakes({ reruns, runs, line }) {
  const test = failureOf(line)
  if (!test) return []
  const recent = new Set(runs.slice(0, FLAKE_WINDOW).map((r) => String(r.id)))
  return Object.entries(reruns ?? {})
    .filter(([id, r]) => r.flaked && !r.counted && recent.has(id) && failureOf(r.line) === test)
    .map(([id]) => id)
}

/**
 * Where the hunt for a failure that keeps coming starts: the newest run that passed without a rerun and is older than the
 * `FLAKE_WINDOW` newest, or the oldest such run when the list is no longer. A break fails by chance on some of its runs, so a run
 * that passed clean after the flakes may carry it: every commit the window covers is a candidate. Null when none is read.
 */
export function cleanGreen({ runs, reruns }) {
  const clean = runs.filter((r) => r.status === 'completed' && r.conclusion === 'success' && !reruns?.[r.id]?.flaked)
  const older = clean.filter((r) => runs.indexOf(r) >= FLAKE_WINDOW)
  return (older[0] ?? clean[clean.length - 1])?.headSha ?? null
}

/**
 * A test that failed on main and passed when only its failed jobs were rerun is marked (`guard.reruns[run].flaked`) and, when the
 * project has a known failures issue (`ci.knownFailuresIssue`), said once on it, with the run, and nothing was reverted. The mark is
 * written down before the comment is posted, so a comment that fails is lost rather than posted again every tick. The comment
 * starts with `GUARD_NOTE`, which the reader of that issue leaves out: it lists flakes a person judged, and these are only passes.
 */
async function noteFlakes({ repo, runs, g, update }) {
  for (const [id, r] of Object.entries(g.reruns ?? {})) {
    const run = runs.find((x) => String(x.id) === id)
    if (!r.test || r.flaked || run?.status !== 'completed' || run.conclusion !== 'success' || (run.attempt ?? 1) <= r.attempt) continue
    r.flaked = true
    await update((fresh) => {
      if (fresh.guard?.reruns?.[id]) fresh.guard.reruns[id].flaked = true
    })
    if (!CI.knownFailures) continue
    // A run the guard blamed a commit for did lead to a revert or an issue (#2082): the note says so, and that they are taken back
    const blame = [g.hunt, ...(g.blamed ?? [])].find((h) => h && String(h.run) === id && filedOf(h))
    const outcome = blame ? `a commit was blamed earlier (${filedOf(blame)}), which the main guard takes back` : 'no commit was blamed and nothing was reverted'
    const body = `${GUARD_NOTE}\nIntermittent failure: ${r.jobs.join(', ')} failed on main at ${short(r.sha)} (${r.url ?? `run ${id}`}) and passed when its failed jobs were rerun, so ${outcome}.${r.line ? ` The first failing line: "${r.line}"` : ''}`
    await postComment(repo, CI.knownFailures, body).catch((e) => {
      if (!(e instanceof GitHubError) || FATAL.has(e.kind)) throw e
    })
  }
}

/**
 * The run a finished hunt filed a revert or an issue for, when it has since passed on a later attempt than the one that failed
 * (#2082: a person reran main's run after the guard blamed a commit, and the same job passed); null while it has not, or when
 * there is nothing filed, or the retraction is done, or the failure came again and again (`repeats`: a rerun that passes is what it always does). A newer run that passes says nothing: the commit may be what a later one fixed.
 */
export function passedAfterBlame({ hunt, runs, now = clock() }) {
  if (!hunt?.endedAt || hunt.retracted?.done || hunt.retracted?.gaveUp || hunt.repeats || !filedOf(hunt)) return null
  // Kept as long as `BLAME_KEEP_MS`, whichever list it is in
  if (now > blameUntil(hunt)) return null
  const run = runs.find((r) => String(r.id) === String(hunt.run))
  return run && run.status === 'completed' && run.conclusion === 'success' && (run.attempt ?? 1) > (hunt.attempt ?? 1) ? run : null
}

/** How many steps a retraction that fails for its own reasons is tried before it is left to a person */
export const RETRACT_TRIES = 10
/** How long a finished hunt's revert and issue can still be taken back after main went green or another hunt began (#2082) */
export const BLAME_KEEP_MS = Number(process.env.PROJECT_BOARD_QUEUE_BLAME_KEEP_MS) || 3 * 24 * 3600_000
const BLAMED_KEPT = 10
/** Until when a finished hunt's revert and issue can be taken back (`BLAME_KEEP_MS` after it ended) */
export const blameUntil = (hunt) => Date.parse(hunt.endedAt) + BLAME_KEEP_MS

/** What a hunt filed, as `revert #2549 and issue #2550`; empty when it filed nothing, so nothing is there to take back */
export const filedOf = (hunt) => [hunt?.revert?.pr ? `revert #${hunt.revert.pr}` : '', hunt?.issue != null ? `issue #${hunt.issue}` : ''].filter(Boolean).join(' and ')

/**
 * Why the guard has main's red to follow, naming the commit, the run and what it filed, so an operator need not read the data
 * folder of the machine it runs on to tell which; null when it has none. An act under way, a hunt not ended, a finished hunt
 * whose revert or issue is not taken back yet, or one kept in `guard.blamed` until `blameUntil`.
 */
export function followed(g, now) {
  if (g.acting) return `it is filing a revert and an issue for main's red ${short(g.acting.red)}${g.acting.issue != null ? ` (issue #${g.acting.issue})` : ''}`
  const red = (h) => `main's red ${short(h.red)} (run ${h.run ?? '?'})`
  if (g.hunt && !g.hunt.endedAt) return `it is hunting the commit that turned ${red(g.hunt)}`
  if (g.hunt && filedOf(g.hunt) && !g.hunt.retracted?.done) return `it follows ${filedOf(g.hunt)}, filed for ${red(g.hunt)}`
  const kept = (g.blamed ?? []).find((b) => !b.retracted?.done && now < blameUntil(b))
  if (kept) return `it keeps ${filedOf(kept) || 'a blame'}, filed for ${red(kept)}, to take back if that run passes when rerun, until ${utcMinute(blameUntil(kept))} UTC`
  return null
}

/**
 * `guard.blamed` with a finished hunt added: what `passedAfterBlame` needs of it once main is green again (the revert that lands
 * has its own green run, and only then does a person rerun the run that was blamed), so the retraction is not lost with the hunt.
 * Kept until retracted, or `BLAME_KEEP_MS`. Null when there is nothing to add.
 */
export function rememberBlame(blamed, hunt, now) {
  if (!hunt?.endedAt || hunt.retracted?.done || !filedOf(hunt)) return null
  const fresh = (blamed ?? []).filter((b) => !b.retracted?.done && now < blameUntil(b) && String(b.run) !== String(hunt.run))
  const { probe: _probe, ...record } = hunt
  return [...fresh, record].slice(-BLAMED_KEPT)
}

/** `pick` of a failed job's log (ci.mjs `failingStepText` or `failureText`); empty when the log cannot be read */
async function fromJobLog(repo, job, pick) {
  if (job?.id == null) return ''
  try {
    return pick(await readJobLog(repo, job.id))
  } catch (e) {
    if (e instanceof GitHubError && FATAL.has(e.kind)) throw e
    return ''
  }
}

/** The text of the step that failed first in a failed job's log, warnings included */
const failingStep = (repo, job) => fromJobLog(repo, job, failingStepText)

/**
 * Sets `job.log` when the step that failed first is a fetch step (`isFetchStep`): its failure, with the causes chained
 * under it, which is what run-failure.mjs reads to tell the network from the commit. The queue and the main guard both call it.
 */
export async function readFetchFailure(repo, job) {
  if (isFetchStep(job.steps?.find((s) => s.conclusion === 'failure')?.name)) job.log = await fromJobLog(repo, job, failureText)
}

/** What an infrastructure failure was, in words: `"Install WebKit" in e2e (webkit 4/5): a failure in a setup step` */
const infraText = (names, step, cause) => `${step ? `step "${step}" in ` : ''}${names.length ? names.join(', ') : 'the run'}: ${CAUSE_TEXT[cause] ?? cause}`

/**
 * The culprits already found and the reverts made of them (`q.guard.known`: `{ sha, subject, pr }`, `pr` the revert's
 * pull request, or null when it was not reverted). Neither a known culprit nor a revert of one is ever a candidate
 * again (#1259 review), and a commit that still carries a known culprit (landed after it, before its revert) is
 * probed **without** it: the full tier on that commit with the culprit's change taken out, so an older failure does
 * not hide or fake a newer one.
 */
export function sortCommits(all, known) {
  const isRevert = (c) => known.some((k) => k.pr && prOfSubject(c.subject) === k.pr)
  const isKnown = (c) => known.some((k) => k.sha === c.sha)
  const listed = all.map((c, pos) => ({ ...c, pos }))
  return { all: listed, commits: listed.filter((c) => !isRevert(c) && !isKnown(c)) }
}

/** The known culprits a commit at `pos` of `all` still carries: landed before it, and not reverted by then */
export function carried(all, known, pos) {
  return known
    .map((k) => ({ k, at: all.findIndex((c) => c.sha === k.sha), revertAt: k.pr ? all.findIndex((c) => prOfSubject(c.subject) === k.pr) : -1 }))
    .filter(({ at, revertAt }) => at >= 0 && at < pos && (revertAt < 0 || revertAt > pos))
    .map(({ k }) => k.sha)
}

/**
 * One guard step. `update(fn)` changes the queue file (the driver's `updateQueue`); `act(found)` is called
 * once with the culprit (`{ red, culprit, how }`), or with `{ red, culprit: null, why }` when it cannot be
 * found, and answers what to record (`outcome` and anything else), or null when another driver holds the
 * lease. `probeCommit` makes a commit without known culprits for a probe. Answers what it did.
 */
export async function guardTick({ q, update, now = clock(), renew, act, retract, dir = QUEUE.conflicts.checkout, failingLine, probeCommit = commitWithout }) {
  if (!QUEUE.guard) return { did: 'off' }
  const g = q.guard ?? {}
  if (g.nextAt && Date.parse(g.nextAt) > now) return { did: 'wait' }
  const repo = config.repository
  const { defaultBranch } = await readRepo(repo)
  const runs = await workflowRuns(repo, WORKFLOW, { event: 'push', branch: defaultBranch })
  const { green, red, unfinished } = mainVerdict(runs)
  await noteFlakes({ repo, runs, g, update })
  // The run a revert and an issue were filed for passed when rerun: the guard takes them back (#2082)
  // The hunt under way or ended, and the ended ones main went green over (`guard.blamed`)
  const passed = retract ? [g.hunt, ...(g.blamed ?? [])].map((h) => ({ h, run: passedAfterBlame({ hunt: h, runs, now }) })).find((x) => x.run) : null
  if (passed) {
    try {
      if (!(await retract(passed.h, passed.run))) return { did: 'yielded' }
    } catch (e) {
      // What GitHub's outage or the machine's state (no network, no login, a limit) stops is waited out; anything else (an issue gone or unreadable)
      // is tried `RETRACT_TRIES` times and then left to a person, and never stops the guard from looking at main's red
      if (!(e instanceof GitHubError) || FATAL.has(e.kind) || isOutage(e)) throw e
      console.error(`[project-board] main guard: could not take back the blame for run ${passed.h.run}: ${e.message}`)
      await update((fresh) => {
        for (const h of [fresh.guard?.hunt, ...(fresh.guard?.blamed ?? [])]) {
          if (h && String(h.run) === String(passed.h.run)) {
            const tries = (h.retracted?.tries ?? 0) + 1
            h.retracted = { ...(h.retracted ?? {}), tries, ...(tries >= RETRACT_TRIES ? { gaveUp: new Date(now).toISOString() } : {}) }
          }
        }
      })
    }
  }
  // Main's newest run still going: a landing not judged yet, which keeps the app running (queueBusy)
  const pending = runs.length > 0 && runs[0].status !== 'completed'
  // Whose landings main's unfinished runs are for (#2087): an instance waits only for a run of a commit it landed
  const pendingShas = runs.filter((r) => r.status !== 'completed').map((r) => r.headSha).filter(Boolean).slice(0, 10)
  const save = (patch) =>
    update((fresh) => {
      const guard = fresh.guard ?? {}
      // A finished hunt that main's green or another hunt replaces is kept, with what it filed, to be taken back later
      const blamed = 'hunt' in patch && guard.hunt && String(patch.hunt?.run) !== String(guard.hunt.run) ? rememberBlame(guard.blamed, guard.hunt, now) : null
      fresh.guard = { ...guard, pending, pendingShas, unfinished, ...patch, ...(blamed ? { blamed } : {}), nextAt: new Date(now + GUARD_MS).toISOString() }
    })
  const hunt = g.hunt ?? null
  const hunted = g.hunted ?? []
  const known = g.known ?? []
  const ctx = { save, now, renew, act, repo, dir, defaultBranch, probeCommit, known, hunted }

  // Green: remembered as the last fully green commit. A hunt is over: the red was not main's for long (a flake), or what it did fixed it
  if (!red) {
    if (hunt?.probe?.branch && !hunt.endedAt) await deleteBranch(repo, hunt.probe.branch).catch(() => {})
    save({ green: green ?? g.green ?? null, hunt: null })
    return { did: 'green', green }
  }
  // A hunt under way goes on. A newer red waits for it and is not dropped: once the hunt ends, the newest red not yet
  // looked into starts the next one, over the commits since the last green one without what is known already
  if (hunt && !hunt.endedAt) return await stepHunt({ hunt, ...ctx })
  if (hunted.includes(red.headSha)) {
    save({})
    return { did: 'acted', outcome: hunt?.outcome ?? null }
  }
  const lastGreen = green ?? g.green ?? null
  const jobs = await diagnose(repo, red)
  const line = jobs.first && failingLine ? await failingLine(repo, jobs.first) : ''
  const base = { red: red.headSha, run: red.id, url: red.url ?? null, jobs: jobs.names, line, attempt: red.attempt ?? 1, kind: jobs.kind, cause: jobs.cause, step: jobs.step ?? null, at: new Date(now).toISOString() }
  const stop = async (why) => {
    const record = await act({ red: base, culprit: null, why })
    if (!record) return { did: 'yielded' }
    save({ hunt: { ...base, ...record, endedAt: new Date(now).toISOString() }, hunted: [...hunted, base.red].slice(-50) })
    return { did: 'unknown', why }
  }
  // A failure in the runner's setup is not the commit's (#1435, 2026-10-21: a package source answered 403 to the browser
  // install and the queue opened a revert of reviewed work): the job is rerun once, and a commit is looked for only if the
  // rerun fails inside the test steps. A second infrastructure failure is reported, never reverted.
  // Nor is a test that failed once (#1496, 2026-10-23: a flaky test failed on a commit that did not touch it, and the hunt reverted
  // that commit): only the failed jobs are rerun, once, and a commit is looked for only if they fail again. A pass ends it, main is
  // green again, and the failure is noted as intermittent (`noteFlakes`).
  let listed = null
  // One record per run (`guard.reruns`, by run id), not one for the newest: while a rerun of one red run is going, `mainVerdict`
  // shows the older red run, and a single slot would have each rerun the other for ever
  const rerun = g.reruns?.[red.id] ?? (g.rerun?.run === red.id ? g.rerun : null)
  // The same test has passed its rerun on main lately, often enough that this is no flake (`FLAKE_REPEATS`): hunted without another rerun
  const flakes = jobs.kind === 'test' && !rerun ? earlierFlakes({ reruns: g.reruns, runs, line }) : []
  const repeats = flakes.length >= FLAKE_REPEATS - 1 ? { times: flakes.length + 1, window: FLAKE_WINDOW } : null
  if (repeats) {
    base.repeats = repeats
    // Those flakes are spent on this hunt: the next failure of the test starts the count over
    await update((fresh) => {
      for (const id of flakes) if (fresh.guard?.reruns?.[id]) fresh.guard.reruns[id].counted = true
    })
  }
  // A failure that keeps coming is hunted from before the window it was counted in, not from the run that passed its rerun last
  const greenSha = repeats ? cleanGreen({ runs, reruns: g.reruns }) : lastGreen
  const unconfirmed = jobs.kind === 'test' && !repeats && (!rerun || (red.attempt ?? 1) <= rerun.attempt)
  if (jobs.kind === 'infrastructure' || unconfirmed) {
    const what = infraText(jobs.names, jobs.step, jobs.cause)
    const failure = jobs.kind === 'test' ? 'a test failure' : 'an infrastructure failure'
    if (!rerun) {
      if (renew && !renew()) return { did: 'yielded' }
      // Written down before it is asked for, as the queue does: a rerun asked for twice would spend the one it is allowed
      save({ reruns: boundedReruns(g.reruns, red.id, { attempt: red.attempt ?? 1, at: base.at, what, shutdown: jobs.shutdown === true, jobs: jobs.names, ...(jobs.kind === 'test' ? { test: true, sha: red.headSha, url: base.url, line } : {}) }) })
      try {
        await rerunRun(repo, red.id, { failedOnly: true })
      } catch (e) {
        if (!(e instanceof GitHubError) || FATAL.has(e.kind)) throw e
        return stop(`it is ${failure} (${what}), and GitHub refused to rerun the job: ${e.message} Nothing was reverted.`)
      }
      return { did: 'rerun', run: red.id }
    }
    // Asked for, and GitHub has not started it yet
    if ((red.attempt ?? 1) <= rerun.attempt) {
      if (now - Date.parse(rerun.at) <= RERUN_STUCK_MS) {
        save({})
        return { did: 'waiting', run: red.id }
      }
      return stop(`it is ${failure} (${what}), and the rerun asked for at ${rerun.at.slice(11, 16)} UTC has not started. Nothing was reverted.`)
    }
    // A timeout, or a job on the flaky list, that fails again after a rerun may be the commit's (it hangs, it breaks that job
    // only), so it is looked for as a test failure. A timeout inside a step that sets the job up (#1503: three e2e shards
    // ran out of time in `playwright install`, a slow package mirror) is the setup's, like a failure there: nothing of the
    // commit's tests ran, so it is the runner's unless a commit since the last green one changed what the setup installs.
    //
    // A runner shutdown (#1507) that hits the same job again on the rerun is not a blip: a commit can exhaust the runner's
    // memory or disk, and GitHub then says only that the runner was shut down. It is looked for as a test failure, and
    // reverted if the hunt finds it. The first time, and a different job's, are still the runner's: rerun, and reported.
    const again = jobs.shutdown === true && rerun.shutdown === true && jobs.names.some((name) => (rerun.jobs ?? []).includes(name))
    // The first attempt failed in a test, and the rerun failed in a step that is not a test (setup, storing results): that neither confirms the failure nor clears
    // it, so no commit is blamed for it
    if (rerun.test)
      return stop(`a test failed (${rerun.jobs.join(', ')}${rerun.line ? `:${rerun.line}` : ''}), and its rerun failed in ${what}, so the failure was neither confirmed nor cleared. Nothing was reverted: rerun the job by hand.`)
    if (again || (jobs.cause !== 'setup' && jobs.cause !== 'runner' && jobs.cause !== 'storage' && !jobs.inSetup)) base.kind = 'test'
    else {
      // Failed in setup (or lost its runner) again. Setup runs on the runner, but what it installs is a commit's to change:
      // the browser's version comes from the lockfile, the system libraries from build.yml, and none of that runs on a pull
      // request (only main's full tier), so a bad bump lands green and fails here on every attempt (#1450 review). When a
      // commit since the last green one changed such an input, it is hunted; else the runner's, and reported.
      let touched = []
      let unlisted = ''
      if (jobs.cause === 'setup' || jobs.inSetup) {
        if (!greenSha || !dir) unlisted = ' The commits since the last green one could not be listed to see whether one changed what the setup installs.'
        else {
          try {
            ;({ commits: listed } = await commitsBetween(dir, repo, defaultBranch, greenSha, red.headSha))
            touched = listed.filter((c) => c.files.some((f) => QUEUE.guard.setupInputs.some((p) => pathMatches(p, f))))
          } catch (e) {
            if (!(e instanceof GitError)) throw e
            unlisted = ` The commits since the last green one could not be listed to see whether one changed what the setup installs: ${e.message}`
          }
        }
      }
      // The failing step names the network or a package source (a 403, a gateway error, a timeout, a mirror out of step) on any of
      // its lines, not only the first error one (a real outage prints "could not connect" as warnings and then "Unable to locate
      // package"): an outage that lasted through the rerun, whatever the commits touched. Hunting would blame one of them for the
      // runner's failure (#1429's harm). Leaning to "network" costs an issue while main stays red; the other way blames a commit.
      if (touched.length && looksLikeNetworkError(`${base.line}\n${await failingStep(repo, jobs.first)}`))
        return stop(
          `it is an infrastructure failure (${what}), and it failed the same way again after one rerun. Its failing step names the network or a package source, so none of the ${touched.length} commit${touched.length === 1 ? '' : 's'} that changed what the setup installs (${touched.map((c) => short(c.sha)).join(', ')}) is blamed. Nothing was reverted: rerun the job by hand, or look at the runner.`,
        )
      if (!touched.length)
        return stop(
          `it is an infrastructure failure (${what}), and it failed the same way again after one rerun.${
            listed ? ` None of the ${listed.length} commit${listed.length === 1 ? '' : 's'} since the last green one changed what the setup installs (queue.guard.setupInputs), so none is blamed.` : unlisted || ''
          } Nothing was reverted: rerun the job by hand, or look at the runner.`,
        )
      base.kind = 'setup'
      base.touched = touched.map((c) => short(c.sha))
    }
  }
  if (!greenSha) return stop(`no fully green commit of main is known in its last ${runs.length} runs, so the commits to look at are not known.`)
  if (!dir) return stop('the queue has no checkout to list the commits since the last green one in.')
  try {
    if (!listed) ({ commits: listed } = await commitsBetween(dir, repo, defaultBranch, greenSha, red.headSha))
  } catch (e) {
    if (!(e instanceof GitError)) throw e
    return stop(`listing the commits since the last green one, ${short(greenSha)}, failed: ${e.message}`)
  }
  if (!listed.length) return stop(`no commit is on main between the last green one, ${short(greenSha)}, and ${short(red.headSha)}.`)
  const { all, commits } = sortCommits(listed, known)
  // The red commit still carries a known culprit: it may be red only for that one, so its own run proves nothing
  const endCarries = carried(all, known, all.length).length > 0
  // A failure counted from earlier flakes was not rerun, so the red commit is run once first (`retest`): it is red only if it fails again
  const retest = Boolean(repeats) && !endCarries
  const fresh = { ...base, green: greenSha, all, commits, good: -1, bad: endCarries || retest ? null : commits.length - 1, probe: null, ...(retest ? { retest } : {}) }
  // Nothing left but known culprits and their reverts: this red is theirs, already reported
  if (!commits.length) {
    save({ hunt: { ...fresh, outcome: 'explained', endedAt: new Date(now).toISOString() }, hunted: [...hunted, base.red].slice(-50) })
    return { did: 'explained' }
  }
  // A commit whose files the failed jobs never run for is not their culprit (#2794: a window-only commit blamed for a host test
  // on Windows, the only one since the last green). The red commit carrying a known culprit is that one's to answer first
  const answer = endCarries ? null : await reachOf(await topLevel(dir), red.headSha, jobs.names, commits)
  const able = reachable(commits, answer)
  if (!able.length) {
    base.unreached = { shas: commits.map((c) => c.sha), jobs: jobs.names }
    // `reach` is what a batch would run for those files (main's own full tier runs every job for every commit), so the failure
    // that came again on its rerun may be a file the script does not count, the runner, or a change from outside: said as such
    return stop(
      `no commit since the last green one (${commits.map((c) => short(c.sha)).join(', ')}) changed a file that ${QUEUE.guard.reachScript} counts for ${jobs.names.join(', ')}, so none is blamed and nothing was reverted. It failed again when rerun: look at the failing test, the runner, or a file the script should count for ${jobs.names.length === 1 ? 'this job' : 'these jobs'}.`,
    )
  }
  if (commits.length === 1 && !endCarries && !retest) return finish({ hunt: fresh, culprit: commits[0], how: 'the only commit since the last green one', ...ctx })
  // The only one that can reach the failed jobs is a suspect, confirmed with the full tier around it before anything is done about it
  const confirm = commits.length > 1 && able.length === 1 ? { index: commits.indexOf(able[0]), how: `the only commit since the last green one whose files reach ${jobs.names.join(', ')}` } : null
  return await stepHunt({ hunt: { ...fresh, confirm }, ...ctx })
}

async function finish({ hunt, culprit, how, save, now, act, known, hunted }) {
  const record = await act({ red: hunt, culprit, how })
  // Another driver holds the lease now: it acts
  if (!record) return { did: 'yielded' }
  save({
    hunt: { ...hunt, probe: null, culprit: { sha: culprit.sha, subject: culprit.subject, how }, ...record, endedAt: new Date(now).toISOString() },
    hunted: [...hunted, hunt.red].slice(-50),
    // Known from now on: never a candidate again, and taken out of the commits that still carry it when they are probed
    known: [...known, { sha: culprit.sha, subject: culprit.subject, pr: record.revert?.pr ?? null }].slice(-50),
  })
  return { did: 'culprit', culprit: culprit.sha, how }
}

/** One bisect step: start the probe's run, or read it and halve the range */
async function stepHunt(ctx) {
  const { hunt, save, now, renew, act, repo, dir, defaultBranch, probeCommit, known, hunted } = ctx
  const ended = (record) => save({ hunt: { ...hunt, probe: null, ...record, endedAt: new Date(now).toISOString() }, hunted: [...hunted, hunt.red].slice(-50) })
  const step = nextStep(hunt)
  // The suspect by paths was not the first red commit: bisect what is left, its probes' answers kept
  if (step.refuted) return await stepHunt({ ...ctx, hunt: { ...hunt, confirm: null, refuted: hunt.confirm.how } })
  if (step.culprit) return finish({ ...ctx, culprit: step.culprit, how: step.how })
  const probe = hunt.probe
  if (!probe || probe.sha !== step.probe.sha || probe.again) {
    if (renew && !renew()) return { did: 'yielded' }
    const branch = probeBranch(step.probe.sha)
    // A commit still carrying a known culprit is probed without it: that commit with the culprit's change taken out
    const without = carried(hunt.all ?? hunt.commits, known, step.probe.pos ?? step.index)
    let head = step.probe.sha
    if (without.length) {
      const made = await probeCommit({ dir, repo, defaultBranch, base: step.probe.sha, shas: without, branch, message: `Probe: ${step.probe.subject}, without ${without.map(short).join(', ')}\n` })
      if (made.error) {
        const record = await act({ red: hunt, culprit: null, why: `${short(step.probe.sha)} could not be probed without ${without.map(short).join(', ')}: ${made.error}` })
        if (!record) return { did: 'yielded' }
        ended(record)
        return { did: 'unknown' }
      }
      head = made.sha
    } else {
      try {
        await createBranch(repo, branch, step.probe.sha)
      } catch (e) {
        if (!(e instanceof GitHubError) || FATAL.has(e.kind)) throw e
        // Left by an earlier try: it points at the same commit, so it is used as it is
      }
    }
    await dispatchOn(repo, [WORKFLOW], branch, head, CI.fullTier ? { tier: 'full' } : undefined)
    // Two counters: the runs a probe lost (cancelled) and the dispatches that ran on the old commit (stray) are each started again once, and one does not use up the other
    const same = probe?.sha === step.probe.sha
    const tries = same ? (probe.tries ?? 1) + (probe.stray ? 0 : 1) : 1
    const strays = same ? (probe.strays ?? 0) + (probe.stray ? 1 : 0) : 0
    save({ hunt: { ...hunt, probe: { sha: step.probe.sha, head, without, index: step.index, end: step.end === true, branch, at: new Date(now).toISOString(), tries, strays } } })
    return { did: 'probing', sha: step.probe.sha }
  }
  const runs = (await workflowRuns(repo, WORKFLOW, { branch: probe.branch, event: 'workflow_dispatch' })).filter((r) => r.headSha === (probe.head ?? probe.sha))
  // Started after this probe was: a run of an earlier try on the same commit does not answer it
  const run = runs.find((r) => !r.createdAt || Date.parse(r.createdAt) >= Date.parse(probe.at) - 60_000)
  // The dispatch ran on the branch as GitHub still had it (#2201), so no run of this commit will come: started again, as a cancelled one is
  const onOldCommit = !run && (probe.strays ?? 0) < 1 ? await strayRuns(repo, [WORKFLOW], probe.branch, probe.head ?? probe.sha, probe.at) : []
  if (onOldCommit.length) {
    await cancelStray(repo, onOldCommit)
    save({ hunt: { ...hunt, probe: { ...probe, again: true, stray: true } } })
    return { did: 'retry', sha: probe.sha }
  }
  if (!run || run.status !== 'completed') {
    // No runner, or a run that never ends: the hunt gives up rather than wait for good
    if (now - Date.parse(probe.at) > PROBE_MAX_MS) {
      await deleteBranch(repo, probe.branch).catch(() => {})
      const record = await act({ red: hunt, culprit: null, why: `the full tier's run on ${short(probe.sha)} (a bisect step) had not finished after ${Math.round(PROBE_MAX_MS / 60_000)} minutes.` })
      if (!record) return { did: 'yielded' }
      ended(record)
      return { did: 'unknown' }
    }
    save({ hunt })
    return { did: 'waiting', sha: probe.sha }
  }
  const dropBranch = () => deleteBranch(repo, probe.branch).catch(() => {})
  const unjudged = async (why) => {
    await dropBranch()
    const record = await act({ red: hunt, culprit: null, why })
    if (!record) return { did: 'yielded' }
    ended(record)
    return { did: 'unknown' }
  }
  // The rerun of a probe's failed jobs (below) is not seen yet: the run still shows the attempt that failed
  if (probe.rerun && (run.attempt ?? 1) <= probe.rerun.attempt) {
    if (now - Date.parse(probe.rerun.at) > RERUN_STUCK_MS) return await unjudged(`the full tier's run on ${short(probe.sha)} (a bisect step) failed in ${probe.rerun.what}, and the rerun asked for at ${probe.rerun.at.slice(11, 16)} UTC has not started. No commit is blamed.`)
    save({ hunt })
    return { did: 'waiting', sha: probe.sha }
  }
  // A probe that failed in a step that sets the job up, or lost its runner, says nothing about the commit (#1453, as #1435 for main's own
  // run): rerun its failed jobs once, and when it fails that way again, end the hunt rather than blame a commit for the runner's outage
  if (!['success', 'cancelled', 'skipped'].includes(run.conclusion)) {
    const why = await diagnose(repo, run)
    // Only the setup's and the runner's (as for main's own run): a timeout outside a setup step, a job on the flaky list or a runner shutdown
    // may be the commit's (it hangs, it exhausts the runner), so that probe stays red. So does a failed test, on its first failure (#1496):
    // a probe that had to fail twice would read red a quarter of the time for a break that fails half of them, and the bisect would
    // move past it and blame a later commit
    if (why.kind === 'infrastructure' && !why.shutdown && (why.cause === 'setup' || why.cause === 'runner' || why.cause === 'storage' || why.inSetup)) {
      const what = infraText(why.names, why.step, why.cause)
      if (probe.rerun) return await unjudged(`the full tier's run on ${short(probe.sha)} (a bisect step) failed in ${what}, the same way again after one rerun. No commit is blamed, and nothing was reverted.`)
      if (renew && !renew()) return { did: 'yielded' }
      save({ hunt: { ...hunt, probe: { ...probe, rerun: { attempt: run.attempt ?? 1, at: new Date(now).toISOString(), what } } } })
      try {
        await rerunRun(repo, run.id, { failedOnly: true })
      } catch (e) {
        if (!(e instanceof GitHubError) || FATAL.has(e.kind)) throw e
        return await unjudged(`the full tier's run on ${short(probe.sha)} (a bisect step) failed in ${what}, and GitHub refused to rerun it: ${e.message} No commit is blamed.`)
      }
      return { did: 'rerun', sha: probe.sha }
    }
  }
  await dropBranch()
  if (run.conclusion === 'cancelled' || run.conclusion === 'skipped') {
    // Started again once; cancelled twice, the bisect cannot go on
    if ((probe.tries ?? 1) < 2) {
      save({ hunt: { ...hunt, probe: { ...probe, again: true } } })
      return { did: 'retry', sha: probe.sha }
    }
    const record = await act({ red: hunt, culprit: null, why: `the full tier's run on ${short(probe.sha)} (a bisect step) was cancelled twice.` })
    if (!record) return { did: 'yielded' }
    ended(record)
    return { did: 'unknown' }
  }
  // The red commit passed when run again (`retest`): the failure is intermittent, and no commit is blamed
  if (probe.end && hunt.retest && run.conclusion === 'success') {
    const record = await act({ red: hunt, culprit: null, why: `the failure came ${hunt.repeats.times} times in main's last ${hunt.repeats.window} runs, but the full tier passed when run again on the red commit ${short(probe.sha)} itself, so it is intermittent. No commit is blamed, and nothing was reverted.` })
    if (!record) return { did: 'yielded' }
    ended(record)
    return { did: 'unknown' }
  }
  // The red commit, without the known culprits it carries, passed: this red is theirs, already reported
  if (probe.end && run.conclusion === 'success') {
    save({ hunt: { ...hunt, probe: null, outcome: 'explained', endedAt: new Date(now).toISOString() }, hunted: [...hunted, hunt.red].slice(-50) })
    return { did: 'explained' }
  }
  const next = run.conclusion === 'success' ? { ...hunt, good: probe.index, probe: null } : { ...hunt, bad: probe.index, probe: null }
  return await stepHunt({ ...ctx, hunt: next })
}
