import { beforeEach, describe, expect, it } from 'vitest'
import type { NormalizedEvent, SessionInfo } from '@cc/protocol'
import { HostCards, type HostAsk, type HostCardsHost, type HostCardsOwn } from './host-cards.js'

let meta: Map<string, SessionInfo>
let events: NormalizedEvent[]
let open: boolean
let cards: HostCards

const access: HostAsk['detail'] = { kind: 'other', raw: 'One asks Two' }

beforeEach(() => {
  meta = new Map([['s', { id: 's', state: 'working', pendingApproval: null } as unknown as SessionInfo]])
  events = []
  open = false
  const host: HostCardsHost = {
    meta,
  }
  const seat: HostCardsOwn['events'] = {
    onEvent: (e) => {
      if (cards.queued(e)) return
      events.push(e)
      const m = e.sessionId ? meta.get(e.sessionId) : undefined
      if (!m) return
      if (e.type === 'approval_request') Object.assign(m, { pendingApproval: { requestId: e.requestId, detail: e.detail } })
      if (e.type === 'approval_resolved') {
        m.pendingApproval = null
        cards.raiseNext(e.sessionId!)
      }
    },
  }
  cards = new HostCards(host, () => ({ access: { presetAsks: () => !open }, events: seat }))
})

const raised = () => events.filter((e) => e.type === 'approval_request').map((e) => (e as { requestId: string }).requestId)

describe('the approval slot', () => {
  it("an action the session's preset does not ask about answers allow and raises nothing; a card with no action stands under every preset", async () => {
    open = true
    expect(await cards.askHost('s', access, undefined, { action: 'cloneProject' })).toBe('allow')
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
    expect(cards.answerHostAsk('s', 'xp-1', 'allow') || cards.answerHostAsk('s', 'xp-2', 'allow')).toBe(false)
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

  it('a call stopped while its card stands between turns takes the card away (#428)', async () => {
    const stop = new AbortController()
    const asked = cards.askHost('s', access, stop.signal, { requestId: 'xp-1' })
    meta.get('s')!.state = 'idle'
    expect(meta.get('s')!.pendingApproval).toMatchObject({ requestId: 'xp-1' })
    stop.abort()
    expect(await asked).toBeNull()
    expect(meta.get('s')).toMatchObject({ state: 'idle', pendingApproval: null })
    expect(events.at(-1)).toEqual({ type: 'approval_resolved', sessionId: 's', requestId: 'xp-1', decision: 'deny' })
  })

  it("an archived session's cards end with no answer and nothing emitted, and the host leaving ends every one", async () => {
    meta.set('t', { id: 't', state: 'working', pendingApproval: null } as unknown as SessionInfo)
    const mine = cards.askHost('s', access, undefined, { requestId: 'xp-1' })
    const other = cards.askHost('t', access, undefined, { requestId: 'xp-2' })
    const waits = cards.askHost('s', access, undefined, { requestId: 'xp-3' })
    const before = events.length
    cards.endHostAsks('s')
    expect([await mine, await waits, cards.waiting]).toEqual([null, null, []])
    expect(cards.answerHostAsk('s', 'xp-1', 'allow')).toBe(false)
    expect(await Promise.race([other, Promise.resolve('still open')])).toBe('still open')
    cards.endHostAsks()
    expect(await other).toBeNull()
    expect(cards.answerHostAsk('t', 'xp-2', 'allow')).toBe(false)
    expect(events.slice(before)).toEqual([])
  })

})

