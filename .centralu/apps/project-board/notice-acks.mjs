export const REPOST_MS = Number(process.env.PROJECT_BOARD_QUEUE_REPOST_MS) || 30 * 60_000

const forOwner = (owner) => (e) => Boolean(e.owner) && (!owner || e.owner === owner)

const needsAck = (e) => e.kind === 'attention'

export const isAcked = (e) => Boolean(e.ackedAt) || (!needsAck(e) && e.told === true)

export function unacked(q, owner = null) {
  const from = q.acksFrom ?? 0
  return (q.events ?? []).filter((e) => e.seq > from && e.notify && needsAck(e) && !e.ackedAt && forOwner(owner)(e)).sort((a, b) => a.seq - b.seq)
}

export function watchStart(q, owner = null) {
  const first = unacked(q, owner)[0]
  return first ? first.seq - 1 : q.seq
}

export function acknowledge(q, owner, { seqs = [], upTo = null, at }) {
  let n = 0
  if (typeof owner !== 'string' || !owner.trim()) return n
  for (const e of unacked(q, owner)) {
    if (seqs.includes(e.seq) || (upTo !== null && e.seq <= upTo)) {
      e.ackedAt = at
      n += 1
    }
  }
  return n
}

export function dueReposts(q, now) {
  return unacked(q).filter((e) => e.told === true && e.toldAt && !e.repostedAt && Date.parse(e.toldAt) + REPOST_MS <= now)
}

export function markReposted(q, seq, at, ok = true) {
  const e = (q.events ?? []).find((x) => x.seq === seq)
  if (!e) return
  e.repostedAt = at
  if (!ok) e.reposted = 'failed'
}

export const noticeText = (e) =>
  needsAck(e) && e.owner
    ? `${e.text}\nAck it with the board app's ack tool once handled: ack({ owner: ${JSON.stringify(e.owner)}, seqs: [${e.seq}] }) (merge_queue lists what is unacknowledged).`
    : e.text
