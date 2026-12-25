import { expect, it } from 'vitest'
import { keepOnward, passedOnward, waitingFor, type OnwardRow } from './onward-rows.js'

const row = (n: number, readAt: number | null = null) => ({
  messageId: `box.m_${n}`, recipient: 'session:hub/m2.w2', deliveredAt: 1, readAt, settled: null, settledAt: null, answerId: null, releasedAt: null, releasedWhy: null,
})
const rows = (count: number, from = 0) => Array.from({ length: count }, (_, i) => row(from + i))

function memory() {
  let kept: OnwardRow[] = []
  let writes = 0
  return { read: () => structuredClone(kept), write: (next: readonly OnwardRow[]) => void ((kept = structuredClone([...next])), writes++), get writes() { return writes } }
}
const linked = () => true

it('keeps 500 receipts for each computer and says how many of the oldest were dropped', () => {
  const store = memory()
  expect(keepOnward(store, 'm1', rows(500), linked)).toBe(0)
  expect(keepOnward(store, 'm2', rows(3), linked)).toBe(0)
  expect(keepOnward(store, 'm1', rows(2, 500), linked)).toBe(2)
  expect(waitingFor(store, 'm1', 1000).map((w) => w.row.messageId)).toEqual(rows(500, 2).map((r) => r.messageId))
  expect(waitingFor(store, 'm2', 1000)).toHaveLength(3)
})

it('drops the receipts of a computer that is no longer linked when others are kept, and keeps no new ones for it', () => {
  const store = memory()
  keepOnward(store, 'gone', rows(2), linked)
  keepOnward(store, 'm1', rows(1), (computer) => computer !== 'gone')
  expect(store.read().map((w) => w.computer)).toEqual(['m1'])
  keepOnward(store, 'gone', rows(1), (computer) => computer !== 'gone')
  expect(store.read().map((w) => w.computer)).toEqual(['m1'])
})

it('writes nothing when told the same again, and keeps a state that came while an older one was passed on', () => {
  const store = memory()
  keepOnward(store, 'm1', [row(1), row(2)], linked)
  keepOnward(store, 'm1', [row(1), row(2)], linked)
  expect(store.writes).toBe(1)
  const passing = waitingFor(store, 'm1', 1000)
  keepOnward(store, 'm1', [row(1, 5)], linked)
  passedOnward(store, passing)
  expect(waitingFor(store, 'm1', 1000).map((w) => w.row)).toEqual([row(1, 5)])
})

it('keeps what two senders tell of the same mail and recipient apart', () => {
  const store = memory()
  const told = ['session:hub/m1.w1', 'session:hub/m3.w3'].map((sender) => ({ ...row(1), sender }))
  for (const one of told) keepOnward(store, 'm2', [one], linked)
  expect(waitingFor(store, 'm2', 1000).map((w) => w.row)).toEqual(told)
})
