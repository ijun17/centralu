import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { inboxListing, type NormalizedEvent } from '@cc/protocol'
import { crossWorld, type CrossWorld } from './cross-project.test-helpers.js'
import { inTurn } from '../idle.js'

/**
 * What started a session's latest turn (#2816): a turn only agent mail started that ended normally is not the person's to look at, and
 * the Inbox, its counters and the notice read that from the session and from the event that ended the turn. Anything else is the person's.
 */
describe('what started a turn (#2816)', () => {
  let w: CrossWorld
  beforeEach(async () => {
    w = await crossWorld()
  })
  afterEach(() => w.dispose())
  const handleOf = (id: string) => w.adapters.get('claude')!.handles.get(id)!
  /**
   * A tool that names the input a turn opens from, at that opening only (`turnStartInputs`: null on any other `working`), as Codex does.
   * Its input given mid-turn is merged into the running turn: the fake says `working` for every send, which opens nothing
   */
  const naming = (id: string) => {
    const h = handleOf(id)
    let opening: string | undefined
    const send = h.send.bind(h)
    h.send = (text, opts) => {
      if (!inTurn(meta(id).state)) opening = opts?.id
      send(text, opts)
    }
    h.turnStartInputs = () => {
      const named = opening
      opening = undefined
      return named ? [named] : null
    }
  }
  /** Mail handed to the tool; its delivery settles only when the turn it went into ends, so the test ends that turn first */
  const mail = async (id: string, byAgents: boolean | 'centralu'): Promise<{ delivered: Promise<void> }> => {
    const before = w.adapters.get('claude')!.handles.get(id)?.sent.length ?? 0
    const by = byAgents === 'centralu' ? {} : { by: byAgents ? ('agentMail' as const) : ('person' as const) }
    const delivered = w.mgr.events.deliverMail(id, { text: 'a mail', quiet: false, line: 'mail', ...by })
    delivered.catch(() => {})
    await vi.waitFor(() => expect(handleOf(id).sent.length).toBeGreaterThan(before))
    return { delivered }
  }
  const meta = (id: string) => w.mgr.table.listSessions().find((s) => s.id === id)!
  const endedBy = (id: string) => w.events.filter((e): e is Extract<NormalizedEvent, { type: 'turn_complete' }> => e.type === 'turn_complete' && e.sessionId === id).at(-1)?.turn?.by

  it('a turn agent mail started that finished is not listed, and its end says so; stored with the session', async () => {
    const id = await w.callerSession()
    naming(id)
    await mail(id, true)
    handleOf(id).answer('done')
    expect(endedBy(id)).toBe('agentMail')
    expect(meta(id)).toMatchObject({ state: 'waiting_input', turnBy: 'agentMail' })
    expect(inboxListing(meta(id))).toBe('never')
    expect(w.store.sessions.listSessions().find((s) => s.id === id)?.turnBy).toBe('agentMail')
  })

  it("is the person's when they typed it, when their mail started it, and when they typed into a turn agent mail started", async () => {
    const id = await w.callerSession()
    naming(id)
    await w.mgr.inputs.send(id, 'typed')
    handleOf(id).answer('done')
    expect(endedBy(id)).toBe('person')
    await mail(id, false)
    handleOf(id).answer('done')
    expect(endedBy(id)).toBe('person')
    await mail(id, true)
    await w.mgr.inputs.send(id, 'joining it')
    handleOf(id).answer('done')
    expect(endedBy(id)).toBe('person')
    expect(inboxListing(meta(id))).toBe('unread')
  })

  it('a turn agent mail started that ended in an error is listed; a tool that names no input says nothing, and is listed', async () => {
    const id = await w.callerSession()
    naming(id)
    await mail(id, true)
    handleOf(id).event({ type: 'error', sessionId: id, error: { code: 'internal', message: 'boom', retryable: false } })
    expect(meta(id).turnBy).toBe('agentMail')
    expect(inboxListing(meta(id))).toBe('always')

    const other = await w.callerSession()
    await mail(other, true)
    handleOf(other).answer('done')
    expect(endedBy(other)).toBeUndefined()
    expect(inboxListing(meta(other))).toBe('unread')
  })

  it("Claude's order: the opening is a second working that names the input, and the person's message counts only if the turn took it", async () => {
    const id = await w.callerSession()
    const h = handleOf(id)
    let starts: string[] | null = null
    let taken: string[] = []
    h.turnStartInputs = () => starts
    h.turnInputs = () => taken
    /** At rest the send is said working at once; the CLI names its input after, and the turn is said working again (claude/session.ts) */
    const named = (inputId: string) => {
      starts = [inputId]
      h.event({ type: 'state_change', sessionId: id, state: 'working' })
      starts = null
    }
    await mail(id, true)
    const first = h.ids.at(-1)!
    named(first)
    await w.mgr.inputs.send(id, 'for after')
    taken = [first]
    h.answer('done')
    expect(endedBy(id)).toBe('agentMail')
    expect(inboxListing(meta(id))).toBe('never')

    await mail(id, true)
    const second = h.ids.at(-1)!
    named(second)
    await w.mgr.inputs.send(id, 'folded in')
    taken = [second, h.ids.at(-1)!]
    h.answer('done')
    expect(endedBy(id)).toBe('person')
  })

  it("Centralu's own input (a compaction's next step, a continue) decides nothing: its turn carries on what the last one was", async () => {
    const id = await w.callerSession()
    naming(id)
    await mail(id, true)
    handleOf(id).answer('done')
    await mail(id, 'centralu')
    handleOf(id).answer('done')
    expect(endedBy(id)).toBe('agentMail')

    await w.mgr.inputs.send(id, 'typed')
    handleOf(id).answer('done')
    await mail(id, 'centralu')
    handleOf(id).answer('done')
    expect(endedBy(id)).toBe('person')
  })
})
