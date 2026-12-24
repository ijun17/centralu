import { canMerge, endedUnpassed, unpassedRow, NO_PERMISSION, quickTierReason, ranTier, squashMessage } from './ci.mjs'
import { CAUSE_TEXT, onFlakyList, RERUN_STUCK_MS } from './run-failure.mjs'
import { isAcked } from './notice-acks.mjs'
import { namesRepo, numberKey, sameRepo, short } from './util.mjs'

export const ACTIVE = new Set(['waiting', 'ci', 'attention'])
export const SUBJECT_MAX = 72
export const squashSubject = (pr) => squashMessage({ number: pr.number, title: pr.title, description: pr.body }).subject
export function longSubject(pr) {
  const subject = squashSubject(pr)
  const length = [...subject].length
  return length > SUBJECT_MAX ? { subject, length } : null
}
export const longSubjectText = (long) => `the squash subject "${long.subject}" is ${long.length} characters, over ${SUBJECT_MAX}. Shorten the title.`
export const SUBJECT_HOLD_MS = 6 * 3_600_000
export const holdsApp = (item, now) => item.state === 'attention' && item.reason?.kind === 'subject' && now - Date.parse(item.attentionAt ?? '') < SUBJECT_HOLD_MS
const subjectAttention = (n, { subject, length }) =>
  attention(
    'subject',
    `${n}: the squash subject "${subject}" is ${length} characters, over ${SUBJECT_MAX}. Shorten the PR title; the queue carries on by itself (the board app keeps polling it for ${SUBJECT_HOLD_MS / 3_600_000} hours, and a watch command run again does too).`,
  )
export const POLL_MS = { waiting: 15_000, ci: 90_000, acted: 60_000, attention: 120_000, error: 60_000 }
const NO_CI_MS = 15 * 60_000
export const FULL_START_MS = 15 * 60_000
const MISSING_MS = 20 * 60_000
const UNCLEAN_MS = 30 * 60_000
export const ERROR_LIMIT = 3
export const OUTAGE_LIMIT = 6
const MAX_EVENTS = 200
const MAX_DONE = 40
const OK_CONCLUSIONS = new Set(['success', 'neutral', 'skipped'])
const MERGEABLE_STATES = new Set(['CLEAN'])

export const emptyQueue = () => ({ version: 1, seq: 0, acksFrom: 0, pause: null, items: [], events: [], batches: [], batchSeq: 0, batchOff: null })
export const BATCH_ACTIVE = new Set(['building', 'ci', 'landing'])

export function normalize(q) {
  const base = emptyQueue()
  if (!q || typeof q !== 'object') return base
  const batches = Array.isArray(q.batches) ? q.batches.filter((b) => b && Number.isInteger(b.id) && namesRepo(b.repo) && Array.isArray(b.members)).map((b) => ({ steps: [], cancelled: [], reruns: {}, landed: 0, ...b })) : []
  const running = new Set(batches.filter((b) => BATCH_ACTIVE.has(b.state)).map((b) => b.id))
  return {
    ...base,
    ...q,
    seq: Number.isFinite(q.seq) ? q.seq : 0,
    acksFrom: Number.isInteger(q.acksFrom) ? q.acksFrom : Number.isFinite(q.seq) ? q.seq : 0,
    batchSeq: Number.isInteger(q.batchSeq) ? q.batchSeq : Math.max(0, ...batches.map((b) => b.id)),
    batches,
    items: Array.isArray(q.items)
      ? q.items
          .filter((i) => i && Number.isInteger(i.pr) && namesRepo(i.repo))
          .map((i) => {
            const it = {
              ...i,
              lowers: Array.isArray(i.lowers) ? i.lowers.filter(Number.isInteger) : [],
              reruns: i.reruns && typeof i.reruns === 'object' ? i.reruns : {},
              queueCancelled: Array.isArray(i.queueCancelled) ? i.queueCancelled.filter((c) => c && Number.isInteger(c.run)) : [],
            }
            if (it.batch != null && !running.has(it.batch)) delete it.batch
            return it
          })
      : [],
    events: Array.isArray(q.events) ? q.events : [],
  }
}

export const queueOrder = (a, b) => (a.front ? 0 : 1) - (b.front ? 0 : 1) || String(a.front ?? a.queuedAt).localeCompare(String(b.front ?? b.queuedAt))

export const itemKey = (item) => numberKey(item.repo, item.pr)
export const findItem = (q, repo, pr) => q.items.find((i) => itemKey(i) === numberKey(repo, pr) && ACTIVE.has(i.state)) ?? null
const refIn = (defaultRepo) => (repo, n) => (sameRepo(repo, defaultRepo) ? `#${n}` : `${repo}#${n}`)

export function pushEvent(q, item, { kind, text, notify = false, at, data = null, to: addressed = null }) {
  q.seq += 1
  const owner = addressed ? null : (item.owner ?? null)
  const address = addressed ?? item.notice
  const to = notify && address ? { to: address } : {}
  q.events.push({ seq: q.seq, at, repo: item.repo, pr: item.pr, owner, kind, notify, text, ...(data ?? {}), ...to })
  if (q.events.length > MAX_EVENTS) q.events.splice(0, q.events.length - MAX_EVENTS)
  return q.seq
}

export function enqueue(q, { repo, pr, lowers = [], owner = null, author = null, notice = null, deleteBranch = true, title = null, at }, ref = refIn(repo)) {
  const mine = findItem(q, repo, pr)
  for (const other of q.items.filter((i) => ACTIVE.has(i.state) && i !== mine && sameRepo(i.repo, repo))) {
    if (other.lowers.includes(pr)) return { error: `${ref(repo, pr)} is already queued under ${ref(other.repo, other.pr)}.` }
    const both = lowers.filter((l) => l === other.pr || other.lowers.includes(l))
    if (both.length) return { error: `${both.map((n) => ref(repo, n)).join(', ')} ${both.length === 1 ? 'is' : 'are'} already queued with ${ref(other.repo, other.pr)}.` }
  }
  if (mine) {
    Object.assign(mine, {
      lowers,
      owner: owner ?? mine.owner,
      author: author ?? mine.author ?? null,
      notice: notice ?? mine.notice ?? null,
      deleteBranch,
      state: 'waiting',
      reason: null,
      noticeKey: null,
      noCiSince: null,
      missingSince: null,
      uncleanSince: null,
      stall: null,
      errors: 0,
      updatedAt: at,
      nextAt: at,
    })
    if (mine.conflict) {
      mine.conflict = { ...mine.conflict, outcome: 'again', reason: null }
      mine.front = mine.front ?? at
    }
    delete mine.batch
    delete mine.batchless
    delete mine.alone
    delete mine.moved
    pushEvent(q, mine, { kind: 'queued', text: `${ref(repo, pr)} queued again${lowers.length ? ` with ${lowers.map((n) => ref(repo, n)).join(', ')}` : ''}.`, at })
    return { item: mine, replaced: true }
  }
  const item = {
    repo,
    pr,
    lowers,
    owner,
    author,
    notice,
    deleteBranch,
    title,
    state: 'waiting',
    queuedAt: at,
    updatedAt: at,
    nextAt: at,
    head: null,
    reason: null,
    noticeKey: null,
    noCiSince: null,
    reruns: {},
    required: null,
    lastError: null,
  }
  q.items.push(item)
  pushEvent(q, item, { kind: 'queued', text: `${ref(repo, pr)} queued${lowers.length ? ` with ${lowers.map((n) => ref(repo, n)).join(', ')}` : ''}.`, at })
  const done = q.items.filter((i) => !ACTIVE.has(i.state))
  if (done.length > MAX_DONE) {
    const drop = new Set(done.sort((a, b) => String(a.updatedAt).localeCompare(String(b.updatedAt))).slice(0, done.length - MAX_DONE))
    q.items = q.items.filter((i) => !drop.has(i))
  }
  return { item, replaced: false }
}

export function dequeue(q, { repo, pr, at }, ref = refIn(repo)) {
  const item = findItem(q, repo, pr)
  if (!item) return null
  q.items = q.items.filter((i) => i !== item)
  pushEvent(q, item, { kind: 'removed', text: `${ref(repo, pr)} taken out of the queue.`, at })
  return item
}

export function dueItem(q, now) {
  return q.items.filter((i) => ACTIVE.has(i.state) && i.batch == null && Date.parse(i.nextAt ?? 0) <= now).sort((a, b) => Date.parse(a.nextAt ?? 0) - Date.parse(b.nextAt ?? 0))[0] ?? null
}

const attention = (kind, text, extra = {}) => ({ state: 'attention', reason: { kind, text, ...extra } })

export function decideBefore({ item, permissions, pr, defaultBranch, ref }) {
  const n = ref(item.repo, item.pr)
  if (!canMerge(permissions)) return attention('permission', `${NO_PERMISSION.reason} The queue merges nothing for this account; unqueue ${n}.`)
  if (pr.state === 'MERGED') return { state: 'merged', landed: pr.baseRefName === defaultBranch }
  if (pr.state !== 'OPEN') return { state: 'closed' }
  if (pr.isDraft && !item.auto) return attention('draft', `${n} is a draft, and the queue never merges a draft. Mark it ready for review; the queue carries on by itself.`)
  if (pr.mergeStateStatus === 'DIRTY' || pr.mergeable === 'CONFLICTING')
    return attention(
      'dirty',
      `${n} conflicts with ${pr.baseRefName} (GitHub: DIRTY) at ${short(pr.headRefOid)}. Rebase it onto ${pr.baseRefName} and push (rebase_stack if the PR under it merged); the queue takes the new head by itself.`,
    )
  return null
}

export function cannotMergeBase(pr, defaultBranch) {
  if (pr.isCrossRepository) return `It is a fork's branch, which the queue does not push to.`
  if (pr.baseRefName !== defaultBranch) return `It is based on ${pr.baseRefName}, not ${defaultBranch}, so the queue leaves it to its stack (rebase_stack, once the PR under it has merged).`
  return null
}

function conflictInstruction({ base, branch, files }) {
  return `Merge ${base} into ${branch} and push again; conflicted files: ${files.length ? files.join(', ') : 'not known (GitHub says it conflicts)'}.`
}

export function authorRoute(item, opened = null) {
  const opener = opened?.notice ?? null
  if (opener && item.notice && opener === item.notice) return { route: 'self', to: item.notice }
  if (opener) return { route: 'direct', to: opener }
  if (item.author && item.author === item.owner) return { route: 'self', to: item.notice ?? null }
  return { route: 'relay', to: null }
}

export function handoffReason({ item, pr, files = [], why, ref, instruction = null, route = 'relay' }) {
  const n = ref(item.repo, item.pr)
  const branch = pr.headRefName
  const text = instruction ?? conflictInstruction({ base: pr.baseRefName, branch, files })
  const author = item.author ?? null
  const where = files.length ? ` in ${files.length > 8 ? `${files.slice(0, 8).join(', ')} and ${files.length - 8} more` : files.join(', ')}` : ''
  const named = author ? ` (queue_merge named ${author} as its author)` : ''
  const to =
    route === 'self'
      ? `${n} is your own pull request${author && author === item.owner ? ` (author session: ${author})` : named}: fix it in this session: "${text}"`
      : route === 'direct'
        ? `Author session: the session that opened it${named}. The queue is posting this into it itself, so relay it only if it does not answer: "${text}"`
        : author
          ? `Author session: ${author}. Relay this to it (it has not called this app, so the queue has no address to post to): "${text}"`
          : `No author session is recorded for ${n} (queue_merge author). Start a session on its branch ${branch} with this instruction: "${text}"`
  const who = route === 'direct' ? 'the session that opened it' : route === 'self' ? (item.owner ?? author ?? 'the queuing session') : author
  return {
    state: 'attention',
    reason: { kind: 'conflict', text: `${n} conflicts with ${pr.baseRefName} at ${short(pr.headRefOid)}${where}. ${why} ${to} The queue takes the new head by itself, at the front of the queue.`, files, relay: { to: who, branch, text, route } },
  }
}

export const prePrAsk = (n, head) => `Run pre_pr with pr ${n}: it runs pnpm pre-pr on ${short(head)} and posts the pre-pr status.`

export function prePrMissing({ n, head, accepted, base }) {
  const since = accepted ? ` since ${short(accepted)}` : ''
  return attention('pre-pr', `${n}'s head moved${since} to ${short(head)}, which has no pre-pr status: new commits, or a rebase onto ${base} (the queue cannot tell them apart, so a rebase needs it too). ${prePrAsk(n, head)} The queue carries on by itself once it is there.`)
}

export function resetFor(item, head) {
  if (item.head === head) return {}
  return { head, reruns: {}, failures: {}, queueCancelled: [], noCiSince: null, missingSince: null, uncleanSince: null, required: null, fullDispatch: null }
}

export function decideRun({ subject, head, checks, runs = [], failures = {}, now, n }) {
  const at = new Date(now).toISOString()
  const reruns = subject.head === head ? (subject.reruns ?? {}) : {}
  const verdict = checks.verdict
  const failedJobs = checks.rows.filter(unpassedRow)
  const firstJob = failedJobs[0] ? { name: failedJobs[0].name, id: failedJobs[0].check?.jobId ?? null } : null
  const jobText = (j) => (j ? `"${j.name}"${j.id ? ` (job ${j.id})` : ''}` : 'a required check')

  if (endedUnpassed(verdict)) {
    if (runs.some((r) => r.status !== 'completed')) return { state: 'ci' }
    const bad = runs.find((r) => !OK_CONCLUSIONS.has(r.conclusion))
    if (!bad)
      return attention(verdict, `${n}: required check ${jobText(firstJob)} ${verdict === 'failing' ? 'failed' : 'was cancelled'} at ${short(head)}, outside a run the queue can rerun. Look with ci_status; fix and push, and the queue takes the new head.`, { job: firstJob })
    const why = runFailure(bad, failures, failedJobs)
    const job = why.job ?? firstJob
    const cause = CAUSE_TEXT[why.cause] ?? why.cause
    const ours = (subject.head === head ? (subject.queueCancelled ?? []) : []).some((c) => c.run === bad.id && c.attempt === (bad.attempt ?? 1))
    const kind = bad.conclusion !== 'cancelled' ? 'failed' : ours ? 'queue' : 'cancelled'
    const limited = why.cause === 'timeout'
    const inStep = why.step && limited ? ` in step "${why.step}"` : ''
    const done = reruns[kind]
    if (done?.error && done.run === bad.id && bad.attempt <= done.attempt) return rerunRefused(n, bad.id, done.error)
    if (done && done.run === bad.id && bad.attempt <= done.attempt) {
      if (now - Date.parse(done.at) > RERUN_STUCK_MS) return attention('rerun-stuck', `${n}: the rerun of run ${bad.id} asked for at ${done.at.slice(11, 16)} UTC has not started. Look at the run on GitHub, or push again.`)
      return { state: 'ci' }
    }
    if (why.real)
      return attention(
        'failed',
        `${n}: ${jobText(job)} failed at ${short(head)} with ${cause}${why.step ? ` (step "${why.step}")` : ''}${kind !== 'failed' ? `, and CI cancelled the rest of run ${bad.id} (fail fast)` : ''}. The queue reruns only infrastructure failures. Read it with read_failed_job${job?.id ? ` (job ${job.id})` : ''} or ci_status; fix and push, and the queue takes the new head.`,
        { job },
      )
    if (!done || kind === 'queue') {
      const failedOnly = kind === 'failed'
      return {
        state: 'ci',
        action: { type: 'rerun', runId: bad.id, failedOnly, kind },
        patch: { reruns: { ...reruns, [kind]: { run: bad.id, attempt: bad.attempt, at } } },
        event: `${n}: run ${bad.id} ${kind === 'queue' ? 'was cancelled by the merge queue for a batch; rerunning it' : kind === 'cancelled' ? `was cancelled (${cause}${why.job ? `: ${jobText(why.job)}` : ''}${inStep}); rerunning it once` : `failed (${jobText(job)}: ${cause}); rerunning its failed jobs once`} for ${short(head)}.`,
      }
    }
    if (kind === 'cancelled')
      return limited
        ? attention('timeout', `${n}: ${jobText(why.job)} hit its time limit again at ${short(head)}${inStep}, after one rerun (${why.inSetup ? 'a step that sets the job up: the runner or a package source was slow' : 'a step that does the work: a hang or a slow suite'}). Read it with read_failed_job${why.job?.id ? ` (job ${why.job.id})` : ''}, then fix or push again.`, { job: why.job })
        : attention('cancelled', `${n}: CI run ${bad.id} was cancelled again after one rerun at ${short(head)} (${cause}). Look at why on GitHub (a newer run, a timeout), then push again or rerun it yourself.`)
    return attention(
      'failed',
      `${n}: required check ${jobText(job)} failed twice at ${short(head)} (once more after rerunning the failed jobs; this time ${cause}${inStep}). Read it with read_failed_job${job?.id ? ` (job ${job.id})` : ''} or ci_status; fix and push, and the queue takes the new head.`,
      { job },
    )
  }

  if (verdict === 'none' || verdict === 'pending') {
    if (verdict === 'none' && !runs.length) {
      const since = subject.head === head && subject.noCiSince ? subject.noCiSince : at
      if (now - Date.parse(since) > NO_CI_MS)
        return attention('no-ci', `${n}: no CI run has started on ${short(head)} in ${Math.round(NO_CI_MS / 60_000)} minutes. Push again, or start the build on GitHub; the queue carries on once checks report.`)
      return { state: 'ci', patch: { noCiSince: since } }
    }
    const missing = checks.rows.filter((r) => r.state === 'missing')
    const ended = new Set(runs.filter((r) => r.status === 'completed' && r.suite).map((r) => r.suite))
    const pending = checks.rows.filter((r) => r.state === 'pending')
    const stuck = pending.filter((r) => ended.has(r.check?.suiteId))
    const running = runs.some((r) => r.status !== 'completed') || pending.length > stuck.length
    if ((!missing.length && !stuck.length) || running) return { state: 'ci', patch: { noCiSince: null, missingSince: null } }
    const since = subject.head === head && subject.missingSince ? subject.missingSince : at
    if (now - Date.parse(since) > MISSING_MS) {
      const names = (rows) => rows.map((r) => `"${r.name}"`).join(', ')
      const said = [
        missing.length && `required check${missing.length === 1 ? '' : 's'} ${names(missing)} never reported on ${short(head)}, and nothing else is running (a renamed job, or a workflow its paths filter skipped). Fix the workflow or the required set, then push.`,
        stuck.length && `required check${stuck.length === 1 ? '' : 's'} ${names(stuck)} still ${stuck.length === 1 ? 'reads' : 'read'} pending on ${short(head)} though ${stuck.length === 1 ? 'its run' : 'their runs'} finished: GitHub's record of it never ended.${subject.steps ? '' : ' Rerun that job on GitHub, or push again.'}`,
      ].filter(Boolean)
      return attention('missing-check', `${n}: ${said.join(' And ')}`)
    }
    return { state: 'ci', patch: { noCiSince: null, missingSince: since } }
  }

  if (verdict !== 'green') return attention('internal', `${n}: unknown CI verdict ${verdict}.`)
  return { state: 'green' }
}

function runFailure(run, failures, failedJobs) {
  const f = failures?.[run.id]
  if (f && (f.attempt ?? 1) === (run.attempt ?? 1)) return f
  const job = (r) => (r ? { name: r.name, id: r.check?.jobId ?? null } : null)
  const failed = failedJobs.find((r) => r.check?.conclusion === 'failure')
  if (run.conclusion === 'cancelled') return failed ? { real: true, cause: 'test', job: job(failed) } : { real: false, cause: 'cancelled', job: null }
  return { real: true, cause: 'test', job: job(failed ?? failedJobs[0]) }
}

const DECIDED_ONCE_MERGEABLE = new Set(['behind', 'blocked', 'full-tier'])

export function decideCi({ item, pr, checks, runs = [], failures = {}, defaultBranch, lowerBranches = [], supersededOnly = false, now, ref, fullTier = null, canBatch = false, landTier = 'full' }) {
  const n = ref(item.repo, item.pr)
  const head = pr.headRefOid
  const at = new Date(now).toISOString()
  if (item.alone?.head === head && item.alone.reason) return { state: 'attention', reason: item.alone.reason }
  const long = longSubject(pr)
  if (long) return subjectAttention(n, long)
  if (item.auto) {
    if (!canBatch) return attention('batch', `${n} was handed over with integrate, which lands only through a batch (the quick tier on ${defaultBranch}), and the queue cannot batch it (batches are off, or two tiers of CI are not set). Take it out (unqueue), mark it ready and land it with queue_merge.`)
    const alone = item.alone?.head === head ? item.alone : null
    if (alone) return attention('full-tier', `${n}'s batch of one ${ranBatch(alone)}ended without landing it: ${alone.text} Fix it and push (the queue takes the new head), or queue it again with integrate.`)
    return { state: 'ci', quick: true, patch: { noCiSince: null, missingSince: null } }
  }
  if (quickGreen(checks, runs, fullTier)) {
    const alone = endedAlone(item, head, `${n} passed the quick tier of CI, and ${landsFrom(landTier)}`)
    if (alone) return alone
    if (!canBatch) {
      const why = noBatchWhy(pr)
      if (!pr.isCrossRepository) {
        const sent = item.fullDispatch?.head === head ? item.fullDispatch : null
        if (!sent)
          return {
            state: 'ci',
            action: { type: 'dispatch-full', branch: pr.headRefName },
            patch: { noCiSince: null, missingSince: null, fullDispatch: { head, at } },
            event: `${n}: its quick tier passed and the queue cannot batch it (${why}); started the full tier on ${pr.headRefName}.`,
          }
        if (sent.refused) return attention('full-tier', `${quickTierReason(n, pr.headRefName)} GitHub refused to start the full tier on ${pr.headRefName}: ${sent.refused}`)
        if (now - Date.parse(sent.at) <= FULL_START_MS) return { state: 'ci', patch: { noCiSince: null, missingSince: null } }
        return attention('full-tier', `${quickTierReason(n, pr.headRefName)} The queue started the full tier on ${pr.headRefName} at ${sent.at.slice(11, 16)} UTC, and no full run has reported on ${short(head)} in ${Math.round(FULL_START_MS / 60_000)} minutes (a run queued behind others may still be coming: look at the runs of the build workflow on the branch before starting another).`)
      }
      return attention('full-tier', `${quickTierReason(n, pr.headRefName)} The queue cannot batch it (${why}), and lands it once its own full run is green on a head that contains the newest ${defaultBranch}.`)
    }
    return { state: 'ci', quick: true, patch: { noCiSince: null, missingSince: null } }
  }
  const run = decideRun({ subject: item, head, checks, runs, failures, now, n })
  if (run.state !== 'green') return run
  if (ranTier(checks, fullTier) !== 'full') return { state: 'ci', patch: { noCiSince: null, missingSince: null } }

  if (pr.baseRefName !== defaultBranch) {
    if (lowerBranches.includes(pr.baseRefName)) return { state: 'waiting', action: { type: 'retarget', base: defaultBranch }, event: `${n}: green; moved its base from ${pr.baseRefName} to ${defaultBranch} to land the stack through it.` }
    return attention(
      'base',
      `${n} is based on ${pr.baseRefName}, not ${defaultBranch}, and no PR queued under it has that branch. Queue it again with the PRs under it as lowers, or rebase it onto ${defaultBranch}.`,
    )
  }
  if (pr.mergeStateStatus === 'BEHIND') return attention('behind', `${n} is behind ${defaultBranch}, and GitHub requires it up to date. Rebase it onto ${defaultBranch} and push.`)
  if (pr.mergeStateStatus === 'BLOCKED') return attention('blocked', `${n} is green, but GitHub blocks merging it (a required review or rule). Look at the PR on GitHub.`)
  const clean = MERGEABLE_STATES.has(pr.mergeStateStatus) || (pr.mergeStateStatus === 'UNSTABLE' && supersededOnly)
  if (pr.mergeable !== 'MERGEABLE' || !clean) {
    const since = item.head === head && item.uncleanSince ? item.uncleanSince : at
    if (now - Date.parse(since) > UNCLEAN_MS)
      return attention(
        'not-clean',
        `${n} is green, but GitHub has said ${pr.mergeStateStatus ?? 'nothing'} (not CLEAN) for ${Math.round(UNCLEAN_MS / 60_000)} minutes, and the queue merges only CLEAN (or UNSTABLE from a cancelled duplicate or an older run of CI on this head, which this is not). UNSTABLE: a check that did not pass, outside the required set or from another run; rerun or fix it.`,
      )
    if (pr.mergeStateStatus === 'UNKNOWN' && DECIDED_ONCE_MERGEABLE.has(item.reason?.kind) && item.noticeKey === noticeKey(item.reason, head)) return { state: 'attention', reason: item.reason, patch: { uncleanSince: since } }
    return { state: 'waiting', patch: { uncleanSince: since } }
  }
  return { state: 'ci', action: { type: 'merge' }, patch: { uncleanSince: null, missingSince: null } }
}

const noBatchWhy = (pr) => (pr.isCrossRepository ? "a fork's pull request" : 'batches are off')

function endedAlone(item, head, passed) {
  const alone = item.alone?.head === head ? item.alone : null
  return alone && attention('full-tier', `${passed}, but its batch of one ${ranBatch(alone)}ended without landing it: ${alone.text} Fix it and push (the queue takes the new head), or queue it again to try once more.`)
}

export function decideBehind({ item, pr, defaultBranch, canBatch, ref }) {
  const passed = `${ref(item.repo, item.pr)} passed its own full run at ${short(pr.headRefOid)}, which does not contain the newest ${defaultBranch}`
  if (canBatch) return endedAlone(item, pr.headRefOid, `${passed}, so it lands only through a batch`) ?? { state: 'ci', quick: true }
  return attention('behind', `${passed}, so nothing has tested the two together, and the queue cannot batch it (${noBatchWhy(pr)}). Rebase it onto ${defaultBranch} and push; the queue lands it once its full run is green on that head.`)
}

export const landsFrom = (landTier) => (landTier === 'quick' ? "lands from its batch's run (the fast tier: the checks the batch's files can affect)" : 'lands only from a full run')
const ranBatch = (alone) => (alone?.tier ? `ran the ${alone.tier === 'full' ? 'full' : 'fast'} tier and ` : '')

const FAILED_RUN = new Set(['failure', 'timed_out', 'startup_failure', 'action_required'])

export function lowerFailureCounts(run, provedAt) {
  if (!run || run.status !== 'completed' || !FAILED_RUN.has(run.conclusion)) return false
  if (!provedAt || !run.createdAt) return true
  return Date.parse(run.createdAt) >= Date.parse(provedAt)
}

export function quickLanded(checks, runs, fullTier, quickChecks = []) {
  if (!quickChecks?.length) return false
  if (!quickGreen(checks, runs, fullTier) || ranTier(checks, fullTier) !== 'quick') return false
  return runs.every((r) => OK_CONCLUSIONS.has(r.conclusion)) && quickChecksPassed(checks, quickChecks)
}

export function quickChecksPassed(checks, quickChecks) {
  const all = [...checks.rows, ...(checks.others ?? [])]
  const succeeded = (r) => !!r.check && (r.check.kind === 'status' ? r.check.state === 'success' : r.check.status === 'completed' && r.check.conclusion === 'success')
  return quickChecks.every((pattern) => {
    const named = all.filter((r) => onFlakyList(r.name, [pattern]))
    return named.length > 0 && named.every(succeeded)
  })
}

export function quickGreen(checks, runs, fullTier) {
  if (!fullTier || ranTier(checks, fullTier) === 'full') return false
  if (!runs?.length || runs.some((r) => r.status !== 'completed')) return false
  return checks.verdict !== 'none' && !checks.rows.some((r) => unpassedRow(r) || r.state === 'pending')
}

export function supersededSuites(runs, checks = []) {
  const key = (r) => r.workflow_id ?? r.path ?? r.name ?? 'ci'
  const out = new Set()
  const byWorkflow = new Map()
  for (const r of runs ?? []) byWorkflow.set(key(r), [...(byWorkflow.get(key(r)) ?? []), r])
  for (const list of byWorkflow.values()) {
    const ok = list.filter((r) => r.status === 'completed' && OK_CONCLUSIONS.has(r.conclusion))
    if (!ok.length) continue
    const newest = ok.map((r) => String(r.created_at ?? '')).sort().at(-1)
    for (const r of list)
      if (!ok.includes(r) && r.check_suite_id != null && r.status === 'completed' && (r.conclusion === 'cancelled' || String(r.created_at ?? '') < newest)) out.add(r.check_suite_id)
  }
  for (const suite of twinPassedSuites(runs, checks)) out.add(suite)
  return out
}

export function twinPassedSuites(runs, checks = []) {
  const key = (r) => r.workflow_id ?? r.path ?? r.name ?? 'ci'
  const workflowOf = new Map((runs ?? []).filter((r) => r.check_suite_id != null && r.status === 'completed').map((r) => [r.check_suite_id, key(r)]))
  const passed = (c) => c.kind !== 'status' && c.status === 'completed' && OK_CONCLUSIONS.has(c.conclusion)
  const succeeded = (c) => c.kind !== 'status' && c.status === 'completed' && c.conclusion === 'success'
  const out = new Set()
  for (const [suite, workflow] of workflowOf) {
    const mine = checks.filter((c) => c.kind !== 'status' && c.suiteId === suite)
    const bad = mine.filter((c) => !passed(c))
    if (!bad.length) continue
    const twinPassed = (c) => checks.some((t) => t.suiteId !== suite && workflowOf.get(t.suiteId) === workflow && t.name === c.name && succeeded(t))
    if (bad.every(twinPassed)) out.add(suite)
  }
  return out
}

export function onlySupersededFailures(checks, runs) {
  const moot = supersededSuites(runs, checks)
  return checks.every((c) =>
    c.kind === 'status' ? c.state === 'success' : (c.status === 'completed' && OK_CONCLUSIONS.has(c.conclusion)) || moot.has(c.suiteId),
  )
}

export function rerunRefused(n, runId, error) {
  return attention('rerun-refused', `${n}: GitHub refused to rerun run ${runId}: ${error}. Rerun it yourself, or push again; the queue takes the new head.`)
}

export function errorReason(n, count, message) {
  return { kind: 'error', text: `${n} could not be read or acted on ${count} times in a row: ${message} Look at it on GitHub; unqueue it if it is gone.` }
}

export const noticeKey = (reason, head) => `${reason.kind}:${head ?? ''}:${reason.job?.id ?? reason.job?.name ?? ''}`

export function watchState(q, { owner = null, after }) {
  const mine = (x) => !owner || x.owner === owner
  const news = q.events.filter((e) => e.seq > after && e.notify && !isAcked(e) && mine(e))
  const left = q.items.filter((i) => ACTIVE.has(i.state) && mine(i))
  const owned = new Set(q.items.filter(mine).map((i) => i.pr))
  const batchPending = (q.batches ?? []).some((b) => BATCH_ACTIVE.has(b.state) && b.members.some((m) => !owner || owned.has(m.pr)))
  const done = left.length ? news.length > 0 : !batchPending
  return { news, left, batchPending, done }
}

export function attentionText(item, reason, ref = refIn(item.repo)) {
  const title = item.title ? ` (${item.title})` : ''
  return `Merge queue: ${ref(item.repo, item.pr)}${title} needs attention: ${reason.kind}. ${reason.text} Or take it out with unqueue.`
}

export function itemLine(item, ref = refIn(item.repo)) {
  const stack = item.lowers?.length ? ` (stack over ${item.lowers.map((l) => ref(item.repo, l)).join(', ')})` : ''
  const title = `${item.title ? ` ${item.title}` : ''}${item.auto ? ' (integrated)' : ''}`
  const what =
    item.state === 'attention'
      ? `needs attention: ${item.reason?.kind ?? '?'} — ${item.reason?.text ?? ''}`
      : item.state === 'ci' && item.batch != null
        ? `CI in batch ${item.batch}${item.head ? ` at ${short(item.head)}` : ''}`
        : item.state === 'ci' && item.ci?.verdict === 'quick' && item.ci.head === item.head
          ? `its own CI passed at ${short(item.head)}; waiting for a batch to test it on the newest main and land it`
        : item.state === 'ci'
          ? `CI${item.head ? ` at ${short(item.head)}` : ''}${item.lastError ? `; last poll failed: ${item.lastError}` : ''}`
        : item.state === 'waiting'
          ? `waiting${item.lastError ? `; last poll failed: ${item.lastError}` : ''}`
          : item.state === 'merged'
            ? `merged${item.commit ? ` as ${short(item.commit)}` : ''}`
            : 'closed without merging'
  return `${ref(item.repo, item.pr)}${title}${stack} — ${what}`
}
