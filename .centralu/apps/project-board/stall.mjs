// No progress (#2764): an item or the running batch whose state, head and run have not changed for STALL_MS is
// news to its sessions, once per stall. The queue changes nothing for it: a run that takes long may still end, and
// what to do (rerun it, push, dequeue) is a session's to decide. Each tick marks when each one last moved (`stall`):
// a change of its key starts the clock over and a new stall can be told; a write happens only then or when one is told.

import { activeBatch } from './batch.mjs'
import { authorRoute, findItem, pushEvent } from './queue.mjs'
import { short } from './util.mjs'

/**
 * Longer than any CI run the queue waits on, so a slow run is no stall: build.yml's first attempts from 2026-11-17 to
 * 2026-12-10 (1,000 runs) took at most 39 minutes from created to completed, runner wait included (a full tier on main;
 * batches at most 27, pull requests at most 22), plus a poll while CI runs (90 s, queue.mjs POLL_MS) and a margin.
 */
export const STALL_MS = 45 * 60_000

/** What CI showed on the last read: the runs (id and status) and the required checks not reported or not finished */
export const ciSeen = (checks, runs) => ({
  runs: runs.map((r) => ({ id: r.id, status: r.status })),
  pending: checks.rows.filter((r) => r.state === 'pending' || r.state === 'missing').map((r) => r.name),
})

const runsKey = (ci) => (ci?.runs ?? []).map((r) => `${r.id}:${r.status}`).join(',')
const batchKey = (b) => [b.state, b.head ?? '', runsKey(b.ci), b.landed ?? 0].join('|')
// A batch that moves is the queue moving: an item waiting beside it starts its clock over with it
const itemKey = (i, b) => [i.state, i.head ?? '', i.ci?.head === i.head ? runsKey(i.ci) : '', b ? batchKey(b) : ''].join('|')

/** What one waits on, in words: its runs and the checks still pending */
function waitsOn(ci) {
  const runs = (ci?.runs ?? []).map((r) => `run ${r.id} (${r.status})`)
  return [
    runs.length ? `it waits on ${runs.join(', ')}` : 'no CI run was read for it',
    ci?.pending?.length ? `required checks not finished: ${ci.pending.map((n) => `"${n}"`).join(', ')}` : null,
  ]
    .filter(Boolean)
    .join('; ')
}

const minutes = (now, since) => Math.round((now - Date.parse(since)) / 60_000)

/** Where it stands, in words (owner 2026-12-12, #2764): `in CI at <sha>`, `waiting at <sha>` */
const standing = (w) => `${w.state === 'ci' ? 'in CI' : w.state}${w.head ? ` at ${short(w.head)}` : ''}`

/** Its own runs all ended and no required check is pending: nothing of its own to look at; it waits for a batch */
const checksPassed = (ci) => !!ci && ci.runs.length > 0 && ci.runs.every((r) => r.status === 'completed') && !ci.pending?.length

/**
 * Brings each watched one's `stall` up to date on `q` (inside updateQueue) and tells the stalls that are due. Watched:
 * the running batch, and each item waiting or in CI outside it (one in attention already waits on a session). An item
 * waits beside a running batch without being told: the batch is the one stuck, and its members' sessions hear it.
 * `openedOf(item)` is openedBy's record for it, read only when one is told. Answers whether `q` changed.
 */
export function watchStalls(q, now, { ref, openedOf = () => null }) {
  const at = new Date(now).toISOString()
  const b = activeBatch(q)
  let changed = false
  const due = (w, key, tellable = true) => {
    if (w.stall?.key !== key) {
      w.stall = { key, since: at }
      changed = true
      return false
    }
    // Failing poll after poll in a way that counts (ERROR_LIMIT, OUTAGE_LIMIT): that count tells, with the error, so not this too
    if (!tellable || w.errors > 0 || w.outages > 0 || w.stall.told) return false
    // Seen unchanged by a read that long after: not a clock that ran while nothing read it (the computer asleep, a pause),
    // when the run may well have ended; the next read tells which
    if (Date.parse(w.updatedAt ?? 0) - Date.parse(w.stall.since) < STALL_MS) return false
    w.stall.told = at
    changed = true
    return true
  }
  // To its queuing session (the item's notice address) and to the session that opened it through open_pr, when that is
  // another; a session `sent` the text already is not sent it again (a batch's members, queued by one session)
  const tell = (item, text, sent) => {
    const where = authorRoute(item, openedOf(item))
    for (const [session, to] of [[item.notice ?? item.owner, null], ...(where.route === 'direct' ? [[where.to, where.to]] : [])]) {
      if (sent.has(session)) continue
      sent.add(session)
      pushEvent(q, item, { kind: 'stall', text, notify: true, at, to })
    }
  }
  if (b && due(b, batchKey(b))) {
    const prs = (b.steps.length ? b.steps : b.members).map((s) => s.pr)
    const text = `Merge queue: batch ${b.branch} (${prs.map((p) => ref(b.repo, p)).join(', ')}) has made no progress for ${minutes(now, b.stall.since)} minutes (${standing(b)}): ${waitsOn(b.ci)}. The queue keeps waiting and changes nothing; look at the run on GitHub (ci_status).`
    const sent = new Set()
    for (const p of prs) {
      const it = findItem(q, b.repo, p)
      if (it) tell(it, text, sent)
    }
  }
  for (const it of q.items) {
    if (!['waiting', 'ci'].includes(it.state) || (b && it.batch === b.id)) {
      // Not watched now (in attention, in the batch, landed): back on its own with the same head and runs, its clock
      // starts over, and a stall told before it left does not silence the next one
      if (it.stall) {
        it.stall = null
        changed = true
      }
      continue
    }
    if (!due(it, itemKey(it, b), !b)) continue
    const ci = it.ci?.head === it.head ? it.ci : null
    const text = checksPassed(ci)
      ? `Merge queue: ${ref(it.repo, it.pr)} has made no progress for ${minutes(now, it.stall.since)} minutes (${standing(it)}): its checks passed; it waits for a batch. The queue keeps waiting and changes nothing.`
      : `Merge queue: ${ref(it.repo, it.pr)} has made no progress for ${minutes(now, it.stall.since)} minutes (${standing(it)}): ${waitsOn(ci)}. The queue keeps waiting and changes nothing; look at the run on GitHub (ci_status), or push again.`
    tell(it, text, new Set())
  }
  return changed
}
