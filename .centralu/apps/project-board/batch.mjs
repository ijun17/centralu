import { ranTier } from './ci.mjs'
import { ACTIVE, BATCH_ACTIVE, findItem, pushEvent, queueOrder } from './queue.mjs'
import { sameRepo, short } from './util.mjs'

const BRANCH_PREFIX = 'queue/batch-'
export const STATUS_CONTEXT = 'merge-queue'
export { BATCH_ACTIVE }
const MAX_BATCHES_KEPT = 20
export const NOT_STARTED = new Set(['queued', 'waiting', 'requested', 'pending'])
const OK_CONCLUSIONS = new Set(['success', 'neutral', 'skipped'])
export const MOVED_CAP = 3
export const tierToRun = ({ tiers, landTier }) => (!tiers ? null : landTier !== 'quick' ? 'full' : 'quick')
export const dispatchInputs = ({ tiers, landTier }) => (tiers && landTier === 'quick' ? { tier: 'quick', skip_passed: 'true' } : undefined)
export const needsFull = ({ tiers, landTier, b }) => !!tiers && (landTier !== 'quick' || b.tier !== 'quick')
export function gateGreen({ full, checks, runs, fullTier }) {
  if (!full) return { lands: true }
  const ran = ranTier(checks, fullTier)
  if (ran === 'full') return { lands: true }
  return ran === null && runs.some((r) => r.status !== 'completed') ? { wait: true } : { drop: 'tier' }
}
const TIER_NAME = { quick: 'fast tier', full: 'full tier' }
export const tierPhrase = (b) => (TIER_NAME[b?.tier] ? `the ${TIER_NAME[b.tier]}${b.standsOn ? `, in run ${b.standsOn} on the same tree` : ''}` : '')
export const passedPhrase = (b) => (b.standsOn ? `${tierPhrase(b)} as ${b.branch}` : `${tierPhrase(b) ? `${tierPhrase(b)} of CI` : 'CI'} in ${b.branch}`)
export function ranNoJob(checks, runs) {
  const reported = [...checks.rows, ...checks.others].filter((r) => r.check)
  const changes = reported.filter((r) => r.name === 'changes')
  return (
    changes.length > 0 &&
    runs.length > 0 &&
    runs.every((r) => r.status === 'completed' && r.conclusion === 'success') &&
    reported.every((r) => r.check.status === 'completed' && r.check.conclusion === (changes.includes(r) ? 'success' : 'skipped'))
  )
}
const LANDING_WAIT_MS = 30 * 60_000

export const activeBatch = (q) => (q.batches ?? []).find((b) => BATCH_ACTIVE.has(b.state)) ?? null
const refList = (b, prs, ref) => prs.map((p) => ref(b.repo, p)).join(', ')

export function batchCandidates(q, { max, tiers = false }) {
  const waiting = (i) => (i.ci.verdict === 'pending' || i.ci.verdict === 'none') && i.ci.runs?.length > 0 && i.ci.runs.every((r) => NOT_STARTED.has(r.status))
  const ready = (i) => ['pending', 'none', 'quick'].includes(i.ci.verdict)
  const ok = q.items.filter(
    (i) =>
      i.state === 'ci' &&
      !i.batch &&
      i.head &&
      (tiers ? i.alone?.head !== i.head : i.batchless !== i.head) &&
      i.ci?.head === i.head &&
      i.ci.batchable !== false &&
      (tiers ? ready(i) : waiting(i)),
  )
  ok.sort(queueOrder)
  const repo = ok[0]?.repo
  const same = ok.filter((i) => sameRepo(i.repo, repo))
  if (!tiers) return same.slice(0, max)
  if (same[0] && same[0].batchless === same[0].head) return [same[0]]
  return same.filter((i) => i.batchless !== i.head).slice(0, max)
}

const GATHER_MS = 60_000

export function gathering(q, { repo, now, size, max }) {
  if (size >= max) return false
  const same = (i) => sameRepo(i.repo, repo)
  return q.items.some((i) => ACTIVE.has(i.state) && i.state !== 'attention' && !i.batch && same(i) && i.ci?.head !== i.head && now - Date.parse(i.queuedAt ?? 0) < GATHER_MS)
}

export function nextBranch(q) {
  q.batchSeq = (Number.isInteger(q.batchSeq) ? q.batchSeq : 0) + 1
  return `${BRANCH_PREFIX}${q.batchSeq}`
}

export function formBatch(q, items, { at, ref, cancelled = [] }) {
  const branch = nextBranch(q)
  const id = q.batchSeq
  const b = {
    id,
    repo: items[0].repo,
    branch,
    state: 'building',
    members: items.map((i) => ({ pr: i.pr, head: i.head })),
    steps: [],
    cancelled: (cancelled ?? []).filter((c) => items.some((i) => i.pr === c.pr)),
    landed: 0,
    head: null,
    reruns: {},
    createdAt: at,
    updatedAt: at,
    nextAt: at,
  }
  q.batches = [...(q.batches ?? []), b]
  for (const i of items) i.batch = id
  batchEvent(q, b, `Batch ${b.branch}: ${refList(b, b.members.map((m) => m.pr), ref)} ${b.members.length === 1 ? 'is' : 'are'} ready, so ${b.members.length === 1 ? 'it is' : 'they are'} tested together in one run.`, at)
  return b
}

export function batchEvent(q, b, text, at) {
  return pushEvent(q, { repo: b.repo, pr: null, owner: null }, { kind: 'batch', text, at })
}

export function releaseMembers(q, b, prs, { at, batchless = true, why = null } = {}) {
  for (const pr of prs) {
    const it = findItem(q, b.repo, pr)
    if (!it || it.batch !== b.id) continue
    delete it.batch
    delete it.ci
    it.nextAt = at
    if (batchless) it.batchless = it.head
    if (batchless && b.members.length === 1) it.alone = { head: it.head, text: why ?? `batch ${b.branch} ended without landing it.`, ...(b.tier ? { tier: b.tier } : {}) }
  }
}

export function markBatchless(q, repo, prs, alone = null) {
  for (const pr of prs) {
    const it = findItem(q, repo, pr)
    if (!it) continue
    it.batchless = it.head
    if (alone) it.alone = { head: it.head, text: alone }
  }
}

export function endBatch(q, b, state, { at, batchless = true, why = null } = {}) {
  releaseMembers(q, b, b.members.slice(b.landed ?? 0).map((m) => m.pr), { at, batchless, why })
  if (why) b.why = why.replace(/^batch \S+:? /i, '')
  b.state = state
  b.updatedAt = at
  b.endedAt = at
  const done = q.batches.filter((x) => !BATCH_ACTIVE.has(x.state))
  if (done.length > MAX_BATCHES_KEPT) {
    const drop = new Set(done.slice(0, done.length - MAX_BATCHES_KEPT))
    q.batches = q.batches.filter((x) => !drop.has(x))
  }
}

export function rebatchAfterMove(q, b, { at, ref, min = 1, cap = MOVED_CAP, why = null, defaultBranch = 'the default branch' }) {
  const spent = (it) => (it.moved?.head === it.head ? it.moved.n : 0)
  const left = b.members
    .slice(b.landed ?? 0)
    .map((m) => findItem(q, b.repo, m.pr))
    .filter((it) => it && !it.batch)
  const over = left.filter((it) => spent(it) >= cap)
  const again = left.filter((it) => spent(it) < cap)
  if (over.length)
    markBatchless(
      q,
      b.repo,
      over.map((it) => it.pr),
      b.members.length === 1 ? `${why ?? `batch ${b.branch} stopped.`} It was batched again ${cap} times on this head already, and ${defaultBranch} moved under each batch.` : null,
    )
  for (const it of over) if (it.alone && b.tier) it.alone.tier = b.tier
  const names = (items) => refList(b, items.map((it) => it.pr), ref)
  const spentText = over.length ? ` ${names(over)} used ${over.length === 1 ? 'its' : 'their'} ${cap} restarts and go${over.length === 1 ? 'es' : ''} on with ${over.length === 1 ? 'its' : 'their'} own CI.` : ''
  if (again.length < min) {
    if (left.length) batchEvent(q, b, `Batch ${b.branch}: ${names(left)} go${left.length === 1 ? 'es' : ''} on with ${left.length === 1 ? 'its' : 'their'} own CI.${again.length ? ' Too few are left to form a batch.' : ''}${spentText}`, at)
    return null
  }
  for (const it of again) it.moved = { head: it.head, n: spent(it) + 1 }
  const made = formBatch(q, again, { at, ref, cancelled: b.cancelled })
  batchEvent(
    q,
    made,
    `Batch ${made.branch}: ${names(again)} ${again.length === 1 ? 'was' : 'were'} in ${b.branch}, which stopped because ${defaultBranch} moved; ${again.length === 1 ? 'it is' : 'they are'} batched again on it (restart ${Math.max(...again.map((it) => it.moved.n))} of ${cap}).${spentText}`,
    at,
  )
  return made
}

export function splitBatch(q, b, { at, ref, min = 2 }) {
  const prs = b.steps.map((s) => s.pr)
  const mid = Math.ceil(prs.length / 2)
  const halves = [prs.slice(0, mid), prs.slice(mid)].filter((h) => h.length)
  endBatch(q, b, 'failed', { at })
  const made = []
  for (const half of halves) {
    const items = half.map((pr) => findItem(q, b.repo, pr)).filter((i) => i && !i.batch)
    if (items.length >= min) {
      for (const i of items) delete i.batchless
      made.push(formBatch(q, items, { at, ref, cancelled: b.cancelled }))
    }
  }
  return made
}

export function onlyCancelledByBatch(checks, cancelledSuites, supersededSuites = []) {
  const suites = new Set(cancelledSuites)
  const moot = new Set(supersededSuites)
  return checks.every((c) =>
    c.kind === 'status'
      ? c.state === 'success'
      : (c.status === 'completed' && OK_CONCLUSIONS.has(c.conclusion)) || (c.conclusion === 'cancelled' && suites.has(c.suiteId)) || moot.has(c.suiteId),
  )
}

export function decideLanding({ b, step, pr, item, mainTree, prevTree, defaultBranch, lowerBranches = [], checks = null, superseded = [], subject, subjectMax, now, ref }) {
  const n = ref(b.repo, step.pr)
  if (!item) return { do: 'stop', text: `${n} left the queue before it landed` }
  if (pr.state === 'MERGED') return mainTree === step.tree ? { do: 'landed' } : { do: 'stop', text: `${n} was merged outside the batch` }
  if (pr.state !== 'OPEN') return { do: 'stop', text: `${n} was closed` }
  if (pr.headRefOid !== step.head) return { do: 'stop', text: `${n}'s head moved from ${short(step.head)} to ${short(pr.headRefOid)}` }
  if (pr.isDraft && !item.auto) return { do: 'stop', draft: true, text: `${n} became a draft` }
  if (mainTree !== prevTree) return { do: 'stop', moved: true, text: `${defaultBranch} is not the tree the batch had before ${n} (something else landed)` }
  if (pr.baseRefName !== defaultBranch) {
    if (lowerBranches.includes(pr.baseRefName)) return { do: 'retarget', base: defaultBranch }
    return { do: 'stop', text: `${n} is based on ${pr.baseRefName}, not ${defaultBranch} or a lower's branch` }
  }
  if ([...subject].length > subjectMax) return { do: 'stop', subject: true, text: `${n}'s squash subject is over ${subjectMax} characters` }
  if (['DIRTY', 'BEHIND', 'BLOCKED'].includes(pr.mergeStateStatus) || pr.mergeable === 'CONFLICTING')
    return { do: 'stop', text: `GitHub says ${pr.mergeStateStatus === 'BLOCKED' ? 'BLOCKED (a rule asks for something the batch does not give)' : pr.mergeStateStatus} for ${n}` }
  const clean =
    pr.mergeable === 'MERGEABLE' &&
    (pr.mergeStateStatus === 'CLEAN' || (item.auto && pr.isDraft && pr.mergeStateStatus === 'DRAFT') || (pr.mergeStateStatus === 'UNSTABLE' && checks && onlyCancelledByBatch(checks, b.cancelled.map((c) => c.suite), superseded)))
  if (clean) return { do: 'merge' }
  const since = b.uncleanSince?.pr === step.pr ? b.uncleanSince.at : new Date(now).toISOString()
  if (now - Date.parse(since) > LANDING_WAIT_MS) return { do: 'stop', text: `GitHub has said ${pr.mergeStateStatus ?? 'nothing'} for ${n} for ${Math.round(LANDING_WAIT_MS / 60_000)} minutes` }
  return { do: 'wait', patch: { uncleanSince: { pr: step.pr, at: since } } }
}

export function batchLine(b, ref) {
  const prs = (b.steps.length ? b.steps : b.members).map((s) => s.pr)
  const what =
    b.state === 'building'
      ? 'building'
      : b.state === 'ci'
        ? `CI${b.head ? ` at ${short(b.head)}` : ''}${tierPhrase(b) ? `, ${tierPhrase(b)}` : ''}`
        : b.state === 'landing'
          ? `green${tierPhrase(b) ? ` (${tierPhrase(b)})` : ''}; landed ${b.landed} of ${prs.length}`
          : b.state === 'done'
            ? `landed ${b.landed} of ${prs.length}`
            : `ended (${b.state})${b.landed ? `, landed ${b.landed} of ${prs.length}` : ''}${b.why ? `: ${b.why}` : ''}`
  return `Batch ${b.branch}: ${refList(b, prs, ref)} — ${what}`
}
