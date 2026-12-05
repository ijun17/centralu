import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { NormalizedEvent, SessionInfo } from '@cc/protocol'
import { Store } from '../dev-services/store.js'
import { HostCards, type HostAsk, type HostCardsHost } from './host-cards.js'

/*
 * The host's cards on their own (#428): one slot per session shared with the adapter's card, the next card raised when
 * the slot empties, and what an abort or a withdrawal leaves. The session manager's tests (app capabilities, project
 * access, start_agent cards, updates) run the same cards through real sessions.
 */

let store: Store
let meta: Map<string, SessionInfo>
let events: NormalizedEvent[]
let open: boolean
let cards: HostCards

const access: HostAsk['detail'] = { kind: 'project_access', from: { id: 'p1', name: 'One' }, to: { id: 'p2', name: 'Two', trusted: true }, text: 'One asks Two' }

beforeEach(() => {
  store = new Store()
  meta = new Map([['s', { id: 's', state: 'working', pendingApproval: null } as unknown as SessionInfo]])
  events = []
  open = false
  /** The manager's part, as far as the cards see it: a raised card takes the slot, a resolved one frees it */
  const host: HostCardsHost = {
    store: { sessions: { upsertSession: () => {} } } as unknown as Store,
    meta,
    emit: (e) => void events.push(e),
    presetAsks: () => !open,
    applyStateHint: (e, m) => {
      if (e.type === 'approval_request') Object.assign(m, { pendingApproval: { requestId: e.requestId, detail: e.detail }, state: 'waiting_approval' })
      if (e.type === 'state_change') m.state = e.state
    },
    settleState: (m, e) => {
      m.state = e.state
      events.push(e)
    },
    onEvent: (e) => {
      events.push(e)
      const m = e.sessionId ? meta.get(e.sessionId) : undefined
      if (!m) return
      if (e.type === 'approval_request') Object.assign(m, { pendingApproval: { requestId: e.requestId, detail: e.detail }, state: 'waiting_approval' })
      if (e.type === 'approval_resolved') {
        m.pendingApproval = null
        cards.raiseHostAsks(e.sessionId!)
      }
    },
  }
  cards = new HostCards(host)
})
afterEach(() => store.close())

const raised = () => events.filter((e) => e.type === 'approval_request').map((e) => (e as { requestId: string }).requestId)

describe('the approval slot', () => {
  it("an action the session's preset does not ask about answers allow and raises nothing; a card with no action stands under every preset", async () => {
    open = true
    expect(await cards.askHost('s', access, undefined, { action: 'projectAccess' })).toBe('allow')
    expect(events).toEqual([])
    const asked = cards.askHost('s', access, undefined, { requestId: 'xp-1' })
    expect(raised()).toEqual(['xp-1'])
    cards.withdrawHostAsk('xp-1')
    expect(await asked).toBeNull()
  })

  it('one card at a time: the next is raised when the first is withdrawn, which answers it with nothing', async () => {
    const first = cards.askHost('s', access, undefined, { requestId: 'xp-1' })
    const second = cards.askHost('s', access, undefined, { requestId: 'xp-2' })
    expect(raised()).toEqual(['xp-1'])
    cards.withdrawHostAsk('xp-1')
    expect(await first).toBeNull()
    expect(events).toContainEqual({ type: 'approval_resolved', sessionId: 's', requestId: 'xp-1', decision: 'deny' })
    expect(raised()).toEqual(['xp-1', 'xp-2'])
    cards.withdrawHostAsk('xp-2')
    expect(await second).toBeNull()
    expect(cards.hostAsks.size).toBe(0)
  })

  it("an aborted call closes its standing card, and a card it never raised leaves no trace", async () => {
    const stop = new AbortController()
    const waiting = new AbortController()
    const asked = cards.askHost('s', access, stop.signal, { requestId: 'xp-1' })
    const queued = cards.askHost('s', access, waiting.signal, { requestId: 'xp-2' })
    waiting.abort()
    expect(await queued).toBeNull()
    stop.abort()
    expect(await asked).toBeNull()
    expect(events.filter((e) => e.type === 'approval_resolved')).toEqual([{ type: 'approval_resolved', sessionId: 's', requestId: 'xp-1', decision: 'deny' }])
    expect(raised()).toEqual(['xp-1'])
  })

  it('a card raised again between turns returns the session to its rest when it closes (#673)', () => {
    meta.get('s')!.state = 'idle'
    void cards.askHost('s', access, undefined, { requestId: 'ag-1', shown: true })
    expect(events.map((e) => e.type)).toEqual(['approval_request'])
    cards.withdrawHostAsk('ag-1')
    expect(events.map((e) => e.type)).toEqual(['approval_request', 'state_change', 'approval_resolved'])
    expect(events[1]).toEqual({ type: 'state_change', sessionId: 's', state: 'idle' })
  })

  /** The turn ends under a standing card (Stop): its events clear the slot, and the manager raises the card again */
  const turnEnds = () => {
    Object.assign(meta.get('s')!, { state: 'idle', pendingApproval: null })
    cards.raiseHostAsks('s')
  }

  it('a call stopped while its card stands again between turns returns the session to its rest (#428)', async () => {
    const stop = new AbortController()
    const asked = cards.askHost('s', access, stop.signal, { requestId: 'xp-1' })
    turnEnds()
    expect(meta.get('s')!.state).toBe('waiting_approval')
    stop.abort()
    expect(await asked).toBeNull()
    expect(meta.get('s')).toMatchObject({ state: 'idle', pendingApproval: null })
    expect(events.at(-2)).toEqual({ type: 'state_change', sessionId: 's', state: 'idle' })
  })

  it('a handoff moves a standing card: the original rests, the heir shows it as raised between turns (#693)', () => {
    meta.set('h', { id: 'h', state: 'idle', pendingApproval: null } as unknown as SessionInfo)
    meta.get('s')!.state = 'idle'
    const asked = cards.askHost('s', access, undefined, { requestId: 'ag-1', shown: true })
    cards.closeAsk(cards.hostAsks.get('ag-1')!, 'deny', { moveTo: 'h' })
    expect(meta.get('s')).toMatchObject({ state: 'idle', pendingApproval: null })
    expect(meta.get('h')).toMatchObject({ state: 'waiting_approval', pendingApproval: { requestId: 'ag-1' } })
    cards.withdrawHostAsk('ag-1')
    expect(meta.get('h')).toMatchObject({ state: 'idle', pendingApproval: null })
    return expect(asked).resolves.toBeNull()
  })
})

