import { GitHubError, FATAL, GUARD_NOTE, jobNotes, postComment, readJobLog, readRepo, rerunRun, runJobSteps, workflowRuns } from './github.mjs'
import { failureText } from './ci.mjs'
import { CI, config, QUEUE } from './config.mjs'
import { fetchRefs, git, GitError, remoteFor, topLevel } from './git.mjs'
import { short } from './util.mjs'
import { CAUSE_TEXT, classifyRun, isFetchStep, jobFailure, RERUN_STUCK_MS } from './run-failure.mjs'
import { now as clock } from './clock.mjs'
import { runProgram } from './system.mjs'
import { answerOf } from './pre-pr.mjs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const GUARD_MS = Number(process.env.PROJECT_BOARD_QUEUE_GUARD_MS) || 2 * 60_000
const WORKFLOW = 'build.yml'
const REF_SPACE = 'refs/centralu-guard'

const SAYS_NOTHING = new Set([null, undefined, 'cancelled', 'skipped'])

export function mainVerdict(runs, { green: knownGreen = null, hunt = null } = {}) {
  const reported = hunt?.endedAt ? hunt.run : null
  const lastSaid = (r) => (r.id === reported ? 'failure' : r.headSha === knownGreen ? 'success' : null)
  const conclusion = (r) => (r.status === 'completed' && !SAYS_NOTHING.has(r.conclusion) ? r.conclusion : lastSaid(r))
  const done = runs.map((r) => ({ ...r, conclusion: conclusion(r) })).filter((r) => r.conclusion)
  const greenAt = done.findIndex((r) => r.conclusion === 'success')
  const redAt = done.findIndex((r) => r.conclusion !== 'success')
  const green = greenAt >= 0 ? done[greenAt].headSha : null
  const red = redAt >= 0 && (greenAt < 0 || redAt < greenAt) ? runs.find((r) => r.id === done[redAt].id) : null
  return { green, red }
}

async function reachOf(root, red, jobs, commits) {
  const script = QUEUE.guard.reachScript
  if (!script) return null
  let text
  try {
    text = await git(root, ['show', `${red}:${script}`])
  } catch (e) {
    if (e instanceof GitError) return null
    throw e
  }
  const folder = await mkdtemp(join(tmpdir(), 'cc-board-reach-'))
  try {
    const file = join(folder, 'reach.mjs')
    await writeFile(file, text)
    const input = JSON.stringify({ jobs, commits: commits.map((c) => ({ sha: c.sha, files: c.files })) })
    const { stdout } = await runProgram(process.execPath, [file, '--reach'], { cwd: folder, input, timeoutMs: 60_000, tree: true, windowsHide: true })
    const answer = answerOf(stdout)
    const reach = answer?.reach
    if (!reach || typeof reach !== 'object' || !Object.values(reach).every((v) => typeof v === 'boolean')) return null
    return reach
  } catch (e) {
    console.error(`[project-board] main guard: ${script} --reach gave no answer: ${e?.message ?? e}`)
    return null
  } finally {
    await rm(folder, { recursive: true, force: true }).catch(() => {})
  }
}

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
  return { root, commits: out }
}

async function commitsSince({ dir, repo, defaultBranch, green, red, jobs }) {
  if (!green) return { unlisted: "no fully green commit is known in main's last runs" }
  if (!dir) return { green, unlisted: 'the queue has no checkout to list them in' }
  try {
    const { root, commits } = await commitsBetween(dir, repo, defaultBranch, green, red)
    if (!commits.length) return { green, unlisted: `no commit is on main between it and ${short(red)}` }
    const reach = await reachOf(root, red, jobs, commits)
    return { green, commits: commits.map(({ sha, subject }) => ({ sha, subject, ...(reach ? { reaches: reach[sha] !== false } : {}) })) }
  } catch (e) {
    if (!(e instanceof GitError)) throw e
    return { green, unlisted: e.message }
  }
}

async function diagnose(repo, run, { flaky = QUEUE.flakyJobs } = {}) {
  const jobs = await runJobSteps(repo, run.id)
  let failed = jobs.filter((j) => j.conclusion && !['success', 'skipped', 'neutral', 'cancelled'].includes(j.conclusion))
  const cancelled = failed.length ? [] : jobs.filter((j) => j.conclusion === 'cancelled')
  for (const j of [...failed, ...cancelled]) {
    j.notes = j.id != null ? await jobNotes(repo, j.id) : []
    await readFetchFailure(repo, j)
  }
  failed = [...failed, ...cancelled.filter((j) => jobFailure(j, { flaky })?.cause !== 'cancelled')]
  const why = classifyRun(run, jobs, { flaky })
  const first = (why.job && failed.find((j) => String(j.id) === why.job.id)) ?? failed[0] ?? null
  return { names: failed.map((j) => j.name), first, kind: why.real ? 'test' : 'infrastructure', cause: why.cause, step: why.step, inSetup: why.inSetup, shutdown: why.shutdown }
}

const RERUNS_KEPT = 30

const boundedReruns = (reruns, id, record) => Object.fromEntries(Object.entries({ ...(reruns ?? {}), [id]: record }).slice(-RERUNS_KEPT))

async function noteFlakes({ repo, runs, g, update }) {
  for (const [id, r] of Object.entries(g.reruns ?? {})) {
    const run = runs.find((x) => String(x.id) === id)
    if (!r.test || r.flaked || run?.status !== 'completed' || run.conclusion !== 'success' || (run.attempt ?? 1) <= r.attempt) continue
    r.flaked = true
    await update((fresh) => {
      if (fresh.guard?.reruns?.[id]) fresh.guard.reruns[id].flaked = true
    })
    if (!CI.knownFailures) continue
    const filed = String(g.hunt?.run) === id && g.hunt.issue != null ? ` Issue #${g.hunt.issue} was filed for that failure.` : ''
    const body = `${GUARD_NOTE}\nIntermittent failure: ${r.jobs.join(', ')} failed on main at ${short(r.sha)} (${r.url ?? `run ${id}`}) and passed when its failed jobs were rerun.${filed}${r.line ? ` The first failing line: "${r.line}"` : ''}`
    await postComment(repo, CI.knownFailures, body).catch((e) => {
      if (!(e instanceof GitHubError) || FATAL.has(e.kind)) throw e
    })
  }
}

async function fromJobLog(repo, job, pick) {
  if (job?.id == null) return ''
  try {
    return pick(await readJobLog(repo, job.id))
  } catch (e) {
    if (e instanceof GitHubError && FATAL.has(e.kind)) throw e
    return ''
  }
}

export async function readFetchFailure(repo, job) {
  if (isFetchStep(job.steps?.find((s) => s.conclusion === 'failure')?.name)) job.log = await fromJobLog(repo, job, failureText)
}

const infraText = (names, step, cause) => `${step ? `step "${step}" in ` : ''}${names.length ? names.join(', ') : 'the run'}: ${CAUSE_TEXT[cause] ?? cause}`

export async function guardTick({ q, update, now = clock(), renew, act, dir = QUEUE.conflicts.checkout, failingLine }) {
  if (!QUEUE.guard) return { did: 'off' }
  const g = q.guard ?? {}
  if (g.nextAt && Date.parse(g.nextAt) > now) return { did: 'wait' }
  const repo = config.repository
  const { defaultBranch } = await readRepo(repo)
  const runs = await workflowRuns(repo, WORKFLOW, { event: 'push', branch: defaultBranch })
  const { green, red } = mainVerdict(runs, g)
  await noteFlakes({ repo, runs, g, update })
  const pending = runs.length > 0 && runs[0].status !== 'completed'
  const pendingShas = runs.filter((r) => r.status !== 'completed').map((r) => r.headSha).filter(Boolean).slice(0, 10)
  const save = (patch) =>
    update((fresh) => {
      fresh.guard = { ...(fresh.guard ?? {}), pending, pendingShas, ...patch, nextAt: new Date(now + GUARD_MS).toISOString() }
    })
  save({})
  if (g.acting?.found) return { did: (await act(g.acting.found)) ? 'finished' : 'yielded' }
  if (!red) {
    save({ green: green ?? g.green ?? null, ...(green ? { hunt: null } : {}) })
    return { did: 'green', green }
  }
  const reported = g.hunt?.endedAt ? g.hunt : null
  const testReported = reported && reported.kind !== 'infrastructure'
  if (reported?.run === red.id && (testReported || SAYS_NOTHING.has(red.conclusion))) return { did: 'acted' }
  const rerun = g.reruns?.[red.id]
  const started = rerun && (red.attempt ?? 1) > rerun.attempt
  if (rerun && !started && now - Date.parse(rerun.at) <= RERUN_STUCK_MS) return { did: 'waiting', run: red.id }
  if (rerun && testReported) return { did: 'acted' }

  const jobs = await diagnose(repo, red)
  const line = jobs.first && failingLine ? await failingLine(repo, jobs.first) : ''
  const at = new Date(now).toISOString()
  const what = infraText(jobs.names, jobs.step, jobs.cause)
  const failure = `It is ${jobs.kind === 'test' ? 'a test failure' : 'an infrastructure failure'} (${what})`
  const report = async (why, kind = jobs.kind) => {
    if (testReported || (reported && kind === 'infrastructure')) return { did: 'acted' }
    const since = await commitsSince({ dir, repo, defaultBranch, green: green ?? g.green, red: red.headSha, jobs: jobs.names })
    const found = { red: { red: red.headSha, run: red.id, url: red.url ?? null, jobs: jobs.names, line, kind, step: jobs.step ?? null, at, ...since }, why }
    return { did: (await act(found)) ? 'reported' : 'yielded' }
  }
  if (!rerun) {
    if (renew && !renew()) return { did: 'yielded' }
    save({ reruns: boundedReruns(g.reruns, red.id, { attempt: red.attempt ?? 1, at, shutdown: jobs.shutdown === true, jobs: jobs.names, ...(jobs.kind === 'test' ? { test: true, sha: red.headSha, url: red.url ?? null, line } : {}) }) })
    try {
      await rerunRun(repo, red.id, { failedOnly: true })
    } catch (e) {
      if (!(e instanceof GitHubError) || FATAL.has(e.kind)) throw e
      return report(`${failure}, and GitHub refused to rerun the job: ${e.message}`)
    }
    return { did: 'rerun', run: red.id }
  }
  if (!started) return report(`${failure}, and the rerun asked for at ${rerun.at.slice(11, 16)} UTC has not started.`)
  if (jobs.kind === 'test') return report(`${failure}, and it failed again when its failed jobs were rerun once.`)
  if (rerun.test)
    return report(`A test failed (${rerun.jobs.join(', ')}${rerun.line ? `:${rerun.line}` : ''}), and its rerun failed in ${what}, so the failure was neither confirmed nor cleared. Rerun the job by hand.`, 'test')
  const shutAgain = jobs.shutdown === true && rerun.shutdown === true && jobs.names.some((name) => (rerun.jobs ?? []).includes(name))
  const runners = !shutAgain && (jobs.inSetup || ['setup', 'runner', 'storage'].includes(jobs.cause))
  return runners
    ? report(`${failure}, and it failed the same way again after one rerun. Rerun the job by hand, or look at the runner.`)
    : report(`It failed again after one rerun (${what}), and a commit can be the cause.`, 'test')
}
