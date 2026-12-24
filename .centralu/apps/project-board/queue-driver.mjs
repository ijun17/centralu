import { readFileSync, unlinkSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { advanceClock, now as clock, systemNow } from './clock.mjs'
import { canMerge, endedUnpassed, evaluateChecks, firstFailure, squashMessage, workflowCheckNames } from './ci.mjs'
import { CI, config, QUEUE } from './config.mjs'
import {
  closePr,
  containsCommit,
  deleteBranch,
  FATAL,
  GitHubError,
  countsTowardLimit,
  isOutage,
  markDraft,
  markReady,
  mergePr,
  openPrsOnBase,
  prsWithHead,
  QUEUE_PR_FIELDS,
  readChecks,
  readJobLog,
  readPr,
  readRepo,
  readRequired,
  readWorkflowChecks,
  rerunRun,
  runJobs,
  runJobSteps,
  jobNotes,
  setPrBase,
  workflowRuns,
} from './github.mjs'
import {
  ACTIVE,
  attentionText,
  authorRoute,
  cannotMergeBase,
  decideBefore,
  decideBehind,
  decideCi,
  dueItem,
  emptyQueue,
  ERROR_LIMIT,
  OUTAGE_LIMIT,
  errorReason,
  handoffReason,
  holdsApp,
  itemKey,
  lowerFailureCounts,
  normalize,
  noticeKey,
  onlySupersededFailures,
  POLL_MS,
  pushEvent,
  rerunRefused,
  prePrMissing,
  resetFor,
} from './queue.mjs'
import { readPrePr } from './pre-pr.mjs'
import { GitError, isNetworkFailure } from './git.mjs'
import { noteReadied, openedBy, readOpened } from './opened.mjs'
import { mergeMain, statLine } from './queue-conflict.mjs'
import { judgeHead, labelReason } from './queue-integrate.mjs'
import { classifyRun } from './run-failure.mjs'
import { rebaseStack, StackRefusal } from './stack.mjs'
import { activeBatch } from './batch.mjs'
import { dispatchOn } from './dispatch.mjs'
import { readBack } from './read-back.mjs'
import { batchTick, batchWork, formDue } from './queue-batch.mjs'
import { alive, listSome, plural, sameRepo, short, span, writeJsonAtomic } from './util.mjs'
import { followed, GUARD_MS, guardTick, readFetchFailure } from './main-guard.mjs'
import { actOnRed, retractRed } from './main-revert.mjs'
import { ciSeen, watchStalls } from './stall.mjs'

const QUEUE_FILE = 'merge-queue.json'
const LEASE_FILE = 'merge-queue.lease.json'
export const LEASE_MS = 3 * 60_000
const PAUSE_MIN_MS = 60_000
const PAUSE_MAX_MS = 15 * 60_000
const PERMISSIONS_MS = 10 * 60_000
const BACKOFF_MAX_MS = 5 * 60_000

const pollOverride = Number(process.env.PROJECT_BOARD_QUEUE_POLL_MS) || 0
export const pollMs = (kind) => pollOverride || POLL_MS[kind]
export const TICK_MS = Number(process.env.PROJECT_BOARD_QUEUE_TICK_MS) || 5_000
export const STEP_ON_READ = process.env.PROJECT_BOARD_QUEUE_STEP === 'read'
const STEP_MS = Number(process.env.PROJECT_BOARD_QUEUE_STEP_MS) || 100
export const queueRef = (repo, n) => (sameRepo(repo, config.repository) ? `#${n}` : `${repo}#${n}`)

export function readQueue(dir) {
  let text
  try {
    text = readFileSync(join(dir, QUEUE_FILE), 'utf8')
  } catch (e) {
    if (e.code === 'ENOENT') return emptyQueue()
    throw e
  }
  try {
    return normalize(JSON.parse(text))
  } catch (e) {
    throw new GitHubError('internal', `The merge queue file ${join(dir, QUEUE_FILE)} is not valid JSON (${e.message}); fix or remove it.`)
  }
}

export function updateQueue(dir, fn) {
  mkdirSync(dir, { recursive: true })
  const q = readQueue(dir)
  const out = fn(q)
  writeJsonAtomic(join(dir, QUEUE_FILE), q, 2)
  return out
}

const DRIVER_FILE = 'queue-driver.json'
export const GUARD_LANDED_MS = Number(process.env.PROJECT_BOARD_QUEUE_GUARD_LANDED_MS) || 3 * 3600_000

export function driverRole(dir) {
  try {
    const v = JSON.parse(readFileSync(join(dir, DRIVER_FILE), 'utf8'))
    return typeof v?.drive === 'boolean' ? v.drive : null
  } catch {
    return null
  }
}

export function guardDrives(q, now, role = null) {
  if (role === false) return { drives: false, why: `${DRIVER_FILE} says this instance does not drive` }
  if (role === true) return { drives: true, why: `${DRIVER_FILE} says this instance drives` }
  const attentive = (i) => i.state === 'attention' && now - Date.parse(i.attentionAt ?? i.queuedAt ?? i.updatedAt) < GUARD_LANDED_MS
  if (q.items.some((i) => i.state === 'waiting' || i.state === 'ci' || attentive(i)) || activeBatch(q)) return { drives: true, why: 'it holds queued work' }
  const g = q.guard ?? {}
  const following = followed(g, now)
  if (following) return { drives: true, why: following }
  if (Object.values(g.reruns ?? {}).some((r) => now - Date.parse(r.at) < GUARD_LANDED_MS)) return { drives: true, why: 'it asked for a rerun lately' }
  const landed = q.items.filter((i) => i.state === 'merged' && Number.isFinite(Date.parse(i.updatedAt)))
  const last = landed.length ? Math.max(...landed.map((i) => Date.parse(i.updatedAt))) : -Infinity
  if (now - last < GUARD_LANDED_MS) return { drives: true, why: 'it landed something lately' }
  const waits = landed.some((i) => now - Date.parse(i.updatedAt) < GUARD_PENDING_MS && i.commit && (g.pendingShas ?? []).includes(i.commit))
  if (g.pending && waits) return { drives: true, why: "main's full run for what it landed is still going" }
  return { drives: false, why: 'it holds no queued work and landed nothing lately' }
}

export const GUARD_PENDING_MS = Number(process.env.PROJECT_BOARD_QUEUE_GUARD_PENDING_MS) || 24 * 3600_000

const GUARD_LIMIT = `An instance guards main only for queued work, a hunt, a rerun it asked for or a landing in the last 3 hours (or while main's full run for a landing is going, up to a day); two instances that both landed lately both guard. ${DRIVER_FILE} in the app's data folder sets it by hand: {"drive": true} always guards (also for a merge made by hand), {"drive": false} never.`

export function guardStatus(dir, now = clock()) {
  if (!QUEUE.guard) return null
  const role = driverRole(dir)
  const { drives, why } = guardDrives(readQueue(dir), now, role)
  return { state: drives ? 'driving' : 'passive', why, role, text: `Main guard: ${drives ? 'driving' : 'passive'} (${why}). ${GUARD_LIMIT}` }
}

export const WORKING = new Set(['waiting', 'ci'])
export function queueBusy(q, now = clock()) {
  const active = q.items.filter((i) => WORKING.has(i.state) || holdsApp(i, now)).length
  if (active) return `merge queue, ${plural(active, 'item')}`
  if (activeBatch(q)) return 'merge queue, a batch finishing'
  if (q.guard?.passive) return null
  if (q.guard?.hunt && !q.guard.hunt.outcome) return 'main guard, finding what broke main'
  return q.guard?.pending ? "main guard, waiting for main's full run" : null
}

export async function runGuard(dir, { holder, now = clock(), ref = queueRef, act = actOnRed, retract = retractRed } = {}) {
  if (!QUEUE.guard) return { did: 'off' }
  const q = readQueue(dir)
  const role = driverRole(dir)
  if (role !== true && !q.items.some((i) => i.state === 'merged') && !q.guard) return { did: 'off' }
  if (q.guard?.nextAt && Date.parse(q.guard.nextAt) > now) return { did: 'wait' }
  const { drives, why } = guardDrives(q, now, role)
  if (!drives) {
    if (q.guard?.passive?.why !== why) updateQueue(dir, (fq) => (fq.guard = { ...(fq.guard ?? {}), pending: false, unfinished: 0, passive: { at: new Date(now).toISOString(), why } }))
    return { did: 'passive', why }
  }
  if (q.guard?.passive) updateQueue(dir, (fq) => void delete fq.guard?.passive)
  if (!takeLease(dir, holder, systemNow())) return { did: 'busy' }
  try {
    return await guardTick({
      q,
      now,
      update: (fn) => updateQueue(dir, fn),
      renew: () => takeLease(dir, holder, systemNow()),
      act: (found) => act(QUEUE.conflicts.checkout, found, { now, ref, update: (fn) => updateQueue(dir, fn), renew: () => takeLease(dir, holder, systemNow()) }),
      retract: (hunt, run) => retract(hunt, run, { now, ref, update: (fn) => updateQueue(dir, fn), renew: () => takeLease(dir, holder, systemNow()) }),
      failingLine,
    })
  } finally {
    const after = readQueue(dir)
    if (!after.items.some((i) => ACTIVE.has(i.state)) && !activeBatch(after)) releaseLease(dir, holder)
  }
}

export function readLease(dir) {
  try {
    return JSON.parse(readFileSync(join(dir, LEASE_FILE), 'utf8'))
  } catch {
    return null
  }
}

export function takeLease(dir, holder, now = systemNow()) {
  const cur = readLease(dir)
  if (cur && cur.holder !== holder && Date.parse(cur.until) > now && alive(cur.pid, true)) return false
  mkdirSync(dir, { recursive: true })
  writeJsonAtomic(join(dir, LEASE_FILE), { holder, pid: process.pid, until: new Date(now + LEASE_MS).toISOString() }, 2)
  return readLease(dir)?.holder === holder
}

export function releaseLease(dir, holder) {
  if (readLease(dir)?.holder !== holder) return
  try {
    unlinkSync(join(dir, LEASE_FILE))
  } catch {}
}

const permissionsSeen = new Map()
export async function permissionsOf(repo, now) {
  const hit = permissionsSeen.get(repo)
  if (hit && now - hit.at < PERMISSIONS_MS) return hit
  const r = await readRepo(repo)
  const v = { at: now, permissions: r.permissions, defaultBranch: r.defaultBranch }
  permissionsSeen.set(repo, v)
  return v
}

export function latestRuns(runs, pr) {
  const by = new Map()
  const rank = (r) => [r.event === 'pull_request' && r.head_branch === pr.headRefName ? 1 : 0, String(r.created_at ?? ''), r.run_attempt ?? 1]
  const better = (a, b) => {
    const [x, y] = [rank(a), rank(b)]
    return x[0] !== y[0] ? x[0] > y[0] : x[1] !== y[1] ? x[1] > y[1] : x[2] > y[2]
  }
  for (const r of runs ?? []) {
    const key = r.workflow_id ?? r.path ?? r.name ?? 'ci'
    const cur = by.get(key)
    if (!cur || better(r, cur)) by.set(key, r)
  }
  return [...by.values()].map((r) => ({ id: r.id, attempt: r.run_attempt ?? 1, status: r.status, conclusion: r.conclusion ?? null, event: r.event ?? null, suite: r.check_suite_id ?? null, url: r.html_url ?? null, createdAt: r.created_at ?? null }))
}

const OK_RUN = new Set(['success', 'neutral', 'skipped'])

export async function runFailures(repo, runs, known = {}) {
  const out = {}
  if (!runs.length || runs.some((r) => r.status !== 'completed')) return out
  for (const run of runs.filter((r) => !OK_RUN.has(r.conclusion))) {
    const had = known?.[run.id]
    if (had && (had.attempt ?? 1) === (run.attempt ?? 1)) {
      out[run.id] = had
      continue
    }
    const jobs = await runJobSteps(repo, run.id)
    for (const j of jobs.filter((x) => x.conclusion && !OK_RUN.has(x.conclusion) && x.id != null)) {
      j.notes = await jobNotes(repo, j.id)
      await readFetchFailure(repo, j)
    }
    out[run.id] = classifyRun(run, jobs, { flaky: QUEUE.flakyJobs })
  }
  return out
}

export async function failingLine(repo, job) {
  if (!job?.id) return ''
  try {
    const f = firstFailure(await readJobLog(repo, job.id))
    const line = f.line ?? f.error
    return line ? ` First failure: ${line.length > 200 ? `${line.slice(0, 199)}…` : line}` : ''
  } catch (e) {
    if (e instanceof GitHubError && FATAL.has(e.kind)) throw e
    return ''
  }
}

export function batchable(pr) {
  return !pr.isCrossRepository
}

export async function land(item, pr, ref, renew, defaultBranch, { provedAt = null, lastLook = null, beforeMerge = null } = {}) {
  const repo = item.repo
  const n = ref(repo, item.pr)
  if (item.auto) {
    const labelled = labelReason(n, pr.labels)
    if (labelled) return { state: 'attention', reason: labelled }
    const t = await judgeHead({ dir: QUEUE.conflicts.checkout, repo, n, pr, defaultBranch })
    if (t.tier !== 'auto') return { state: 'attention', reason: t.reason, tierAt: t }
  }
  for (const l of item.lowers ?? []) {
    const lp = await readPr(repo, l)
    if (lp.state !== 'OPEN') continue
    if (!(await containsCommit(repo, lp.headRefOid, pr.headRefOid)))
      return {
        state: 'attention',
        reason: {
          kind: 'stack',
          text: `${n} does not contain the head ${short(lp.headRefOid)} of ${ref(repo, l)}, which would be closed as landed. Restack ${n} onto it and push, or queue ${n} again without ${ref(repo, l)}.`,
        },
      }
    const own = latestRuns((await readWorkflowChecks(repo, lp.headRefOid, { workflows: CI.workflows })).runs, lp)
    const red = own.find((r) => lowerFailureCounts(r, provedAt))
    if (red)
      return {
        state: 'attention',
        reason: {
          kind: 'lower-failed',
          text: `${ref(repo, l)}, under ${n}, has a CI run ${red.id} on its head ${short(lp.headRefOid)} that failed after the run that proved ${n}${provedAt ? ` (started ${provedAt.slice(0, 16).replace('T', ' ')} UTC)` : ''}: a failure the top's run may have missed (a flaky or runner-dependent test). Fix ${ref(repo, l)} (or rerun it if it was a flake) and restack ${n}, or queue ${n} again without it.`,
        },
      }
  }
  const stop = await lastLook?.()
  if (stop) return stop
  if (!renew()) return { yielded: true }
  await beforeMerge?.()
  const msg = squashMessage({ number: pr.number, title: pr.title, description: pr.body })
  const record = item.auto && pr.isDraft
  const redraft = () => (record ? markDraft(repo, pr.number).catch((e) => console.error(`[project-board] merge queue: ${n} could not be turned back into a draft: ${e?.message ?? e}`)) : null)
  if (!record) return squash(item, pr, n, msg, defaultBranch)
  let out
  try {
    await markReady(repo, pr.number)
    out = await squash(item, pr, n, msg, defaultBranch)
  } catch (e) {
    await redraft()
    throw e
  }
  if (out.state !== 'merged') {
    await redraft()
    if (out.reason?.kind === 'not-merged')
      out.reason = { kind: 'not-merged', text: `gh pr merge answered for ${n} at ${short(pr.headRefOid)}, but GitHub does not show it merged (a merge queue or auto-merge on GitHub may hold it). Handed over with integrate, it was turned back into a draft, which also stops what GitHub held: integrate it again once that is sorted out.` }
  }
  return out
}

async function squash(item, pr, n, msg, defaultBranch) {
  const repo = item.repo
  const why = await mergePr(repo, pr.number, pr.headRefOid, msg.subject, msg.body)
  const merged = await readBack(() => readPr(repo, pr.number))
  if (!merged) throw new GitHubError('github', `gh pr merge ${why ? `failed for ${n} (${why})` : `answered for ${n}`} and GitHub could not be asked afterwards whether it merged`)
  if (why && !(merged?.state === 'MERGED' && merged.headRefOid === pr.headRefOid)) return { state: 'attention', reason: { kind: 'refused', text: `GitHub refused to merge ${n} at ${short(pr.headRefOid)}: ${why}. Look at the PR; the queue tries again on a new head.` } }
  if (merged?.state !== 'MERGED')
    return {
      state: 'attention',
      reason: {
        kind: 'not-merged',
        text: `gh pr merge answered for ${n} at ${short(pr.headRefOid)}, but GitHub does not show it merged (a merge queue or auto-merge on GitHub may hold it). The queue does not ask again on this head, and lands the stack once GitHub shows it merged.`,
      },
    }
  return { state: 'merged', merged, subject: msg.subject, landed: merged.baseRefName === defaultBranch }
}

const boardMoves = { landed: async () => null, closed: async () => null }
export const onBoardMoves = (moves) => Object.assign(boardMoves, moves)

export async function afterMerge(item, pr, ref, subject, { landed, defaultBranch }) {
  const repo = item.repo
  const n = ref(repo, item.pr)
  const commit = pr.mergeCommit?.oid ?? null
  const title = item.title ? ` (${item.title})` : ''
  if (!landed) {
    const open = (item.lowers ?? []).map((l) => ref(repo, l))
    const back = await boardMoves.closed(item.statusBefore)
    return `Merge queue: ${n}${title} was merged into ${pr.baseRefName}, not ${defaultBranch}, so the stack has not landed: the queue ${open.length ? `left ${open.join(', ')} open and ` : ''}deleted no branch. It is off the queue.${back ? ` ${back}` : ''}`
  }
  const notes = []
  const stack = new Set([item.pr, ...(item.lowers ?? [])])
  const gone = (e) => !e || /Reference does not exist|HTTP 422|Not Found/i.test(e)
  const dropBranch = async (p) => {
    if (p.isCrossRepository) return notes.push(`kept ${p.headRefName} (a fork's)`)
    const on = (await openPrsOnBase(repo, p.headRefName)).filter((k) => !stack.has(k))
    if (on.length) return notes.push(`kept ${p.headRefName}: ${on.map((k) => ref(repo, k)).join(', ')} ${on.length === 1 ? 'is' : 'are'} based on it`)
    const e = await deleteBranch(repo, p.headRefName)
    if (!gone(e)) notes.push(`could not delete ${p.headRefName}: ${e}`)
  }
  if (item.deleteBranch !== false) await dropBranch(pr)
  const closed = []
  const lowers = []
  for (const l of item.lowers ?? []) {
    const lp = await readPr(repo, l)
    if (lp.state !== 'OPEN') continue
    if (!(await containsCommit(repo, lp.headRefOid, pr.headRefOid))) {
      notes.push(`left ${ref(repo, l)} open: ${n} does not contain its head ${short(lp.headRefOid)}`)
      continue
    }
    let e = await closePr(repo, l, `Landed in #${pr.number}, which merged this stack as one commit.`)
    if (e && (await readBack(() => readPr(repo, l)))?.state === 'CLOSED') e = null
    if (e) notes.push(`could not close ${ref(repo, l)}: ${e}`)
    else (closed.push(ref(repo, l)), lowers.push(lp))
  }
  if (item.deleteBranch !== false) for (const lp of lowers) await dropBranch(lp)
  const done = await boardMoves.landed(pr.body, repo)
  if (done) notes.push(done.replace(/\.$/, ''))
  const how = subject ? ` as ${short(commit)}, "${subject}"` : ` as ${short(commit)} (merged before this poll, by the queue or by hand)`
  return `Merge queue: merged ${n}${title}${how}.${closed.length ? ` Closed ${closed.join(', ')} as landed in it.` : ''}${notes.length ? ` Note: ${notes.join('; ')}.` : ''}`
}

const conflictEvent = (text, data) => ({ kind: 'conflict', text, data })

async function onConflict(item, pr, { now, ref, renew, defaultBranch, landed = [], opened = null }) {
  const n = ref(item.repo, item.pr)
  const head = pr.headRefOid
  const at = new Date(now).toISOString()
  const done = item.conflict?.head === head ? item.conflict : null
  if (done?.outcome === 'pushed' || done?.outcome === 'superseded') return { decision: { state: 'waiting' }, events: [] }
  if (done?.outcome === 'handoff' && done.reason) return { decision: { state: 'attention', reason: done.reason }, events: [] }
  const since = item.conflict?.at ?? at
  const hand = (why, files, steps = [], instruction = null) => {
    const where = item.author || opened?.notice ? authorRoute(item, opened) : { route: 'relay', to: null }
    const d = handoffReason({ item, pr, files, why, ref, instruction, route: where.route })
    const to = d.reason.relay.to
    return {
      decision: d,
      patch: { conflict: { head, at: since, outcome: 'handoff', files, reason: d.reason } },
      events: [
        ...steps,
        ...(where.route === 'direct'
          ? [{ kind: 'handoff', notify: true, to: where.to, text: `Merge queue: ${n}${item.title ? ` (${item.title})` : ''} is your pull request and it conflicts with ${pr.baseRefName}: ${d.reason.relay.text}` }]
          : []),
        conflictEvent(`${n}: conflict handed to ${where.route === 'direct' ? 'the session that opened it, which the queue told itself' : where.route === 'self' ? 'the session that queued it, its author' : to ? `its author session ${to}` : 'a session on its branch (no author session recorded)'}${files.length ? `; conflicted files: ${listSome(files, 8)}` : ''}.`, {
          step: 'handoff',
          ms: clock() - now,
          files,
          by: 'session',
          relay: d.reason.relay,
        }),
      ],
    }
  }
  const not = cannotMergeBase(pr, defaultBranch)
  if (not && !pr.isCrossRepository && pr.baseRefName !== defaultBranch && QUEUE.conflicts?.checkout) {
    const keep = setInterval(() => renew(), Math.max(1_000, LEASE_MS / 6))
    keep.unref?.()
    const began = clock()
    let restacked
    try {
      restacked = await rebaseStack({ repo: item.repo, pr: item.pr, dir: QUEUE.conflicts.checkout, push: true }, { readPr, prsWithHead, setPrBase, openPrsOnBase }, (k) => ref(item.repo, k))
    } catch (e) {
      if (isNetworkFailure(e)) throw new GitHubError('network', `git could not reach the remote while restacking ${n}: ${e.message} The queue tries again when the network is back.`)
      if (!(e instanceof StackRefusal) && !(e instanceof GitError)) throw e
      return hand(`${not} Restacking it was tried and refused: ${e.message}`, [])
    } finally {
      clearInterval(keep)
    }
    if (restacked.pushed && !restacked.partial) {
      const ms = clock() - began
      return {
        decision: { state: 'waiting' },
        patch: { conflict: { head, at: since, outcome: 'pushed', sha: restacked.rebased, files: [] } },
        events: [conflictEvent(`${n}: restacked onto the merge commit of the pull request under it, as rebase_stack would, in ${span(ms)}: ${restacked.summary} CI runs on the new head before it lands.`, { step: 'restack', ms, sha: restacked.rebased, by: 'queue', lease: true })],
      }
    }
    if (!restacked.partial) return { decision: { state: 'waiting' }, events: [conflictEvent(`${n}: ${restacked.summary}`, { step: 'restack', ms: clock() - began, by: 'queue' })] }
    return hand(`${not} Restacking it pushed the branch but could not move its base: ${restacked.summary}`, [])
  }
  if (not) return hand(not, [])
  const keep = setInterval(() => renew(), Math.max(1_000, LEASE_MS / 6))
  keep.unref?.()
  let r
  try {
    r = await mergeMain({ repo: item.repo, pr, defaultBranch, dir: QUEUE.conflicts.checkout, conflicts: QUEUE.conflicts, renew, landed })
  } finally {
    clearInterval(keep)
  }
  if (r.outcome === 'yielded') return { yielded: true }
  if (r.outcome === 'moved') return { decision: { state: 'waiting' }, events: [] }
  const steps = r.steps.map((st) =>
    st.step === 'merge'
      ? conflictEvent(`${n}: merged ${defaultBranch} into ${pr.headRefName} in a temporary worktree in ${span(st.ms)}; ${st.files.length ? `conflicts in ${listSome(st.files, 8)}` : 'no conflicts'}.`, { step: 'merge', ms: st.ms, files: st.files })
      : st.step === 'regenerate'
        ? conflictEvent(
            `${n}: regenerated ${listSome(st.files, 8)}${st.also ? ` (and ${listSome(st.also, 8)}, which did not conflict)` : ''} with ${st.commands.join(', ')} in ${span(st.ms)}${st.modules === 'linked' ? " (node_modules linked from the queue's checkout, its lockfile being main's: no install)" : ''}; against ${defaultBranch}: ${st.stat.length ? st.stat.map(statLine).join(', ') : 'no change'}.`,
            { step: 'regenerate', ms: st.ms, files: st.files, ...(st.also ? { also: st.also } : {}), commands: st.commands, stat: st.stat, modules: st.modules },
          )
        : st.step === 'rebase'
          ? conflictEvent(
              `${n}: ${pr.headRefName} still carried the original commits of #${st.dropped}, which the queue landed as a squash; rebased it onto ${defaultBranch} without them in ${span(st.ms)}${st.files.length ? `, which conflicts in ${listSome(st.files, 8)}` : ''}.`,
              { step: 'rebase', ms: st.ms, files: st.files, dropped: st.dropped },
            )
        : st.step === 'superseded'
          ? conflictEvent(`${n}: ${pr.headRefName} moved to ${short(st.tip)} while the queue merged ${defaultBranch} in (its author pushed first), so git refused the queue's ${short(st.sha)}; the queue takes the new head.`, {
              step: 'superseded',
              ms: st.ms,
              sha: st.sha,
              tip: st.tip,
            })
          : conflictEvent(`${n}: pushed ${short(st.sha)} to ${pr.headRefName}${st.lease ? ' with a lease on the head it read (--force-with-lease)' : ''} in ${span(st.ms)}; CI runs on the new head before it lands.`, { step: 'push', ms: st.ms, sha: st.sha, by: 'queue', ...(st.lease ? { lease: true } : {}) }),
  )
  if (r.outcome === 'pushed') return { decision: { state: 'waiting' }, patch: { conflict: { head, at: since, outcome: 'pushed', sha: r.sha, files: r.files } }, events: steps }
  if (r.outcome === 'superseded') return { decision: { state: 'waiting' }, patch: { conflict: { head, at: since, outcome: 'superseded', tip: r.tip, files: r.files } }, events: steps }
  return hand(r.why, r.files, steps, r.instruction ?? null)
}

function rememberReadied(dir, item) {
  try {
    noteReadied(dir, item.repo, item.pr)
  } catch (e) {
    console.error('[project-board] merge queue: could not record that', item.repo, item.pr, 'was seen ready:', e?.message ?? e)
  }
}

const ownDraft = (item, opened) => opened?.draft === true && opened.readied !== true && Boolean(opened.notice) && opened.notice === item.notice

async function pollItem(item, { now, ref, renew, save, landed = [], stillIntegrated = () => true, opened = null, readied = () => {} }) {
  const repo = item.repo
  const at = new Date(now).toISOString()
  const { permissions, defaultBranch } = await permissionsOf(repo, now)
  const pr = await readPr(repo, item.pr, QUEUE_PR_FIELDS)
  const accepted = item.prePrHead !== undefined ? item.prePrHead : (item.head ?? pr.headRefOid)
  const base = { title: pr.title, prePrHead: accepted, ...resetFor(item, pr.headRefOid) }
  if (!item.auto && pr.state === 'OPEN' && accepted !== pr.headRefOid && (await readPrePr(repo, pr.headRefOid))) base.prePrHead = pr.headRefOid
  const view = { ...item, ...base }
  const events = []
  if (item.head && item.head !== pr.headRefOid) events.push({ kind: 'head', text: `${ref(repo, item.pr)}: head moved from ${short(item.head)} to ${short(pr.headRefOid)}; starting again on it.` })

  if (item.auto && pr.state === 'OPEN' && !pr.isDraft && stillIntegrated()) {
    if (!renew()) return { yielded: true }
    await markDraft(repo, item.pr)
    Object.assign(pr, { isDraft: true, mergeStateStatus: 'DRAFT' })
    events.push({ kind: 'action', text: `${ref(repo, item.pr)} was ready for review; turned back into a draft: a record handed over with integrate stays one until the queue squashes it, so nothing else (an older board, a merge by hand) can land it unjudged.` })
  }
  if (pr.state === 'OPEN' && !pr.isDraft && opened?.draft === true && opened.readied !== true) readied()
  if (pr.state === 'OPEN' && pr.isDraft && !item.auto && canMerge(permissions) && ownDraft(item, opened) && (await openPrsOnBase(repo, pr.headRefName)).length === 0) {
    if (!renew()) return { yielded: true }
    await markReady(repo, item.pr)
    readied()
    Object.assign(pr, { isDraft: false, mergeStateStatus: 'UNKNOWN' })
    events.push({ kind: 'action', text: `${ref(repo, item.pr)} was opened as a draft by the session queuing it; the queue marked it ready for review, as that session would have.` })
  }
  let d = decideBefore({ item: view, permissions, pr, defaultBranch, ref })
  const askPrePr = () => (!item.auto && base.prePrHead !== pr.headRefOid ? prePrMissing({ n: ref(repo, item.pr), head: pr.headRefOid, accepted, base: pr.baseRefName }) : null)
  const ask = d?.reason?.kind === 'dirty' ? askPrePr() : null
  if (ask) d = ask
  else if (d?.reason?.kind === 'dirty') {
    if (!renew()) return { yielded: true }
    const c = await onConflict(view, pr, { now, ref, renew, defaultBranch, landed, opened })
    if (c.yielded) return { yielded: true }
    d = c.decision
    Object.assign(base, c.patch ?? {})
    if (c.patch?.conflict?.outcome === 'pushed') base.prePrHead = c.patch.conflict.sha
    events.push(...c.events)
  } else if (item.conflict && item.conflict.head !== pr.headRefOid && !d) {
    const by = item.conflict.outcome === 'pushed' && item.conflict.sha === pr.headRefOid ? 'queue' : 'session'
    const ms = now - Date.parse(item.conflict.at)
    events.push(conflictEvent(`${ref(repo, item.pr)}: the conflict found at ${item.conflict.at.slice(11, 16)} UTC is fixed ${by === 'queue' ? 'by the queue' : 'by a push'} after ${span(ms)}; it goes to the front of the queue.`, { step: 'fixed', ms, by }))
    base.conflict = null
    base.front = item.front ?? at
  }
  d ??= askPrePr()
  const labelled = !d && item.auto ? labelReason(ref(repo, item.pr), pr.labels) : null
  if (labelled) d = { state: 'attention', reason: labelled }
  if (!d && item.auto) {
    let t = view.tierAt?.head === pr.headRefOid ? view.tierAt : null
    if (!t) {
      t = await judgeHead({ dir: QUEUE.conflicts.checkout, repo, n: ref(repo, item.pr), pr, defaultBranch })
      base.tierAt = t
    }
    if (t.tier !== 'auto') d = { state: 'attention', reason: t.reason }
  }
  let runs = []
  const canBatch = QUEUE.batch !== null && batchable(pr)
  if (!d) {
    let required = view.required
    if (!required || required.base !== pr.baseRefName || required.head !== pr.headRefOid) {
      const r = await readRequired(repo, pr.baseRefName, CI.workflows, workflowCheckNames, pr.headRefOid)
      required = { base: pr.baseRefName, head: pr.headRefOid, names: r.names, unresolved: r.unresolved }
      base.required = required
    }
    const scoped = await readWorkflowChecks(repo, pr.headRefOid, { workflows: CI.workflows })
    const checks = evaluateChecks({ required: required.names, reported: scoped.reported, alsoReported: required.unresolved.length > 0 })
    runs = latestRuns(scoped.runs, pr)
    const failures = endedUnpassed(checks.verdict) ? await runFailures(repo, runs, view.failures) : {}
    base.failures = failures
    base.ci = { head: pr.headRefOid, verdict: checks.verdict, ...ciSeen(checks, runs), batchable: batchable(pr) }
    let lowerBranches = []
    if (checks.verdict === 'green' && pr.baseRefName !== defaultBranch && item.lowers?.length)
      lowerBranches = (await Promise.all(item.lowers.map((l) => readPr(repo, l).catch(() => null)))).filter(Boolean).map((l) => l.headRefName)
    let supersededOnly = false
    if (checks.verdict === 'green' && pr.mergeStateStatus === 'UNSTABLE') supersededOnly = onlySupersededFailures(await readChecks(repo, pr.headRefOid), scoped.runs)
    d = decideCi({ item: view, pr, checks, runs, failures, defaultBranch, lowerBranches, supersededOnly, now, ref, fullTier: CI.fullTier, canBatch, landTier: CI.landTier })
  }

  let wait = pollMs(d.state === 'attention' ? 'attention' : d.state === 'waiting' ? 'waiting' : 'ci')
  const patch = { ...base, ...(d.patch ?? {}) }
  if (d.event) events.push({ kind: 'action', text: d.event })
  if (d.action?.type === 'rerun') {
    if (!renew()) return { yielded: true }
    save({ ...base, reruns: patch.reruns })
    try {
      await rerunRun(repo, d.action.runId, { failedOnly: d.action.failedOnly })
      wait = pollMs('acted')
    } catch (e) {
      if (!(e instanceof GitHubError) || FATAL.has(e.kind)) throw e
      patch.reruns = { ...patch.reruns, [d.action.kind]: { ...patch.reruns[d.action.kind], error: e.message } }
      d = rerunRefused(ref(repo, item.pr), d.action.runId, e.message)
      wait = pollMs('attention')
    }
  } else if (d.action?.type === 'dispatch-full') {
    if (!renew()) return { yielded: true }
    save({ ...base, fullDispatch: patch.fullDispatch })
    try {
      await dispatchOn(repo, CI.workflows, d.action.branch, item.head)
      wait = pollMs('acted')
    } catch (e) {
      if (!(e instanceof GitHubError) || FATAL.has(e.kind)) throw e
      patch.fullDispatch = { ...patch.fullDispatch, refused: e.message }
      d = { state: 'attention', reason: { kind: 'full-tier', text: `${ref(repo, item.pr)}: its quick tier passed, the queue cannot batch it, and GitHub refused to start the full tier on ${d.action.branch}: ${e.message} Start it by hand (gh workflow run build.yml --ref ${d.action.branch}); the queue lands it once that run is green on a head that contains the newest ${defaultBranch}.` } }
      wait = pollMs('attention')
    }
  } else if (d.action?.type === 'retarget') {
    if (!renew()) return { yielded: true }
    await setPrBase(repo, item.pr, d.action.base)
    wait = pollMs('waiting')
  } else if (d.action?.type === 'merge' && ['refused', 'not-merged'].includes(item.reason?.kind) && item.head === pr.headRefOid) {
    d = { state: 'attention', reason: item.reason }
  } else if (d.action?.type === 'merge') {
    const provedAt = runs.map((r) => r.createdAt).filter(Boolean).sort().at(-1) ?? null
    const lastLook = async () => (!CI.fullTier || (await containsCommit(repo, defaultBranch, pr.headRefOid)) ? null : decideBehind({ item: view, pr, defaultBranch, canBatch, ref }))
    const landed = await land(view, pr, ref, renew, defaultBranch, { provedAt, lastLook })
    if (landed.yielded) return { yielded: true }
    if (landed.tierAt) patch.tierAt = landed.tierAt
    d = landed
  }

  if (d.quick) base.ci.verdict = 'quick'

  if (d.state === 'merged') {
    const merged = d.merged ?? pr
    const text = await afterMerge(view, merged, ref, d.subject, { landed: d.landed, defaultBranch })
    Object.assign(patch, { mergedAt: at, commit: merged.mergeCommit?.oid ?? null })
    events.push({ kind: 'merged', text, notify: true })
  } else if (d.state === 'closed') {
    const back = await boardMoves.closed(item.statusBefore)
    events.push({ kind: 'closed', text: `Merge queue: ${ref(repo, item.pr)}${pr.title ? ` (${pr.title})` : ''} was closed without merging; it is off the queue.${back ? ` ${back}` : ''}`, notify: true })
  }

  patch.errors = 0
  patch.outages = 0
  if (d.state === 'attention') {
    const key = noticeKey(d.reason, pr.headRefOid)
    if (key !== item.noticeKey) {
      const extra = d.reason.kind === 'failed' || d.reason.kind === 'failing' ? await failingLine(repo, d.reason.job) : ''
      const reason = { ...d.reason, text: `${d.reason.text}${extra}` }
      Object.assign(patch, { reason, noticeKey: key, attentionAt: at })
      events.push({ kind: 'attention', text: attentionText({ ...item, title: pr.title }, reason, ref), notify: true, data: reason.relay ? { relay: reason.relay } : null })
    } else patch.reason = item.reason ?? d.reason
  } else Object.assign(patch, { reason: null, noticeKey: null, attentionAt: null })

  return { state: d.state, patch, events, wait }
}

let pressure = { at: -Infinity, result: null }

async function runnerPressure(conf, now) {
  if (now - pressure.at < conf.checkMs) return pressure.result
  let result = null
  try {
    const repo = config.repository
    const lists = []
    for (const wf of conf.workflows) lists.push([wf, await workflowRuns(repo, wf)])
    if (conf.mainRuns && QUEUE.guard) {
      const { defaultBranch } = await readRepo(repo)
      lists.push(["main's full tier", await workflowRuns(repo, 'build.yml', { event: 'push', branch: defaultBranch })])
    }
    const live = new Set()
    let found = null
    for (const [name, runs] of lists) {
      const going = runs.filter((r) => r.status !== 'completed')
      for (const run of going) live.add(`${name} ${run.id}`)
      for (const run of going.slice(0, 3)) {
        if (found) break
        const queued = (await runJobs(repo, run.id)).filter((j) => j.status === 'queued')
        if (queued.length) found = { run: `${name} ${run.id}`, why: `${name} run ${run.id} has ${queued.length} job${queued.length === 1 ? '' : 's'} waiting for a runner` }
      }
    }
    result = { found, live }
  } catch (e) {
    if (!(e instanceof GitHubError)) throw e
  }
  pressure = { at: now, result }
  return result
}

async function holdBatches(dir, now) {
  const conf = QUEUE.runnerHold
  if (!conf || (!conf.workflows.length && !conf.mainRuns)) return false
  const q = readQueue(dir)
  const read = await runnerPressure(conf, now)
  if (!read) {
    if (q.runnerHold) updateQueue(dir, (fresh) => void delete fresh.runnerHold)
    return false
  }
  const { found, live } = read
  const seen = Object.fromEntries(Object.entries(q.runnerHoldSince ?? {}).filter(([run]) => live.has(run)))
  if (found) seen[found.run] ??= new Date(now).toISOString()
  const expired = found ? now - Date.parse(seen[found.run]) > conf.maxMs : false
  updateQueue(dir, (fresh) => {
    if (found) fresh.runnerHold = { since: seen[found.run], run: found.run, why: found.why, ...(expired ? { expired: true } : {}) }
    else delete fresh.runnerHold
    const kept = Object.fromEntries(Object.entries(fresh.runnerHoldSince ?? {}).filter(([run]) => live.has(run)))
    for (const [run, at] of Object.entries(seen)) kept[run] = kept[run] && kept[run] < at ? kept[run] : at
    if (Object.keys(kept).length) fresh.runnerHoldSince = kept
    else delete fresh.runnerHoldSince
  })
  return !!found && !expired
}

export async function tick(dir, { holder, now = clock(), ref = queueRef }) {
  let q = readQueue(dir)
  const active = q.items.filter((i) => ACTIVE.has(i.state))
  if (!active.length && !activeBatch(q)) {
    if (q.runnerHold) updateQueue(dir, (fresh) => void delete fresh.runnerHold)
    releaseLease(dir, holder)
    return { did: 'idle' }
  }
  if (q.pause && Date.parse(q.pause.until) > now) return { did: 'paused', until: q.pause.until }
  if (QUEUE.guard && (q.guard?.unfinished ?? 0) > QUEUE.guard.maxMainRuns) return { did: 'held', unfinished: q.guard.unfinished }
  if (!takeLease(dir, holder, systemNow())) return { did: 'busy', holder: readLease(dir)?.holder ?? null }
  q = readQueue(dir)
  if (watchStalls(q, now, { ref })) {
    updateQueue(dir, (fresh) => watchStalls(fresh, now, { ref, openedOf: (i) => openedBy(readOpened(dir), i.repo, i.pr) }))
    q = readQueue(dir)
  }
  const work = batchWork(q, now)
  const urgent = q.items.some((i) => ACTIVE.has(i.state) && i.guardRevert)
  const holding = work?.form && !urgent ? await holdBatches(dir, now) : false
  if (work?.batch && q.runnerHold) updateQueue(dir, (fresh) => void delete fresh.runnerHold)
  if (work?.form && !holding) {
    updateQueue(dir, (fresh) => formDue(fresh, now, ref))
    return { did: 'batched' }
  }
  if (work?.batch) return batchTick(dir, work.batch, { q, holder, now, ref })
  const item = dueItem(q, now)
  if (!item) return { did: 'idle' }
  const key = itemKey(item)
  const at = new Date(now).toISOString()
  const renew = () => takeLease(dir, holder, systemNow())
  const save = (p) =>
    updateQueue(dir, (fresh) => {
      const it = fresh.items.find((i) => itemKey(i) === key && ACTIVE.has(i.state))
      if (it) Object.assign(it, p)
    })
  const landed = q.items
    .filter((i) => i.state === 'merged' && i.head && i.pr !== item.pr && sameRepo(i.repo, item.repo))
    .sort((a, b) => String(b.mergedAt ?? '').localeCompare(String(a.mergedAt ?? '')))
    .map((i) => ({ pr: i.pr, head: i.head }))
  let r
  try {
    r = await pollItem(item, { now, ref, renew, save, landed, opened: openedBy(readOpened(dir), item.repo, item.pr), readied: () => rememberReadied(dir, item), stillIntegrated: () => readQueue(dir).items.some((i) => itemKey(i) === key && ACTIVE.has(i.state) && i.auto) })
  } catch (e) {
    const fatal = isOutage(e)
    const message = e instanceof GitHubError ? e.message : `Unexpected error: ${e?.message ?? e}`
    if (!(e instanceof GitHubError)) console.error('[project-board] merge queue:', e)
    updateQueue(dir, (fresh) => {
      if (fatal) {
        const ms = Math.min(PAUSE_MAX_MS, Math.max(PAUSE_MIN_MS, (fresh.pause?.ms ?? 0) * 2))
        fresh.pause = { since: fresh.pause?.since ?? at, until: new Date(now + ms).toISOString(), ms, kind: FATAL.has(e.kind) ? e.kind : 'outage', reason: message }
      }
      const it = fresh.items.find((i) => itemKey(i) === key && ACTIVE.has(i.state))
      if (!it) return
      Object.assign(it, { lastError: message, nextAt: new Date(now + pollMs('error')).toISOString() })
      if (fatal) {
        if (!countsTowardLimit(e)) return
        it.outages = (it.outages ?? 0) + 1
        if (it.outages < OUTAGE_LIMIT) return
        it.errors = it.outages
      } else {
        it.errors = (it.errors ?? 0) + 1
        if (it.errors < ERROR_LIMIT) return
      }
      const reason = errorReason(ref(it.repo, it.pr), it.errors, message)
      const nk = noticeKey(reason, it.head)
      Object.assign(it, { state: 'attention', reason, nextAt: new Date(now + pollMs('attention')).toISOString() })
      if (nk === it.noticeKey) return
      it.noticeKey = nk
      pushEvent(fresh, it, { kind: 'attention', text: attentionText(it, reason, ref), notify: true, at })
    })
    return { did: 'error', key, error: message, fatal }
  }
  if (r.yielded) return { did: 'busy', holder: readLease(dir)?.holder ?? null }
  updateQueue(dir, (fresh) => {
    fresh.pause = null
    const it = fresh.items.find((i) => itemKey(i) === key && ACTIVE.has(i.state))
    const target = it ?? { ...item }
    Object.assign(target, r.patch, { state: r.state, updatedAt: at, lastError: null, nextAt: new Date(now + r.wait).toISOString() })
    if (r.state !== 'attention' && target.reason) target.reason = null
    for (const ev of r.events) pushEvent(fresh, target, { kind: ev.kind, text: ev.text, notify: ev.notify === true, at, data: ev.data ?? null, to: ev.to ?? null })
  })
  return { did: 'polled', key, state: r.state }
}

export function startDriver(dir, { holder, ref = queueRef, tickMs = TICK_MS, onTick, manual = false } = {}) {
  let timer = null
  let stopped = false
  let running = Promise.resolve()
  let failures = 0
  let said = null
  let guardSaid = null
  const once = async () => {
    let done
    const previous = running
    running = new Promise((resolve) => (done = resolve))
    await previous
    try {
      const r = await tick(dir, { holder, ref, now: clock() })
      failures = 0
      said = null
      try {
        await runGuard(dir, { holder, ref, now: clock() })
      } catch (e) {
        const message = `the main guard: ${String(e?.message ?? e)}`
        if (message !== guardSaid) console.error(`[project-board] merge queue: ${message}`)
        guardSaid = message
        updateQueue(dir, (fq) => (fq.guard = { ...(fq.guard ?? {}), lastError: message, nextAt: new Date(clock() + GUARD_MS).toISOString() }))
      }
      await onTick?.(r, clock())
    } catch (e) {
      failures += 1
      const message = String(e?.message ?? e)
      if (message !== said) console.error(`[project-board] merge queue: ${message}`)
      said = message
    } finally {
      done()
    }
  }
  const loop = async () => {
    if (stopped) return
    await once()
    if (!stopped) {
      timer = setTimeout(loop, failures ? Math.min(BACKOFF_MAX_MS, tickMs * 2 ** failures) : tickMs)
      timer.unref?.()
    }
  }
  if (!manual) {
    timer = setTimeout(loop, 0)
    timer.unref?.()
  }
  return {
    step: () => {
      if (stopped) return Promise.resolve()
      advanceClock(STEP_MS)
      return once()
    },
    stop() {
      stopped = true
      if (timer) clearTimeout(timer)
      return running.then(() => releaseLease(dir, holder))
    },
    stopNow() {
      stopped = true
      if (timer) clearTimeout(timer)
      releaseLease(dir, holder)
    },
  }
}
