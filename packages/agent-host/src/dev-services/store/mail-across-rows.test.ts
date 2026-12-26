import { expect, it } from 'vitest'
import type Database from 'better-sqlite3'
import { Store } from '../store.js'

const OWN = 'hub-1'
const SINCE = 1_800_000_000_000
const HERE = ['session:hub-1/s', 'session:hub-1/m1', 'session:hub-1/m10', 'session:hub-1/person', 'person', 'centralu', 'app:hub-2/p/a', 'miniapp:hub-1/m1/x']
const ON_HUBS = ['session:hub-2/s', 'session:hub-2/person', 'session:hub-2/m9.s', 'session:hub-10/s', 'session:hub-1-x/s', 'session:hub-1.x/s', 'session:hub-1~/s', 'session:hub-/s', 'session:Z/s', 'session:zz/s']
const ON_MACHINES = ['session:hub-1/m1.s', 'session:hub-1/m1.k9.s', 'session:hub-1/m10.s', 'session:hub-1/m2.s']
const ALL = [...HERE, ...ON_HUBS, ...ON_MACHINES]
const STATES = [
  { settled: null, settledAt: null, releasedAt: null },
  { settled: 'done', settledAt: SINCE - 1, releasedAt: null },
  { settled: 'answered', settledAt: SINCE, releasedAt: null },
  { settled: 'withdrawn', settledAt: SINCE + 1, releasedAt: null },
  { settled: 'done', settledAt: SINCE - 1, releasedAt: SINCE },
]

const EVERY_ROW_READ = `SELECT r.message_id AS messageId, r.recipient, m.sender FROM mail_recipients r JOIN mail m ON m.id = r.message_id
  WHERE ((r.recipient LIKE 'session:%' AND (r.recipient NOT LIKE @own OR r.recipient LIKE @dotted)) OR (m.sender LIKE 'session:%' AND (m.sender NOT LIKE @own OR m.sender LIKE @dotted)))
    AND (r.settled IS NULL OR r.settled_at >= @since OR r.released_at >= @since)
  ORDER BY m.created_at, m.id, r.recipient`

type Row = { messageId: string; recipient: string; sender: string }

function mixedStore() {
  const store = new Store()
  const db = (store as unknown as { db: Database.Database }).db
  const mail = db.prepare(`INSERT INTO mail (id, sender, kind, needs_reply, root_id, depth, urgent, body, facts, created_at) VALUES (@id, @sender, 'message', 1, @id, 0, 0, '', '{}', @at)`)
  const row = db.prepare(`INSERT INTO mail_recipients (message_id, recipient, due_at, settled, settled_at, released_at) VALUES (@id, @recipient, 0, @settled, @settledAt, @releasedAt)`)
  let n = 0
  db.transaction(() => {
    for (const sender of ALL) {
      for (const state of STATES) {
        const id = `hub-1.m_${String(++n).padStart(4, '0')}`
        mail.run({ id, sender, at: SINCE - n })
        for (const recipient of ALL) row.run({ id, recipient, ...state })
      }
    }
  })()
  return { store, everyRowRead: () => db.prepare<unknown[], Row>(EVERY_ROW_READ).all({ own: `session:${OWN}/%`, dotted: `session:${OWN}/%.%`, since: SINCE }) }
}

it.each([
  { linked: ['m1', 'm10', 'm2'] },
  { linked: ['m1', 'm2'] },
  { linked: ['m10'] },
  { linked: [] },
])('reads what a read of every row finds for the other computers, with $linked linked here', ({ linked }) => {
  const { store, everyRowRead } = mixedStore()
  const elsewhere = [...ON_HUBS, ...ON_MACHINES.filter((a) => linked.some((id) => a.startsWith(`session:${OWN}/${id}.`)))]
  const expected = everyRowRead().filter((r) => elsewhere.includes(r.sender) || elsewhere.includes(r.recipient))
  const read = store.mailbox.moves.acrossRows(OWN, linked, SINCE).map(({ messageId, recipient, sender }) => ({ messageId, recipient, sender }))
  expect(expected.length).toBeGreaterThan(1000)
  expect(read).toEqual(expected)
  store.close()
})
