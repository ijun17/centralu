import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { SessionSummary } from '@cc/core'
import type { MailParty } from '@cc/protocol/client'
import type { AppState } from '../../store/store.js'

let sessions: Record<string, SessionSummary> = {}
vi.mock('../../store/store.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../store/store.js')>()
  const useStore = (selector: (s: AppState) => unknown) => selector({ ...real.useStore.getState(), sessions })
  return { ...real, useStore: Object.assign(useStore, real.useStore) }
})

const { PartyName } = await import('./PartyName.jsx')

const party = (state: string | null): MailParty => ({ address: 'session:h/s1', kind: 'session', sessionId: 's1', name: 'Parser', state })
const mark = (state: string | null, held?: object) => {
  sessions = held ? { s1: { id: 's1', pendingQuestions: [], lastSeq: 2, lastReadSeq: 1, ...held } as unknown as SessionSummary } : {}
  return renderToStaticMarkup(<PartyName party={party(state)} />)
}
const dot = (state: string | null, held?: object) => /data-testid="dot-([^"]+)"/.exec(mark(state, held))?.[1] ?? null

describe('the dot beside a party (#2953)', () => {
  it('is the session’s look as this window holds it, not the state the mail was listed with', () => {
    expect(dot('working', { state: 'idle' })).toBeNull()
    expect(dot('idle', { state: 'working' })).toBe('working')
    expect(dot('idle', { state: 'idle', pendingQuestions: [{ requestId: 'q', questions: [] }] })).toBe('waiting_approval')
    expect(dot('idle', { state: 'error' })).toBe('error')
  })

  it('marks a session a quit or a limit stopped until it is read, as the sidebar does', () => {
    expect(dot('idle', { state: 'idle', interruption: { reason: 'quit', at: 1 } })).toBe('error')
    expect(dot('limited', { state: 'limited', interruption: { reason: 'limit', at: 1 } })).toBe('error')
    expect(dot('error', { state: 'error', interruption: { reason: 'network', at: 1 }, lastReadSeq: 2 })).toBeNull()
  })

  it('names what stopped it in the words the sidebar uses', () => {
    expect(mark('idle', { state: 'idle', interruption: { reason: 'quit', at: 1 } })).toContain('aria-label="Stopped: Centralu quit or restarted"')
    expect(mark('limited', { state: 'limited', interruption: { reason: 'limit', at: 1 } })).toContain('aria-label="Stopped: usage limit"')
  })

  it('reads the listed state of a session this window does not hold, and draws none for a party without one', () => {
    expect(dot('working')).toBe('working')
    expect(dot('error')).toBe('error')
    expect(dot('waiting_approval')).toBe('waiting_approval')
    for (const state of ['idle', 'waiting_input', 'sleeping', null]) expect(dot(state)).toBeNull()
  })
})
