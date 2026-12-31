import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { SessionSummary } from '@cc/core'
import type { MailItem, MailParty } from '@cc/protocol/client'
import type { Platform } from '@cc/platform/ports'
import type { AppState } from '../../store/store.js'

let sessions: Record<string, SessionSummary> = {}
const machines = { m1: { name: 'Studio' } }
let selected: unknown[] = []
vi.mock('../../store/store.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../store/store.js')>()
  const useStore = (selector: (s: AppState) => unknown) => {
    const value = selector({ ...real.useStore.getState(), sessions, machines } as unknown as AppState)
    selected.push(value)
    return value
  }
  return { ...real, useStore: Object.assign(useStore, real.useStore) }
})

const { PartyName } = await import('./PartyName.jsx')
const { MailView } = await import('../inbox/MailView.jsx')
const { PlatformProvider } = await import('../../app/PlatformProvider.jsx')

const party = (state: string | null): MailParty => ({ address: 'session:h/s1', kind: 'session', sessionId: 's1', name: 'Parser', state })
const mark = (state: string | null, held?: object) => {
  sessions = held ? { s1: { id: 's1', name: 'Parser', pendingQuestions: [], ...held } as unknown as SessionSummary } : {}
  selected = []
  return renderToStaticMarkup(<PartyName party={party(state)} />)
}
const dot = (state: string | null, held?: object) => /data-testid="dot-([^"]+)"/.exec(mark(state, held))?.[1] ?? null

describe('the name of a party', () => {
  it('is the one its session has now, with its computer, else the one the mail was listed with (#3164)', () => {
    expect(mark('idle', { state: 'idle', name: 'Lexer' })).toContain('>Lexer</span>')
    expect(mark('idle', { state: 'idle', name: 'Lexer', machine: 'm1' })).toContain('>Lexer on Studio</span>')
    expect(mark('idle')).toContain('>Parser</span>')
  })

  it('is the same one above a mail in the pane (#3164)', () => {
    const centralu: MailParty = { address: 'centralu', kind: 'centralu', sessionId: null, name: null, state: null }
    const person: MailParty = { address: 'person', kind: 'person', sessionId: null, name: null, state: null }
    const notice: MailItem = { id: 'n', sender: centralu, to: person, body: 'Moved', replyTo: null, choice: null, createdAt: 0, unread: false, needsReply: false, answered: false, rootId: 'n', chainSize: 2 }
    const thread = [notice, { ...notice, id: 'm', sender: party('idle') }]
    const platform = { capabilities: { shortcutKeys: { mod: '⌘', alt: '⌥', join: '' } } } as unknown as Platform
    const head = () =>
      /data-testid="mail-head-m">([^<]+?) →/.exec(renderToStaticMarkup(<PlatformProvider platform={platform}><MailView shows={{ mail: notice, thread }} onOpenSession={() => {}} /></PlatformProvider>))?.[1]
    mark('idle', { state: 'idle', name: 'Lexer' })
    expect(head()).toBe('Lexer')
    mark('idle')
    expect(head()).toBe('Parser')
  })
})

describe('the dot beside a party (#2953)', () => {
  it('is not there while the session only works (#3041)', () => {
    expect(dot('idle', { state: 'working' })).toBeNull()
    expect(dot('working')).toBeNull()
  })

  it('is the look of the session as this window holds it, a stop until it is seen, else that of the state the mail was listed with', () => {
    expect(dot('waiting_approval', { state: 'idle' })).toBeNull()
    expect(dot('idle', { state: 'idle', pendingQuestions: [{ requestId: 'q', questions: [] }] })).toBe('waiting_approval')
    expect(dot('idle', { state: 'error' })).toBe('error')
    expect(dot('idle', { state: 'idle', interruption: { reason: 'quit', at: 1 } })).toBe('error')
    expect(dot('limited', { state: 'limited', interruption: { reason: 'limit', at: 1 } })).toBe('error')
    expect(dot('error', { state: 'error', interruption: { reason: 'network', at: 1, seen: true } })).toBeNull()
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
