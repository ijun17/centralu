import { activeBatch } from './batch.mjs'
import { authorRoute, findItem, pushEvent } from './queue.mjs'
import { short } from './util.mjs'

export const STALL_MS = 45 * 60_000

export const ciSeen = (checks, runs) => ({
  runs: runs.map((r) => ({ id: r.id, status: r.status })),
  pending: checks.rows.filter((r) => r.state === 'pending' || r.state === 'missing').map((r) => r.name),
})

const runsKey = (ci) => (ci?.runs ?? []).map((r) => `${r.id}:${r.status}`).join(',')
const batchKey = (b) => [b.state, b.head ?? '', runsKey(b.ci), b.landed ?? 0].join('|')
const itemKey = (i, b) => [i.state, i.head ?? '', i.ci?.head === i.head ? runsKey(i.ci) : '', b ? batchKey(b) : ''].join('|')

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

const standing = (w) => `${w.state === 'ci' ? 'in CI' : w.state}${w.head ? ` at ${short(w.head)}` : ''}`

const checksPassed = (ci) => !!ci && ci.runs.length > 0 && ci.runs.every((r) => r.status === 'completed') && !ci.pending?.length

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
    if (!tellable || w.errors > 0 || w.outages > 0 || w.stall.told) return false
    if (Date.parse(w.updatedAt ?? 0) - Date.parse(w.stall.since) < STALL_MS) return false
    w.stall.told = at
    changed = true
    return true
  }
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
      if (it.stall) {
        it.stall = null
        changed = true
      }
      continue
    }
    if (!due(it, itemKey(it, b), !b)) continue
    const ci = it.ci?.head === it.head ? it.ci : null
    const head = `Merge queue: ${ref(it.repo, it.pr)} has made no progress for ${minutes(now, it.stall.since)} minutes (${standing(it)})`
    const text = checksPassed(ci)
      ? `${head}: its checks passed; it waits for a batch. The queue keeps waiting and changes nothing.`
      : `${head}: ${waitsOn(ci)}. The queue keeps waiting and changes nothing; look at the run on GitHub (ci_status), or push again.`
    tell(it, text, new Set())
  }
  return changed
}
