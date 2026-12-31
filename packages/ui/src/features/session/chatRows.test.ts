import { expect, it } from 'vitest'
import { initialSession } from '@cc/core'
import type { ChatItem } from '../../store/store.js'
import { rowsSinceDrawn } from './chatRows.js'

const working = { ...initialSession({ id: 's1', projectId: 'p1', name: 's1', tool: 'claude' }), state: 'working' as const }
const row: ChatItem = { kind: 'assistant', seq: 2, text: 'All ', at: 1 }
const state = (...rows: ChatItem[]) => ({ chat: { s1: rows }, sessions: { s1: working } })

it.each<[string, ChatItem[], boolean]>([
  ['its text and time', [{ ...row, text: 'All good.', at: 2, unbroken: { end: 9, length: 9 } }], true],
  ['its stored number', [{ ...row, storedSeq: 7 }], false],
  ['a field added later', [Object.assign({ ...row }, { addedLater: 1 })], false],
  ['a second row', [row, { ...row, seq: 3 }], false],
])('of a row being written, the list is drawn again unless only the text and time grew: %s', (_, rows, kept) => {
  const read = rowsSinceDrawn('s1')
  const drawn = read(state(row))
  expect(read(state(...rows)) === drawn).toBe(kept)
})
