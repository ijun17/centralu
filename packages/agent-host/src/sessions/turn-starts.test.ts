import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NormalizedEvent } from '@cc/protocol'
import { crossWorld, type CrossWorld } from './cross-project.test-helpers.js'
import { inTurn } from '../idle.js'
import { TurnStarts } from './turn-starts.js'

describe('what started a turn (#2816)', () => {
  let w: CrossWorld
  beforeEach(async () => {
    w = await crossWorld()
  })
  afterEach(() => w.dispose())
  const handleOf = (id: string) => w.adapters.get('claude')!.handles.get(id)!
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

  it('the end of a turn agent mail started says so; stored with the session', async () => {
    const id = await w.callerSession()
    naming(id)
    await mail(id, true)
    handleOf(id).answer('done')
    expect(endedBy(id)).toBe('agentMail')
    expect(meta(id)).toMatchObject({ state: 'waiting_input', turnBy: 'agentMail' })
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
  })

  it('is kept when the turn ended in an error; a tool that names no input says nothing', async () => {
    const id = await w.callerSession()
    naming(id)
    await mail(id, true)
    handleOf(id).event({ type: 'error', sessionId: id, error: { code: 'internal', message: 'boom', retryable: false } })
    expect(meta(id).turnBy).toBe('agentMail')

    const other = await w.callerSession()
    await mail(other, true)
    handleOf(other).answer('done')
    expect(endedBy(other)).toBeUndefined()
  })

  it("Claude's order: the opening is a second working that names the input, and the person's message counts only if the turn took it", async () => {
    const id = await w.callerSession()
    const h = handleOf(id)
    let starts: string[] | null = null
    let taken: string[] = []
    h.turnStartInputs = () => starts
    h.turnInputs = () => taken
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

it.each<[string, (starts: TurnStarts) => void]>([
  ['its tool refused', (starts) => starts.reports('s').dropped(['back'], 'got no turn')],
  ['a close gave back', (starts) => starts.closed('s')],
])('a message %s opened no turn: a turn the tool starts by itself began (#3305)', (_, goesBack) => {
  const starts = new TurnStarts(() => 'words', () => {})
  starts.given('s', 'back', 'person', 1, true)
  goesBack(starts)
  expect(starts.neverBegan('s')()).toBe(false)
})
