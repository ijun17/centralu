import {
  activeBatch,
  batchCandidates,
  batchEvent,
  decideLanding,
  dispatchInputs,
  endBatch,
  formBatch,
  gateGreen,
  gathering,
  markBatchless,
  needsFull,
  NOT_STARTED,
  passedPhrase,
  ranNoJob,
  rebatchAfterMove,
  releaseMembers,
  splitBatch,
  STATUS_CONTEXT,
  tierPhrase,
  tierToRun,
} from './batch.mjs'
import { canMerge, endedUnpassed, evaluateChecks, workflowCheckNames } from './ci.mjs'
import { CI, QUEUE } from './config.mjs'
import {
  cancelWorkflowRun,
  createBranch,
  deleteBranch,
  FATAL,
  GitHubError,
  countsTowardLimit,
  isOutage,
  mergeInto,
  postStatus,
  QUEUE_PR_FIELDS,
  readChecks,
  readCommit,
  readPr,
  readRequired,
  readWorkflowChecks,
  rerunRun,
  setPrBase,
} from './github.mjs'
import { ACTIVE, attentionText, BATCH_ACTIVE, decideRun, ERROR_LIMIT, findItem, longSubject, noticeKey, OUTAGE_LIMIT, pushEvent, quickChecksPassed, quickLanded, squashSubject, SUBJECT_MAX, supersededSuites } from './queue.mjs'
import { afterMerge, batchable, failingLine, land, latestRuns, permissionsOf, pollMs, runFailures, takeLease, updateQueue } from './queue-driver.mjs'
import { cancelStray, dispatchOn, strayRuns } from './dispatch.mjs'
import { readBack } from './read-back.mjs'
import { standIn } from './stand-in.mjs'
import { short } from './util.mjs'
import { ciSeen } from './stall.mjs'
import { systemNow } from './clock.mjs'

const BATCH_OFF_MS = 60 * 60_000
export const LOST_OFF_MS = 5 * 60_000
const RED = new Set(['failed', 'failing'])
const TIERS = CI.fullTier !== null
const KEEP_MIN = TIERS ? 1 : 2
const list = (b, prs, ref) => prs.map((p) => ref(b.repo, p)).join(', ')
const startCi = (repo, branch, sha) => dispatchOn(repo, CI.workflows, branch, sha, dispatchInputs({ tiers: TIERS, landTier: CI.landTier }))

export function batchWork(q, now) {
  if (!QUEUE.batch) return null
  const b = activeBatch(q)
  if (b) return Date.parse(b.nextAt ?? 0) <= now ? { batch: b } : null
  if (q.batchOff && Date.parse(q.batchOff.until) > now) return null
  const items = batchCandidates(q, { max: QUEUE.batch.max, tiers: TIERS })
  if (items.length < QUEUE.batch.min) return null
  if (gathering(q, { repo: items[0].repo, now, size: items.length, max: QUEUE.batch.max })) return null
  return { form: true }
}

export function formDue(q, now, ref) {
  if (activeBatch(q)) return
  const items = batchCandidates(q, { max: QUEUE.batch.max, tiers: TIERS })
  if (items.length >= QUEUE.batch.min) formBatch(q, items, { at: new Date(now).toISOString(), ref })
}

export async function batchTick(dir, b, { q, holder, now, ref }) {
  const at = new Date(now).toISOString()
  const renew = () => takeLease(dir, holder, systemNow())
  const save = (fn) =>
    updateQueue(dir, (fresh) => {
      const fb = fresh.batches.find((x) => x.id === b.id)
      if (fb && BATCH_ACTIVE.has(fb.state)) fn(fresh, fb)
    })
  const ctx = { q, now, at, ref, renew, save }
  let r
  try {
    r = b.state === 'building' ? await build(b, ctx) : b.state === 'ci' ? await runCi(b, ctx) : await landNext(b, ctx)
  } catch (e) {
    const fatal = isOutage(e)
    const message = e instanceof GitHubError ? e.message : `Unexpected error: ${e?.message ?? e}`
    if (!(e instanceof GitHubError)) console.error('[project-board] merge queue batch:', e)
    let ended = false
    let made = false
    updateQueue(dir, (fresh) => {
      if (fatal) {
        const ms = Math.min(15 * 60_000, Math.max(60_000, (fresh.pause?.ms ?? 0) * 2))
        fresh.pause = { since: fresh.pause?.since ?? at, until: new Date(now + ms).toISOString(), ms, kind: FATAL.has(e.kind) ? e.kind : 'outage', reason: message }
      }
      const fb = fresh.batches.find((x) => x.id === b.id)
      if (!fb || !BATCH_ACTIVE.has(fb.state)) return
      Object.assign(fb, { lastError: message, nextAt: new Date(now + pollMs('error')).toISOString() })
      if (fatal) {
        if (!countsTowardLimit(e)) return
        fb.outages = (fb.outages ?? 0) + 1
        if (fb.outages < OUTAGE_LIMIT) return
        fb.errors = fb.outages
      } else {
        fb.errors = (fb.errors ?? 0) + 1
        if (fb.errors < ERROR_LIMIT) return
      }
      batchEvent(fresh, fb, `Batch ${fb.branch} could not be read or acted on ${fb.errors} times in a row (${message}); its pull requests go back to their own CI.`, at)
      made = fb.branchMade === true
      endBatch(fresh, fb, 'error', { at, why: `batch ${fb.branch} could not be read or acted on ${fb.errors} times in a row (${message}).` })
      ended = true
    })
    if (ended && made && renew()) await deleteBranch(b.repo, b.branch).catch(() => null)
    return { did: 'error', batch: b.id, error: message, fatal }
  }
  if (r?.yielded) return { did: 'busy' }
  return { did: 'batch', batch: b.id, state: r?.state ?? b.state }
}

const LOOK_AT_CHANGES = 'Nothing lands from it. Look at the changes job of its run (.github/scripts/ci-changes.mjs).'

async function drop(b, { save, at, renew }, text, { ran = true, batchless = true, state = 'dropped', then, made = true, why = null } = {}) {
  if (!renew()) return { yielded: true }
  if (made) await deleteBranch(b.repo, b.branch)
  save((q, fb) => {
    if (!ran) delete fb.tier
    batchEvent(q, fb, `Batch ${fb.branch}: ${text}`, at)
    endBatch(q, fb, state, { at, batchless, why: why ?? `batch ${fb.branch}: ${text}` })
    then?.(q, fb)
  })
  return { state }
}

async function build(b, ctx) {
  const { q, now, at, ref, renew, save } = ctx
  const repo = b.repo
  const { permissions, defaultBranch } = await permissionsOf(repo, now)
  if (!canMerge(permissions)) {
    save((fq, fb) => (batchEvent(fq, fb, `Batch ${fb.branch}: no maintain or admin permission, so no batch.`, at), endBatch(fq, fb, 'dropped', { at, batchless: false })))
    return { state: 'dropped' }
  }
  const kept = []
  const gone = []
  for (const m of b.members) {
    const it = findItem(q, repo, m.pr)
    if (!it || it.batch !== b.id) {
      gone.push(m.pr)
      continue
    }
    const pr = await readPr(repo, m.pr, QUEUE_PR_FIELDS)
    if (pr.state === 'OPEN' && (!pr.isDraft || it.auto) && pr.headRefOid === m.head && pr.mergeStateStatus !== 'DIRTY' && pr.mergeable !== 'CONFLICTING' && batchable(pr) && !longSubject(pr)) kept.push({ ...m, title: pr.title })
    else gone.push(m.pr)
  }
  if (kept.length < KEEP_MIN) {
    save((fq, fb) => {
      batchEvent(fq, fb, `Batch ${fb.branch}: fewer than ${KEEP_MIN} of ${list(fb, fb.members.map((m) => m.pr), ref)} are still as they were; no batch.`, at)
      endBatch(fq, fb, 'dropped', { at, batchless: false })
    })
    return { state: 'dropped' }
  }
  if (!renew()) return { yielded: true }
  const main = await readCommit(repo, defaultBranch)
  if (b.branchMade) await deleteBranch(repo, b.branch)
  try {
    await createBranch(repo, b.branch, main.sha)
  } catch (e) {
    if (!(e instanceof GitHubError) || FATAL.has(e.kind)) throw e
    return drop(b, ctx, `${b.branch} could not be made (${e.message}); its pull requests go on with their own CI.`, { batchless: false, made: false })
  }
  save((fq, fb) => (fb.branchMade = true))
  const steps = []
  const conflicts = []
  const refused = []
  for (const m of kept) {
    if (!renew()) return { yielded: true }
    let r
    try {
      r = await mergeInto(repo, b.branch, m.head, `Merge queue batch ${b.id}: #${m.pr} ${m.title}`)
    } catch (e) {
      if (!(e instanceof GitHubError) || FATAL.has(e.kind)) throw e
      if (e.lost) {
        const seen = await readBack(() => readCommit(repo, b.branch))
        if (seen && seen.sha !== (steps.at(-1)?.sha ?? main.sha)) {
          steps.push({ pr: m.pr, head: m.head, sha: seen.sha, tree: seen.tree })
          continue
        }
        return drop(b, ctx, `GitHub's answer to merging #${m.pr} into it was lost (${e.message}), and ${seen ? 'the branch did not show it afterwards' : 'the branch could not be read afterwards'}; its pull requests go back to their own CI, and no batch is made for ${Math.round(LOST_OFF_MS / 60_000)} minutes.`, {
          batchless: false,
          then: (fq) => (fq.batchOff = { until: new Date(now + LOST_OFF_MS).toISOString(), reason: e.message }),
        })
      }
      refused.push(m.pr)
      continue
    }
    if (r.conflict) conflicts.push(m.pr)
    else if (r.nothing) refused.push(m.pr)
    else steps.push({ pr: m.pr, head: m.head, sha: r.sha, tree: r.tree })
  }
  const left = [...conflicts, ...refused]
  const back = (fq, fb) => {
    releaseMembers(fq, fb, [...left, ...gone], { at, batchless: false })
    markBatchless(fq, fb.repo, left, fb.members.length === 1 ? `${conflicts.length ? 'it conflicts with' : 'GitHub would not merge it into a batch on'} ${defaultBranch}.` : null)
  }
  if (steps.length < KEEP_MIN)
    return drop(b, ctx, `${conflicts.length ? `${list(b, conflicts, ref)} conflict${conflicts.length === 1 ? 's' : ''} with the others, and ` : ''}${refused.length ? `GitHub would not merge ${list(b, refused, ref)} into it, and ` : ''}fewer than ${KEEP_MIN} merged cleanly; no batch.`, {
      batchless: false,
      then: back,
    })
  const tier = tierToRun({ tiers: TIERS, landTier: CI.landTier })
  if (!renew()) return { yielded: true }
  try {
    await startCi(repo, b.branch, steps.at(-1).sha)
  } catch (e) {
    if (!(e instanceof GitHubError) || FATAL.has(e.kind)) throw e
    return drop(b, ctx, `CI could not be started on it (${e.message}); no batches for ${Math.round(BATCH_OFF_MS / 60_000)} minutes.`, {
      batchless: false,
      then: (fq) => (fq.batchOff = { until: new Date(now + BATCH_OFF_MS).toISOString(), reason: e.message }),
    })
  }
  const cancelled = [...(b.cancelled ?? [])]
  const needless = (x) => (TIERS ? x.status !== 'completed' : NOT_STARTED.has(x.status))
  for (const s of steps) {
    const own = await readWorkflowChecks(repo, s.head, { workflows: CI.workflows })
    for (const run of own.runs.filter(needless)) {
      if (!renew()) return { yielded: true }
      const entry = { pr: s.pr, run: run.id, attempt: run.run_attempt ?? 1, suite: run.check_suite_id ?? null }
      cancelled.push(entry)
      save((fq, fb) => {
        fb.cancelled = [...(fb.cancelled ?? []), entry]
        const it = findItem(fq, repo, s.pr)
        if (it?.head === s.head) it.queueCancelled = [...(it.queueCancelled ?? []), { run: run.id, attempt: entry.attempt }]
      })
      try {
        await cancelWorkflowRun(repo, run.id)
      } catch (e) {
        if (!(e instanceof GitHubError) || FATAL.has(e.kind)) throw e
      }
    }
  }
  const last = steps.at(-1)
  save((fq, fb) => {
    back(fq, fb)
    Object.assign(fb, {
      state: 'ci',
      base: main,
      steps,
      tier,
      members: steps.map((s) => ({ pr: s.pr, head: s.head })),
      head: last.sha,
      tree: last.tree,
      cancelled,
      startedAt: at,
      updatedAt: at,
      nextAt: new Date(now + pollMs('ci')).toISOString(),
    })
    const fresh = cancelled.slice((b.cancelled ?? []).length)
    const runs = fresh.length ? ` Cancelled their own runs not started yet (${fresh.map((c) => c.run).join(', ')}).` : ''
    const off =
      (conflicts.length ? ` ${list(fb, conflicts, ref)} conflicted with the ones before, and go${conflicts.length === 1 ? 'es on with its' : ' on with their'} own CI.` : '') +
      (refused.length ? ` GitHub would not merge ${list(fb, refused, ref)} into it; ${refused.length === 1 ? 'it goes on with its' : 'they go on with their'} own CI.` : '')
    batchEvent(fq, fb, `Batch ${fb.branch}: ${list(fb, steps.map((s) => s.pr), ref)} merged onto ${defaultBranch} at ${short(main.sha)}; CI started on ${short(last.sha)}${tier ? `, to run ${tierPhrase({ tier })}` : ''}.${runs}${off}`, at)
  })
  return { state: 'ci' }
}

async function runCi(b, ctx) {
  const { q, now, at, ref, renew, save } = ctx
  const repo = b.repo
  const { defaultBranch } = await permissionsOf(repo, now)
  const left = []
  const drafted = []
  for (const s of b.steps) {
    const it = findItem(q, repo, s.pr)
    if (!it || it.batch !== b.id) {
      left.push(s.pr)
      continue
    }
    const pr = await readPr(repo, s.pr, QUEUE_PR_FIELDS)
    if (pr.state !== 'OPEN' || (pr.isDraft && !it.auto) || pr.headRefOid !== s.head) {
      left.push(s.pr)
      if (pr.state === 'OPEN' && pr.isDraft && pr.headRefOid === s.head) drafted.push(s.pr)
    }
  }
  if (left.length) {
    await cancelBatchRuns(b, renew)
    const rest = b.steps.map((s) => s.pr).filter((p) => !left.includes(p))
    return drop(b, ctx, `${list(b, left, ref)} changed while it ran; ${rest.length >= KEEP_MIN ? `${list(b, rest, ref)} are tested again without ${left.length === 1 ? 'it' : 'them'}` : 'the rest go back to their own CI'}.`, {
      then: (fq, fb) => {
        for (const p of drafted) {
          const i = findItem(fq, fb.repo, p)
          if (i && !i.batch) (delete i.batchless, delete i.alone)
        }
        const again = rest.map((p) => findItem(fq, fb.repo, p)).filter((i) => i && !i.batch && ACTIVE.has(i.state))
        if (again.length >= KEEP_MIN) {
          for (const i of again) delete i.batchless
          formBatch(fq, again, { at, ref, cancelled: fb.cancelled })
        }
      },
    })
  }
  let required = b.required
  if (!required) {
    const r = await readRequired(repo, defaultBranch, CI.workflows, workflowCheckNames, b.head)
    required = { names: r.names, unresolved: r.unresolved }
  }
  const scoped = await readWorkflowChecks(repo, b.head, { workflows: CI.workflows, branch: b.branch })
  const checks = evaluateChecks({ required: required.names, reported: scoped.reported, alsoReported: required.unresolved.length > 0 })
  const runs = latestRuns(scoped.runs, { headRefName: b.branch })
  const n = `Batch ${b.branch}`
  const failures = endedUnpassed(checks.verdict) ? await runFailures(repo, runs, b.failures) : {}
  const needFull = needsFull({ tiers: TIERS, landTier: CI.landTier, b })
  const noJob = TIERS && ranNoJob(checks, runs)
  const quickLanding = TIERS && !needFull && quickLanded(checks, runs, CI.fullTier, CI.quickChecks)
  const own = noJob ? await readRequired(repo, defaultBranch, CI.workflows, workflowCheckNames, undefined, { at: b.head }) : null
  const stands = own && (await standIn({ repo, tree: b.tree, reported: scoped.reported, required: own.names, alsoReported: own.unresolved.length > 0, passed: (seen) => quickChecksPassed(seen, CI.quickChecks ?? []) }))
  if (stands?.refused)
    return drop(b, ctx, `its run ran no job because of run ${stands.id}, and that run does not stand for the batch's tree: ${stands.refused}. ${LOOK_AT_CHANGES}`, { ran: false })
  const nameless = noJob && !stands ? `its run ran no job, and its changes job names no run it stands on. ${LOOK_AT_CHANGES}` : null
  const d = quickLanding || stands ? { state: 'green' } : decideRun({ subject: b, head: b.head, checks, runs, failures, now, n })
  if (d.action?.type === 'rerun') {
    if (!renew()) return { yielded: true }
    save((fq, fb) => Object.assign(fb, { required, failures, reruns: d.patch.reruns }))
    try {
      await rerunRun(repo, d.action.runId, { failedOnly: d.action.failedOnly })
    } catch (e) {
      if (!(e instanceof GitHubError) || FATAL.has(e.kind)) throw e
      return drop(b, ctx, `GitHub refused to rerun run ${d.action.runId} (${e.message}); its pull requests go back to their own CI.`)
    }
    save((fq, fb) => (batchEvent(fq, fb, d.event, at), Object.assign(fb, { updatedAt: at, nextAt: new Date(now + pollMs('acted')).toISOString() })))
    return { state: 'ci' }
  }
  if (d.state === 'ci') {
    const strays = !runs.length && !b.redispatched ? await strayRuns(repo, CI.workflows, b.branch, b.head, b.startedAt) : []
    if (strays.length) {
      if (!renew()) return { yielded: true }
      await cancelStray(repo, strays)
      await startCi(repo, b.branch, b.head)
      save((fq, fb) => {
        fb.redispatched = at
        batchEvent(fq, fb, `Batch ${fb.branch}: CI started on another commit than the batch's ${short(fb.head)} (GitHub did not show the branch there yet), so it was started again.`, at)
        Object.assign(fb, { updatedAt: at, nextAt: new Date(now + pollMs('acted')).toISOString() })
      })
      return { state: 'ci' }
    }
    save((fq, fb) => Object.assign(fb, { required, ci: ciSeen(checks, runs), ...(d.patch ?? {}), lastError: null, errors: 0, outages: 0, updatedAt: at, nextAt: new Date(now + pollMs('ci')).toISOString() }))
    return { state: 'ci' }
  }
  const gate = d.state === 'green' ? gateGreen({ full: !stands && (needFull || !!nameless), checks, runs, fullTier: CI.fullTier }) : { lands: true }
  if (gate.wait) {
    save((fq, fb) => Object.assign(fb, { required, ci: ciSeen(checks, runs), lastError: null, errors: 0, outages: 0, updatedAt: at, nextAt: new Date(now + pollMs('ci')).toISOString() }))
    return { state: 'ci' }
  }
  if (gate.drop === 'tier')
    return drop(b, ctx, nameless ?? `its run passed without running the full tier (the "${CI.fullTier}" check did not pass). ${LOOK_AT_CHANGES}`, { ran: !nameless })
  if (d.state === 'green') {
    const run = stands ?? runs[0] ?? null
    save((fq, fb) => {
      Object.assign(fb, { state: 'landing', required, ...(stands ? { tier: 'full', standsOn: stands.id } : {}), run: run ? { id: run.id, url: run.url, createdAt: run.createdAt ?? null } : null, greenAt: at, landed: 0, lastError: null, errors: 0, outages: 0, updatedAt: at, nextAt: at })
      const passed = stands
        ? `ran no job: run ${stands.id} on ${stands.branch} passed the full tier on the same tree`
        : `passed CI${run ? ` (run ${run.id}${tierPhrase(fb) ? `, ${tierPhrase(fb)}` : ''})` : tierPhrase(fb) ? ` (${tierPhrase(fb)})` : ''}`
      batchEvent(fq, fb, `Batch ${fb.branch} ${passed}; landing ${list(fb, fb.steps.map((s) => s.pr), ref)} in that order, each as its own squash.`, at)
    })
    return { state: 'landing' }
  }
  if (RED.has(d.reason.kind) && b.steps.length === 1 && TIERS) {
    const s = b.steps[0]
    const line = await failingLine(repo, d.reason.job)
    const reason = {
      ...d.reason,
      kind: 'failed',
      text: `${ref(repo, s.pr)} failed alone in batch ${b.branch}, a run of ${tierPhrase(b) || 'the full tier'} on ${defaultBranch} at ${short(b.base?.sha ?? '')}: ${d.reason.text.replace(/^Batch \S+: /, '')}${line}`,
    }
    return drop(b, ctx, `${d.reason.text.replace(/ Read it with.*$| Look with.*$/, '')} ${ref(repo, s.pr)} failed alone; its session is told.`, {
      state: 'failed',
      why: reason.text,
      then: (fq) => {
        const it = findItem(fq, repo, s.pr)
        if (!it) return
        it.alone = { head: s.head, text: reason.text, reason }
        Object.assign(it, { state: 'attention', reason, noticeKey: noticeKey(reason, s.head), updatedAt: at, nextAt: new Date(now + pollMs('attention')).toISOString() })
        pushEvent(fq, it, { kind: 'attention', text: attentionText(it, reason, ref), notify: true, at })
      },
    })
  }
  if (RED.has(d.reason.kind) && b.steps.length >= 2) {
    if (!renew()) return { yielded: true }
    await deleteBranch(repo, b.branch)
    let made = []
    save((fq, fb) => {
      made = splitBatch(fq, fb, { at, ref, min: KEEP_MIN })
      const halves = made.map((x) => `${x.branch} (${list(fb, x.members.map((m) => m.pr), ref)})`)
      batchEvent(fq, fb, `${d.reason.text.replace(/ Read it with.*$| Look with.*$/, '')} Split: ${halves.length ? `${halves.join(' and ')} next; ` : ''}a pull request left alone goes back to its own CI.`, at)
    })
    return { state: 'failed' }
  }
  if (nameless) return drop(b, ctx, nameless, { ran: false })
  return drop(b, ctx, `${d.reason.text} Its pull requests go back to their own CI.`, { why: d.reason.text })
}

async function cancelBatchRuns(b, renew) {
  if (!b.head) return
  try {
    const own = await readWorkflowChecks(b.repo, b.head, { workflows: CI.workflows, branch: b.branch })
    for (const run of own.runs.filter((x) => x.status !== 'completed')) if (renew()) await cancelWorkflowRun(b.repo, run.id).catch(() => null)
  } catch (e) {
    if (e instanceof GitHubError && FATAL.has(e.kind)) throw e
  }
}

async function landNext(b, ctx) {
  const { q, now, at, ref, renew, save } = ctx
  const repo = b.repo
  const { defaultBranch } = await permissionsOf(repo, now)
  const prs = b.steps.map((s) => s.pr)
  if (b.landed >= b.steps.length) {
    const main = await readCommit(repo, defaultBranch)
    const same = main.tree === b.tree
    if (!renew()) return { yielded: true }
    await deleteBranch(repo, b.branch)
    save((fq, fb) => {
      batchEvent(fq, fb, `Batch ${fb.branch}: landed ${list(fb, prs, ref)}; ${defaultBranch} at ${short(main.sha)} ${same ? 'is the tree CI tested' : 'is not the tree CI tested'}.`, at)
      if (!same) {
        const it = fq.items.find((i) => i.repo === fb.repo && i.pr === prs.at(-1)) ?? { repo: fb.repo, pr: prs.at(-1), owner: null }
        pushEvent(fq, it, { kind: 'batch', notify: true, at, text: `Merge queue: batch ${fb.branch} landed ${list(fb, prs, ref)}, but ${defaultBranch} at ${short(main.sha)} is not the tree its CI tested (something else merged in between). Look at CI on ${defaultBranch}.` })
      }
      endBatch(fq, fb, 'done', { at })
    })
    return { state: 'done' }
  }
  const k = b.landed
  const step = b.steps[k]
  const item = findItem(q, repo, step.pr)
  const mine = item && item.batch === b.id ? item : null
  const pr = await readPr(repo, step.pr, QUEUE_PR_FIELDS)
  const main = await readCommit(repo, defaultBranch)
  const prevTree = k === 0 ? b.base.tree : b.steps[k - 1].tree
  let lowerBranches = []
  if (pr.state === 'OPEN' && pr.baseRefName !== defaultBranch && mine?.lowers?.length)
    lowerBranches = (await Promise.all(mine.lowers.map((l) => readPr(repo, l).catch(() => null)))).filter(Boolean).map((l) => l.headRefName)
  const subject = squashSubject(pr)
  const checks = pr.state === 'OPEN' && pr.mergeStateStatus === 'UNSTABLE' ? await readChecks(repo, pr.headRefOid) : null
  const superseded = checks ? [...supersededSuites((await readWorkflowChecks(repo, pr.headRefOid, { workflows: CI.workflows })).runs, checks)] : []
  const d = decideLanding({ b, step, pr, item: mine, mainTree: main.tree, prevTree, defaultBranch, lowerBranches, checks, superseded, subject, subjectMax: SUBJECT_MAX, now, ref })
  const n = ref(repo, step.pr)
  const view = mine ? { ...mine, title: pr.title } : { repo, pr: step.pr, lowers: [], title: pr.title }
  const tested = ` Tested in batch ${b.branch} with ${list(b, prs.filter((p) => p !== step.pr), ref) || 'nothing else'}${tierPhrase(b) ? `, in ${tierPhrase(b)}` : ''}.`

  if (d.do === 'stop' && d.moved) {
    const rest = prs.slice(k)
    const why = `batch ${b.branch} stopped before ${n}: ${d.text}.`
    return drop(
      b,
      ctx,
      `stopped before ${n}: ${d.text}${k ? ` (${list(b, prs.slice(0, k), ref)} landed)` : ''}. That is no fault of ${list(b, rest, ref)}: ${rest.length === 1 ? 'it is' : 'they are'} tested again on the new ${defaultBranch}.`,
      { state: 'stopped', batchless: false, why, then: (fq, fb) => rebatchAfterMove(fq, fb, { at, ref, min: KEEP_MIN, why, defaultBranch }) },
    )
  }
  if (d.do === 'stop') {
    const rest = prs.slice(k)
    const fixable = (fq) => {
      const it = findItem(fq, repo, step.pr)
      if (it) {
        delete it.alone
        delete it.batchless
      }
    }
    return drop(b, ctx, `stopped before ${n}: ${d.text}. ${list(b, rest, ref)} go${rest.length === 1 ? 'es' : ''} back to ${rest.length === 1 ? 'its' : 'their'} own CI${k ? ` (${list(b, prs.slice(0, k), ref)} landed)` : ''}.`, { state: 'stopped', why: `batch ${b.branch} stopped before ${n}: ${d.text}.`, then: d.subject || d.draft ? fixable : undefined })
  }
  if (d.do === 'wait') {
    save((fq, fb) => Object.assign(fb, d.patch ?? {}, { lastError: null, errors: 0, outages: 0, updatedAt: at, nextAt: new Date(now + pollMs('waiting')).toISOString() }))
    return { state: 'landing' }
  }
  if (d.do === 'retarget') {
    if (!renew()) return { yielded: true }
    await setPrBase(repo, step.pr, d.base)
    save((fq, fb) => (batchEvent(fq, fb, `${n}: moved its base from ${pr.baseRefName} to ${d.base} to land the stack through it.`, at), Object.assign(fb, { updatedAt: at, nextAt: new Date(now + pollMs('waiting')).toISOString() })))
    return { state: 'landing' }
  }
  let merged = pr
  let squash = null
  if (d.do === 'merge') {
    if (!renew()) return { yielded: true }
    const status = () =>
      postStatus(repo, step.head, {
        state: 'success',
        context: STATUS_CONTEXT,
        description: `Passed ${passedPhrase(b)}${prs.length > 1 ? ` with ${list(b, prs.filter((p) => p !== step.pr), ref)}` : ''}`,
        targetUrl: b.run?.url ?? null,
      }).catch((e) => {
        if (e instanceof GitHubError && FATAL.has(e.kind)) throw e
      })
    const r = await land(view, pr, ref, renew, defaultBranch, { provedAt: b.run?.createdAt ?? null, beforeMerge: status })
    if (r.yielded) return { yielded: true }
    if (r.state !== 'merged') {
      const rest = prs.slice(k + 1)
      return drop(b, ctx, `${n} did not land (${r.reason.kind})${rest.length ? `; ${list(b, rest, ref)} go back to their own CI` : ''}.`, {
        state: 'stopped',
        then: (fq) => {
          const it = findItem(fq, repo, step.pr)
          if (!it) return
          if (r.tierAt) it.tierAt = r.tierAt
          Object.assign(it, { state: 'attention', reason: r.reason, noticeKey: `${r.reason.kind}:${step.head}:`, updatedAt: at, nextAt: new Date(now + pollMs('attention')).toISOString() })
          pushEvent(fq, it, { kind: 'attention', text: attentionText(it, r.reason, ref), notify: true, at })
        },
      })
    }
    merged = r.merged
    squash = r.subject
  }
  const text = `${await afterMerge(view, merged, ref, squash, { landed: true, defaultBranch })}${tested}`
  save((fq, fb) => {
    const it = findItem(fq, repo, step.pr) ?? { ...view }
    Object.assign(it, { state: 'merged', mergedAt: at, commit: merged.mergeCommit?.oid ?? null, reason: null, noticeKey: null, updatedAt: at, title: pr.title })
    delete it.batch
    pushEvent(fq, it, { kind: 'merged', text, notify: true, at })
    Object.assign(fb, { landed: k + 1, uncleanSince: null, lastError: null, errors: 0, outages: 0, updatedAt: at, nextAt: at })
  })
  return { state: 'landing' }
}
