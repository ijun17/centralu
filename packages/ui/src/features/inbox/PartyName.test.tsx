import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { SessionSummary } from '@cc/core'
import type { MailParty } from '@cc/protocol/client'
import type { AppState } from '../../store/store.js'

let sessions: Record<string, SessionSummary> = {}
let selected: unknown[] = []
vi.mock('../../store/store.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../store/store.js')>()
  const useStore = (selector: (s: AppState) => unknown) => {
    const value = selector({ ...real.useStore.getState(), sessions })
    selected.push(value)
    return value
  }
  return { ...real, useStore: Object.assign(useStore, real.useStore) }
})

const { PartyName } = await import('./PartyName.jsx')

const party = (state: string | null): MailParty => ({ address: 'session:h/s1', kind: 'session', sessionId: 's1', name: 'Parser', state })
const mark = (state: string | null, held?: object) => {
  sessions = held ? { s1: { id: 's1', pendingQuestions: [], lastSeq: 2, lastReadSeq: 1, ...held } as unknown as SessionSummary } : {}
  selected = []
  return renderToStaticMarkup(<PartyName party={party(state)} />)
}
const dot = (state: string | null, held?: object) => /data-testid="dot-([^"]+)"/.exec(mark(state, held))?.[1] ?? null

describe('the dot beside a party (#2953)', () => {
  it('is not there while the session only works (#3041)', () => {
    expect(dot('idle', { state: 'working' })).toBeNull()
    expect(dot('working')).toBeNull()
  })

  it('is the look of the session as this window holds it, a stop until it is read, else that of the state the mail was listed with', () => {
    expect(dot('waiting_approval', { state: 'idle' })).toBeNull()
    expect(dot('idle', { state: 'idle', pendingQuestions: [{ requestId: 'q', questions: [] }] })).toBe('waiting_approval')
    expect(dot('idle', { state: 'error' })).toBe('error')
    expect(dot('idle', { state: 'idle', interruption: { reason: 'quit', at: 1 } })).toBe('error')
    expect(dot('limited', { state: 'limited', interruption: { reason: 'limit', at: 1 } })).toBe('error')
    expect(dot('error', { state: 'error', interruption: { reason: 'network', at: 1 }, lastReadSeq: 2 })).toBeNull()
    for (const state of ['error', 'waiting_approval']) expect(dot(state)).toBe(state)
    for (const state of ['idle', 'waiting_input', 'limited', 'sleeping', null]) expect(dot(state)).toBeNull()
  })

  it('names what stopped it in the words the sidebar uses', () => {
    expect(mark('idle', { state: 'idle', interruption: { reason: 'quit', at: 1 } })).toContain('aria-label="Stopped: Centralu quit or restarted"')
    expect(mark('limited', { state: 'limited', interruption: { reason: 'limit', at: 1 } })).toContain('aria-label="Stopped: usage limit"')
  })

  it('reads nothing that changes while its session only gets new output', () => {
    const stopped = { state: 'idle', interruption: { reason: 'quit', at: 1 } }
    for (const held of [{ state: 'working' }, stopped]) {
      mark('idle', { ...held, lastSeq: 2 })
      const before = selected
      mark('idle', { ...held, lastSeq: 3 })
      expect(selected).toHaveLength(before.length)
      selected.forEach((value, i) => expect(value).toBe(before[i]))
    }
  })
})
