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
export const PROBE_MAX_MS = Number(process.env.PROJECT_BOARD_QUEUE_PROBE_MS) || 2 * 3600_000
const WORKFLOW = 'build.yml'
const REF_SPACE = 'refs/centralu-guard'

export function mainVerdict(runs) {
  const done = runs.filter((r) => r.status === 'completed' && r.conclusion !== 'cancelled' && r.conclusion !== 'skipped')
  const greenAt = done.findIndex((r) => r.conclusion === 'success')
  const redAt = done.findIndex((r) => r.conclusion !== 'success')
  const green = greenAt >= 0 ? done[greenAt].headSha : null
  const red = redAt >= 0 && (greenAt < 0 || redAt < greenAt) ? done[redAt] : null
  return { green, red, unfinished: runs.filter((r) => r.status !== 'completed').length }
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
    return { reach }
  } catch (e) {
    console.error(`[project-board] main guard: ${script} --reach gave no answer: ${e?.message ?? e}`)
    return null
  } finally {
    await rm(folder, { recursive: true, force: true }).catch(() => {})
  }
}

export const reachable = (commits, answer) => (answer ? commits.filter((c) => answer.reach[c.sha] !== false) : commits)

function bisectStep(commits, good, bad) {
  if (bad - good <= 1) return { culprit: commits[bad] }
  return { probe: commits[Math.floor((good + bad) / 2)], index: Math.floor((good + bad) / 2) }
}

export function nextStep(hunt) {
  const { commits, good, bad, confirm } = hunt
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

export const probeBranch = (sha) => `queue/bisect-${String(sha).slice(0, 12)}`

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

export async function diagnose(repo, run, { flaky = QUEUE.flakyJobs } = {}) {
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

export const FLAKE_REPEATS = 3
export const FLAKE_WINDOW = 20

const failureOf = (line) => {
  const text = String(line ?? '').replace(/^\s*First failure:\s*/, '')
  return isTestFailure(text) ? testName(text).replace(/\s+\d+(?:\.\d+)?\s*m?s$/, '') : ''
}

export function earlierFlakes({ reruns, runs, line }) {
  const test = failureOf(line)
  if (!test) return []
  const recent = new Set(runs.slice(0, FLAKE_WINDOW).map((r) => String(r.id)))
  return Object.entries(reruns ?? {})
    .filter(([id, r]) => r.flaked && !r.counted && recent.has(id) && failureOf(r.line) === test)
    .map(([id]) => id)
}

export function cleanGreen({ runs, reruns }) {
  const clean = runs.filter((r) => r.status === 'completed' && r.conclusion === 'success' && !reruns?.[r.id]?.flaked)
  const older = clean.filter((r) => runs.indexOf(r) >= FLAKE_WINDOW)
  return (older[0] ?? clean[clean.length - 1])?.headSha ?? null
}

async function noteFlakes({ repo, runs, g, update }) {
  for (const [id, r] of Object.entries(g.reruns ?? {})) {
    const run = runs.find((x) => String(x.id) === id)
    if (!r.test || r.flaked || run?.status !== 'completed' || run.conclusion !== 'success' || (run.attempt ?? 1) <= r.attempt) continue
    r.flaked = true
    await update((fresh) => {
      if (fresh.guard?.reruns?.[id]) fresh.guard.reruns[id].flaked = true
    })
    if (!CI.knownFailures) continue
    const blame = [g.hunt, ...(g.blamed ?? [])].find((h) => h && String(h.run) === id && filedOf(h))
    const outcome = blame ? `a commit was blamed earlier (${filedOf(blame)}), which the main guard takes back` : 'no commit was blamed and nothing was reverted'
    const body = `${GUARD_NOTE}\nIntermittent failure: ${r.jobs.join(', ')} failed on main at ${short(r.sha)} (${r.url ?? `run ${id}`}) and passed when its failed jobs were rerun, so ${outcome}.${r.line ? ` The first failing line: "${r.line}"` : ''}`
    await postComment(repo, CI.knownFailures, body).catch((e) => {
      if (!(e instanceof GitHubError) || FATAL.has(e.kind)) throw e
    })
  }
}

export function passedAfterBlame({ hunt, runs, now = clock() }) {
  if (!hunt?.endedAt || hunt.retracted?.done || hunt.retracted?.gaveUp || hunt.repeats || !filedOf(hunt)) return null
  if (now > blameUntil(hunt)) return null
  const run = runs.find((r) => String(r.id) === String(hunt.run))
  return run && run.status === 'completed' && run.conclusion === 'success' && (run.attempt ?? 1) > (hunt.attempt ?? 1) ? run : null
}

export const RETRACT_TRIES = 10
export const BLAME_KEEP_MS = Number(process.env.PROJECT_BOARD_QUEUE_BLAME_KEEP_MS) || 3 * 24 * 3600_000
const BLAMED_KEPT = 10
export const blameUntil = (hunt) => Date.parse(hunt.endedAt) + BLAME_KEEP_MS

export const filedOf = (hunt) => [hunt?.revert?.pr ? `revert #${hunt.revert.pr}` : '', hunt?.issue != null ? `issue #${hunt.issue}` : ''].filter(Boolean).join(' and ')

export function followed(g, now) {
  if (g.acting) return `it is filing a revert and an issue for main's red ${short(g.acting.red)}${g.acting.issue != null ? ` (issue #${g.acting.issue})` : ''}`
  const red = (h) => `main's red ${short(h.red)} (run ${h.run ?? '?'})`
  if (g.hunt && !g.hunt.endedAt) return `it is hunting the commit that turned ${red(g.hunt)}`
  if (g.hunt && filedOf(g.hunt) && !g.hunt.retracted?.done) return `it follows ${filedOf(g.hunt)}, filed for ${red(g.hunt)}`
  const kept = (g.blamed ?? []).find((b) => !b.retracted?.done && now < blameUntil(b))
  if (kept) return `it keeps ${filedOf(kept) || 'a blame'}, filed for ${red(kept)}, to take back if that run passes when rerun, until ${utcMinute(blameUntil(kept))} UTC`
  return null
}

export function rememberBlame(blamed, hunt, now) {
  if (!hunt?.endedAt || hunt.retracted?.done || !filedOf(hunt)) return null
  const fresh = (blamed ?? []).filter((b) => !b.retracted?.done && now < blameUntil(b) && String(b.run) !== String(hunt.run))
  const { probe: _probe, ...record } = hunt
  return [...fresh, record].slice(-BLAMED_KEPT)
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

const failingStep = (repo, job) => fromJobLog(repo, job, failingStepText)

export async function readFetchFailure(repo, job) {
  if (isFetchStep(job.steps?.find((s) => s.conclusion === 'failure')?.name)) job.log = await fromJobLog(repo, job, failureText)
}

const infraText = (names, step, cause) => `${step ? `step "${step}" in ` : ''}${names.length ? names.join(', ') : 'the run'}: ${CAUSE_TEXT[cause] ?? cause}`

export function sortCommits(all, known) {
  const isRevert = (c) => known.some((k) => k.pr && prOfSubject(c.subject) === k.pr)
  const isKnown = (c) => known.some((k) => k.sha === c.sha)
  const listed = all.map((c, pos) => ({ ...c, pos }))
  return { all: listed, commits: listed.filter((c) => !isRevert(c) && !isKnown(c)) }
}

export function carried(all, known, pos) {
  return known
    .map((k) => ({ k, at: all.findIndex((c) => c.sha === k.sha), revertAt: k.pr ? all.findIndex((c) => prOfSubject(c.subject) === k.pr) : -1 }))
    .filter(({ at, revertAt }) => at >= 0 && at < pos && (revertAt < 0 || revertAt > pos))
    .map(({ k }) => k.sha)
}

export async function guardTick({ q, update, now = clock(), renew, act, retract, dir = QUEUE.conflicts.checkout, failingLine, probeCommit = commitWithout }) {
  if (!QUEUE.guard) return { did: 'off' }
  const g = q.guard ?? {}
  if (g.nextAt && Date.parse(g.nextAt) > now) return { did: 'wait' }
  const repo = config.repository
  const { defaultBranch } = await readRepo(repo)
  const runs = await workflowRuns(repo, WORKFLOW, { event: 'push', branch: defaultBranch })
  const { green, red, unfinished } = mainVerdict(runs)
  await noteFlakes({ repo, runs, g, update })
  const passed = retract ? [g.hunt, ...(g.blamed ?? [])].map((h) => ({ h, run: passedAfterBlame({ hunt: h, runs, now }) })).find((x) => x.run) : null
  if (passed) {
    try {
      if (!(await retract(passed.h, passed.run))) return { did: 'yielded' }
    } catch (e) {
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
  const pending = runs.length > 0 && runs[0].status !== 'completed'
  const pendingShas = runs.filter((r) => r.status !== 'completed').map((r) => r.headSha).filter(Boolean).slice(0, 10)
  const save = (patch) =>
    update((fresh) => {
      const guard = fresh.guard ?? {}
      const blamed = 'hunt' in patch && guard.hunt && String(patch.hunt?.run) !== String(guard.hunt.run) ? rememberBlame(guard.blamed, guard.hunt, now) : null
      fresh.guard = { ...guard, pending, pendingShas, unfinished, ...patch, ...(blamed ? { blamed } : {}), nextAt: new Date(now + GUARD_MS).toISOString() }
    })
  const hunt = g.hunt ?? null
  const hunted = g.hunted ?? []
  const known = g.known ?? []
  const ctx = { save, now, renew, act, repo, dir, defaultBranch, probeCommit, known, hunted }

  if (!red) {
    if (hunt?.probe?.branch && !hunt.endedAt) await deleteBranch(repo, hunt.probe.branch).catch(() => {})
    save({ green: green ?? g.green ?? null, hunt: null })
    return { did: 'green', green }
  }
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
  let listed = null
  const rerun = g.reruns?.[red.id] ?? (g.rerun?.run === red.id ? g.rerun : null)
  const flakes = jobs.kind === 'test' && !rerun ? earlierFlakes({ reruns: g.reruns, runs, line }) : []
  const repeats = flakes.length >= FLAKE_REPEATS - 1 ? { times: flakes.length + 1, window: FLAKE_WINDOW } : null
  if (repeats) {
    base.repeats = repeats
    await update((fresh) => {
      for (const id of flakes) if (fresh.guard?.reruns?.[id]) fresh.guard.reruns[id].counted = true
    })
  }
  const greenSha = repeats ? cleanGreen({ runs, reruns: g.reruns }) : lastGreen
  const unconfirmed = jobs.kind === 'test' && !repeats && (!rerun || (red.attempt ?? 1) <= rerun.attempt)
  if (jobs.kind === 'infrastructure' || unconfirmed) {
    const what = infraText(jobs.names, jobs.step, jobs.cause)
    const failure = jobs.kind === 'test' ? 'a test failure' : 'an infrastructure failure'
    if (!rerun) {
      if (renew && !renew()) return { did: 'yielded' }
      save({ reruns: boundedReruns(g.reruns, red.id, { attempt: red.attempt ?? 1, at: base.at, what, shutdown: jobs.shutdown === true, jobs: jobs.names, ...(jobs.kind === 'test' ? { test: true, sha: red.headSha, url: base.url, line } : {}) }) })
      try {
        await rerunRun(repo, red.id, { failedOnly: true })
      } catch (e) {
        if (!(e instanceof GitHubError) || FATAL.has(e.kind)) throw e
        return stop(`it is ${failure} (${what}), and GitHub refused to rerun the job: ${e.message} Nothing was reverted.`)
      }
      return { did: 'rerun', run: red.id }
    }
    if ((red.attempt ?? 1) <= rerun.attempt) {
      if (now - Date.parse(rerun.at) <= RERUN_STUCK_MS) {
        save({})
        return { did: 'waiting', run: red.id }
      }
      return stop(`it is ${failure} (${what}), and the rerun asked for at ${rerun.at.slice(11, 16)} UTC has not started. Nothing was reverted.`)
    }
    const again = jobs.shutdown === true && rerun.shutdown === true && jobs.names.some((name) => (rerun.jobs ?? []).includes(name))
    if (rerun.test)
      return stop(`a test failed (${rerun.jobs.join(', ')}${rerun.line ? `:${rerun.line}` : ''}), and its rerun failed in ${what}, so the failure was neither confirmed nor cleared. Nothing was reverted: rerun the job by hand.`)
    if (again || (jobs.cause !== 'setup' && jobs.cause !== 'runner' && jobs.cause !== 'storage' && !jobs.inSetup)) base.kind = 'test'
    else {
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
  const endCarries = carried(all, known, all.length).length > 0
  const retest = Boolean(repeats) && !endCarries
  const fresh = { ...base, green: greenSha, all, commits, good: -1, bad: endCarries || retest ? null : commits.length - 1, probe: null, ...(retest ? { retest } : {}) }
  if (!commits.length) {
    save({ hunt: { ...fresh, outcome: 'explained', endedAt: new Date(now).toISOString() }, hunted: [...hunted, base.red].slice(-50) })
    return { did: 'explained' }
  }
  const answer = endCarries ? null : await reachOf(await topLevel(dir), red.headSha, jobs.names, commits)
  const able = reachable(commits, answer)
  if (!able.length) {
    base.unreached = { shas: commits.map((c) => c.sha), jobs: jobs.names }
    return stop(
      `no commit since the last green one (${commits.map((c) => short(c.sha)).join(', ')}) changed a file that ${QUEUE.guard.reachScript} counts for ${jobs.names.join(', ')}, so none is blamed and nothing was reverted. It failed again when rerun: look at the failing test, the runner, or a file the script should count for ${jobs.names.length === 1 ? 'this job' : 'these jobs'}.`,
    )
  }
  if (commits.length === 1 && !endCarries && !retest) return finish({ hunt: fresh, culprit: commits[0], how: 'the only commit since the last green one', ...ctx })
  const confirm = commits.length > 1 && able.length === 1 ? { index: commits.indexOf(able[0]), how: `the only commit since the last green one whose files reach ${jobs.names.join(', ')}` } : null
  return await stepHunt({ hunt: { ...fresh, confirm }, ...ctx })
}

async function finish({ hunt, culprit, how, save, now, act, known, hunted }) {
  const record = await act({ red: hunt, culprit, how })
  if (!record) return { did: 'yielded' }
  save({
    hunt: { ...hunt, probe: null, culprit: { sha: culprit.sha, subject: culprit.subject, how }, ...record, endedAt: new Date(now).toISOString() },
    hunted: [...hunted, hunt.red].slice(-50),
    known: [...known, { sha: culprit.sha, subject: culprit.subject, pr: record.revert?.pr ?? null }].slice(-50),
  })
  return { did: 'culprit', culprit: culprit.sha, how }
}

async function stepHunt(ctx) {
  const { hunt, save, now, renew, act, repo, dir, defaultBranch, probeCommit, known, hunted } = ctx
  const ended = (record) => save({ hunt: { ...hunt, probe: null, ...record, endedAt: new Date(now).toISOString() }, hunted: [...hunted, hunt.red].slice(-50) })
  const step = nextStep(hunt)
  if (step.refuted) return await stepHunt({ ...ctx, hunt: { ...hunt, confirm: null, refuted: hunt.confirm.how } })
  if (step.culprit) return finish({ ...ctx, culprit: step.culprit, how: step.how })
  const probe = hunt.probe
  if (!probe || probe.sha !== step.probe.sha || probe.again) {
    if (renew && !renew()) return { did: 'yielded' }
    const branch = probeBranch(step.probe.sha)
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
      }
    }
    await dispatchOn(repo, [WORKFLOW], branch, head, CI.fullTier ? { tier: 'full' } : undefined)
    const same = probe?.sha === step.probe.sha
    const tries = same ? (probe.tries ?? 1) + (probe.stray ? 0 : 1) : 1
    const strays = same ? (probe.strays ?? 0) + (probe.stray ? 1 : 0) : 0
    save({ hunt: { ...hunt, probe: { sha: step.probe.sha, head, without, index: step.index, end: step.end === true, branch, at: new Date(now).toISOString(), tries, strays } } })
    return { did: 'probing', sha: step.probe.sha }
  }
  const runs = (await workflowRuns(repo, WORKFLOW, { branch: probe.branch, event: 'workflow_dispatch' })).filter((r) => r.headSha === (probe.head ?? probe.sha))
  const run = runs.find((r) => !r.createdAt || Date.parse(r.createdAt) >= Date.parse(probe.at) - 60_000)
  const onOldCommit = !run && (probe.strays ?? 0) < 1 ? await strayRuns(repo, [WORKFLOW], probe.branch, probe.head ?? probe.sha, probe.at) : []
  if (onOldCommit.length) {
    await cancelStray(repo, onOldCommit)
    save({ hunt: { ...hunt, probe: { ...probe, again: true, stray: true } } })
    return { did: 'retry', sha: probe.sha }
  }
  if (!run || run.status !== 'completed') {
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
  if (probe.rerun && (run.attempt ?? 1) <= probe.rerun.attempt) {
    if (now - Date.parse(probe.rerun.at) > RERUN_STUCK_MS) return await unjudged(`the full tier's run on ${short(probe.sha)} (a bisect step) failed in ${probe.rerun.what}, and the rerun asked for at ${probe.rerun.at.slice(11, 16)} UTC has not started. No commit is blamed.`)
    save({ hunt })
    return { did: 'waiting', sha: probe.sha }
  }
  if (!['success', 'cancelled', 'skipped'].includes(run.conclusion)) {
    const why = await diagnose(repo, run)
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
    if ((probe.tries ?? 1) < 2) {
      save({ hunt: { ...hunt, probe: { ...probe, again: true } } })
      return { did: 'retry', sha: probe.sha }
    }
    const record = await act({ red: hunt, culprit: null, why: `the full tier's run on ${short(probe.sha)} (a bisect step) was cancelled twice.` })
    if (!record) return { did: 'yielded' }
    ended(record)
    return { did: 'unknown' }
  }
  if (probe.end && hunt.retest && run.conclusion === 'success') {
    const record = await act({ red: hunt, culprit: null, why: `the failure came ${hunt.repeats.times} times in main's last ${hunt.repeats.window} runs, but the full tier passed when run again on the red commit ${short(probe.sha)} itself, so it is intermittent. No commit is blamed, and nothing was reverted.` })
    if (!record) return { did: 'yielded' }
    ended(record)
    return { did: 'unknown' }
  }
  if (probe.end && run.conclusion === 'success') {
    save({ hunt: { ...hunt, probe: null, outcome: 'explained', endedAt: new Date(now).toISOString() }, hunted: [...hunted, hunt.red].slice(-50) })
    return { did: 'explained' }
  }
  const next = run.conclusion === 'success' ? { ...hunt, good: probe.index, probe: null } : { ...hunt, bad: probe.index, probe: null }
  return await stepHunt({ ...ctx, hunt: next })
}
