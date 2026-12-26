import { expect, it } from 'vitest'
import { z } from 'zod'
import { MailRowState } from '@cc/protocol'
import { Store } from '../dev-services/store.js'
import { dropUntold, keepUntold, nextUntold, untoldList, type Untold } from './untold.js'

const row = (n: number, readAt: number | null = null) => ({
  messageId: `box.m_${n}`, recipient: 'session:hub/m2.w2', deliveredAt: 1, readAt, settled: null, settledAt: null, answerId: null, releasedAt: null, releasedWhy: null,
})
const rows = (count: number, from = 0) => Array.from({ length: count }, (_, i) => row(from + i))
const rowIds = (waits: readonly Untold[]) => waits.map((w) => ('row' in w ? w.row.messageId : ''))
const move = (from: string, to: string) => ({ computer: 'm1', move: { from, to, ids: ['box.m_1'] } })

function memory() {
  let kept: Untold[] = []
  let writes = 0
  return { read: () => structuredClone(kept), write: (next: readonly Untold[]) => void ((kept = structuredClone([...next])), writes++), get writes() { return writes } }
}

it('keeps 500 receipts for each computer and says how many of the oldest were dropped, and never drops a handoff', () => {
  const list = memory()
  list.write([move('a', 'b')])
  expect(keepUntold(list, 'm1', rows(500))).toBe(0)
  expect(keepUntold(list, 'm2', rows(3))).toBe(0)
  expect(keepUntold(list, 'm1', rows(2, 500))).toBe(2)
  expect(nextUntold(list, 'm1', 1000)).toEqual([move('a', 'b')])
  dropUntold(list, [move('a', 'b')])
  expect(rowIds(nextUntold(list, 'm1', 1000))).toEqual(rows(500, 2).map((r) => r.messageId))
  expect(nextUntold(list, 'm2', 1000)).toHaveLength(3)
})

it('writes nothing when told the same again, and keeps a state that came while an older one was passed on', () => {
  const list = memory()
  keepUntold(list, 'm1', [row(1), row(2)])
  keepUntold(list, 'm1', [row(1), row(2)])
  expect(list.writes).toBe(1)
  const passing = nextUntold(list, 'm1', 1000)
  keepUntold(list, 'm1', [row(1, 5)])
  dropUntold(list, passing)
  expect(nextUntold(list, 'm1', 1000)).toEqual([{ computer: 'm1', row: row(1, 5) }])
})

it('keeps what two senders tell of the same mail and recipient apart', () => {
  const list = memory()
  const told = ['session:hub/m1.w1', 'session:hub/m3.w3'].map((sender) => ({ ...row(1), sender }))
  for (const one of told) keepUntold(list, 'm2', [one])
  expect(nextUntold(list, 'm2', 1000)).toEqual(told.map((r) => ({ computer: 'm2', row: r })))
})

it('drops a handoff once, also when the same one happened again after it', () => {
  const list = memory()
  list.write([move('a', 'b'), move('b', 'a'), move('a', 'b')])
  dropUntold(list, nextUntold(list, 'm1', 1000))
  expect(list.read()).toEqual([move('b', 'a'), move('a', 'b')])
})

it('an older build that reads only receipts keeps the handoffs, in their order, while it adds and drops receipts', () => {
  const store = new Store()
  const list = untoldList(store.settings)
  const moves = [move('a', 'b'), move('b', 'c')]
  list.write([...moves, { computer: 'm1', row: row(1) }])
  const OlderRow = z.object({ computer: z.string(), row: MailRowState })
  const older = store.settings.list<z.infer<typeof OlderRow>>('mail.onwardRows', (x) => OlderRow.safeParse(x).success)
  expect(older.read()).toEqual([{ computer: 'm1', row: row(1) }])
  older.write([...older.read(), { computer: 'm1', row: row(2) }])
  older.write(older.read().slice(1))
  expect(list.read().filter((w) => 'move' in w)).toEqual(moves)
  older.write([])
  expect(list.read()).toEqual(moves)
  store.close()
})
