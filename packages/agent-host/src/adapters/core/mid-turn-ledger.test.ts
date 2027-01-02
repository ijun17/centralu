import { describe, expect, it, vi } from 'vitest'
import type { NormalizedEvent } from '@cc/protocol'
import { INTERRUPTED_BY_TOOL } from '../contract.js'
import { InputHost } from '../../sessions/input-host.test-helpers.js'
import { MidTurnLedger } from './mid-turn-ledger.js'
import type { MidTurnInput, MidTurnWire } from './seam.js'

function deferred<T = void>() {
  let resolve!: (v: T) => void
  let reject!: (e: Error) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

const tick = () => new Promise((r) => setImmediate(r))

type Write = { inputs: readonly MidTurnInput[]; texts: string[]; queued: boolean; reply: ReturnType<typeof deferred<unknown>> }

class Wire implements MidTurnWire {
  readonly label = 'Tool'
  ledger!: MidTurnLedger
  readonly opened = deferred()
  readonly writes: Write[] = []
  readonly interrupts: string[] = []
  readonly log: string[] = []
  refuseStop: string | null = null
  conversation = false

  constructor(private readonly said: string[]) {}

  open(): Promise<void> {
    return this.opened.promise
  }

  hasConversation(): boolean {
    return this.conversation
  }

  write(inputs: readonly MidTurnInput[], queued: boolean): { answer: Promise<unknown>; blocking?: boolean } {
    const reply = deferred<unknown>()
    this.writes.push({ inputs, texts: inputs.map((i) => i.text), queued, reply })
    this.said.push(`write:${inputs.map((i) => i.text).join('+')}`)
    return { answer: reply.promise, blocking: !queued && inputs[0]?.text === '/compact' }
  }

  refusal(err: Error) {
    return { code: 'internal' as const, message: `refused: ${err.message}`, retryable: true }
  }

  interrupt(turnId: string): Promise<unknown> {
    this.interrupts.push(turnId)
    return this.refuseStop ? Promise.reject(new Error(this.refuseStop)) : Promise.resolve()
  }

  releaseCards(): void {
    this.log.push('releaseCards')
  }

  connectionEnded(): void {
    this.log.push('connectionEnded')
  }

  async close(): Promise<void> {
    this.log.push('close')
  }

  answer(n: number, turnId: string | null): void {
    const w = this.writes[n]!
    this.ledger.taken(w.inputs, turnId)
    w.reply.resolve(undefined)
  }
}

function setup() {
  const events: NormalizedEvent[] = []
  const said: string[] = []
  const wire = new Wire(said)
  const host = new InputHost('s1', (e) => {
    events.push(e)
    said.push(e.type === 'state_change' ? `${e.state}:${e.reason ?? ''}` : e.type)
  })
  const ledger = new MidTurnLedger('s1', host.emit, wire, host.inputs)
  const { send, dispose } = ledger
  ledger.dispose = () => dispose.call(ledger).then(() => host.close())
  const give = (text: string, words: string | null = null) => send.call(ledger, text, host.given(words))
  wire.ledger = ledger
  const observe = (name: string) => ({ accepted: () => said.push(`${name}:accepted`), complete: () => said.push(`${name}:complete`), fail: (e: Error) => said.push(`${name}:fail ${e.message}`) })
  return { events, said, wire, ledger, give, observe }
}

async function ready() {
  const s = setup()
  s.wire.opened.resolve()
  await s.ledger.ready
  return s
}

describe('a tool that takes input mid-turn: the queue', () => {
  it('holds what is sent while the conversation opens and writes it one by one once open', async () => {
    const { wire, ledger, give } = setup()
    give('a')
    give('b')
    await tick()
    expect(wire.writes).toEqual([])
    wire.opened.resolve()
    await ledger.ready
    expect(wire.writes.map((w) => [w.texts, w.queued])).toEqual([[['a'], false], [['b'], false]])
  })

  it('a Stop while it opens gives back what was sent, fails the tracked, and says the stop itself, as no turn will (#168, #3141)', async () => {
    const { wire, ledger, said, events, observe, give } = setup()
    give('a', 'a')
    void ledger.sendTracked('b', observe('b')).catch(() => {})
    ledger.interrupt()
    expect(said).toEqual(['b:fail The parent note was stopped before it finished', 'notice', 'waiting_input:interrupted'])
    expect(events[0]).toMatchObject({ text: expect.stringMatching(/^1 message\(s\) were sent while it was opening/), undelivered: ['a'] })
    give('c')
    wire.opened.resolve()
    await ledger.ready
    expect(wire.writes.map((w) => w.texts)).toEqual([['c']])
  })

  it('a Stop once the tool named the conversation, still opening, keeps what was sent: a turn may run there (an adopted one)', async () => {
    const { wire, ledger, said, observe, give } = setup()
    wire.conversation = true
    give('a')
    void ledger.sendTracked('b', observe('b')).catch(() => {})
    ledger.interrupt()
    expect(said).toEqual(['b:fail The parent note was stopped before it finished'])
    ledger.taken([], 'adopted')
    wire.opened.resolve()
    await ledger.ready
    expect(wire.writes.map((w) => w.texts)).toEqual([['a']])
    ledger.interrupt()
    expect(wire.interrupts).toEqual(['adopted'])
  })

  it('writes what is sent on a later tick, so a Stop in the same tick keeps a tracked input from going', async () => {
    const { wire, ledger, give } = await ready()
    give('a')
    const b = ledger.sendTracked('b')
    ledger.interrupt()
    await expect(b).rejects.toThrow('stopped')
    await tick()
    expect(wire.writes.map((w) => w.texts)).toEqual([['a']])
  })

  it('holds what is sent behind a blocking turn and sends it as one message before that turn’s end is said', async () => {
    const { wire, ledger, said, give } = await ready()
    give('/compact')
    await tick()
    ledger.turnStarted('compact-1')
    give('a')
    give('/compact')
    await tick()
    expect(wire.writes).toHaveLength(1)
    expect(ledger.steerable()).toBeNull()
    ledger.turnEnded('compact-1', { how: 'complete' })
    expect(wire.writes[1]).toMatchObject({ texts: ['a', '/compact'], queued: true })
    expect(said.slice(-2)).toEqual(['write:a+/compact', 'turn_complete'])
  })

  it('says how many inputs wait to start a turn: behind a blocking turn, and written and not yet answered (`waiting`, read when a turn ends)', async () => {
    const { wire, ledger, events, give } = await ready()
    expect(ledger.waiting).toBe(0)
    give('/compact')
    await tick()
    ledger.turnStarted('compact-1')
    expect(ledger.waiting).toBe(1)
    wire.writes[0]?.reply.resolve(null)
    await tick()
    expect(ledger.waiting).toBe(0)
    give('a')
    await tick()
    expect(ledger.waiting).toBe(1)
    let seen = -1
    const sink = events.push.bind(events)
    events.push = (...e) => {
      if (e.some((x) => x.type === 'turn_complete')) seen = ledger.waiting
      return sink(...e)
    }
    ledger.turnEnded('compact-1', { how: 'complete' })
    expect(seen).toBe(1)
    wire.writes[1]?.reply.resolve(null)
    await tick()
    expect(ledger.waiting).toBe(0)
  })

  it('drops what waited behind a blocking turn on the person’s Stop: said not delivered, and never written after it (#1640)', async () => {
    const { wire, ledger, events, give } = await ready()
    give('/compact')
    await tick()
    ledger.turnStarted('compact-1')
    give('a notice\n\na', 'a')
    give('from another session')
    await tick()
    ledger.stopByPerson()
    expect(events.at(-1)).toEqual({ type: 'notice', sessionId: expect.any(String), level: 'warning', text: '2 message(s) were still queued when the turn stopped and were not delivered — please resend', undelivered: ['a'] })
    ledger.turnEnded('compact-1', { how: 'interrupted' })
    await tick()
    expect(wire.writes.map((w) => w.texts)).toEqual([['/compact']])
  })

  it('a refused message that waited behind a blocking turn leaves a note of another turn with that turn', async () => {
    const { wire, ledger, said, observe, give } = await ready()
    void ledger.sendTracked('x', observe('x')).catch(() => {})
    await tick()
    wire.answer(0, 't1')
    give('/compact')
    await tick()
    give('a')
    ledger.turnEnded('compact-1', { how: 'complete' })
    expect(wire.writes[2]).toMatchObject({ texts: ['a'], queued: true })
    wire.writes[2]!.reply.reject(new Error('busy'))
    await tick()
    expect(said.at(-1)).toBe('error')
    expect(wire.interrupts).toEqual([])
    ledger.turnEnded('t1', { how: 'complete' })
    expect(said.filter((s) => s.startsWith('x:'))).toEqual(['x:accepted', 'x:complete'])
  })

  it('a blocking turn that fails to start lets what waited go, then says the refusal', async () => {
    const { wire, said, give } = await ready()
    give('/compact')
    await tick()
    give('a')
    await tick()
    wire.writes[0]!.reply.reject(new Error('no compact'))
    await tick()
    expect(said.slice(-3)).toEqual(['write:a', 'notice', 'error'])
  })
})

describe('a tool that takes input mid-turn: turns and receipts', () => {
  it('binds a tracked input to the turn the tool names, and completes it once that turn’s end is said', async () => {
    const { wire, ledger, said, observe } = await ready()
    void ledger.sendTracked('a', observe('a'))
    await tick()
    wire.answer(0, 't1')
    expect(said).toEqual(['write:a', 'a:accepted'])
    expect(ledger.steerable()).toBe('t1')
    ledger.turnEnded('t1', { how: 'complete' })
    expect(said.slice(-2)).toEqual(['turn_complete', 'a:complete'])
    expect(ledger.steerable()).toBeNull()
  })

  it('an answer that comes after its turn ended completes the input then, and does not bring the turn back for a Stop', async () => {
    const { wire, ledger, said, observe } = await ready()
    void ledger.sendTracked('a', observe('a'))
    await tick()
    ledger.turnEnded('before', { how: 'complete' })
    ledger.turnEnded('t1', { how: 'complete' })
    expect(said).not.toContain('a:complete')
    wire.answer(0, 't1')
    expect(said.slice(-1)).toEqual(['a:complete'])
    ledger.interrupt()
    expect(wire.interrupts).toEqual([])
  })

  it('a Stop fails tracked inputs at once and stops their turns; a turn named after it is stopped as ours, any other is the tool’s', async () => {
    const { wire, ledger, said, observe } = await ready()
    void ledger.sendTracked('a', observe('a')).catch(() => {})
    await tick()
    wire.answer(0, 't1')
    ledger.turnStarted('t1')
    void ledger.sendTracked('b', observe('b')).catch(() => {})
    await tick()
    ledger.interrupt()
    expect(said.filter((s) => s.includes(':fail'))).toHaveLength(2)
    expect(wire.interrupts).toEqual(['t1'])
    expect(wire.log).toEqual(['releaseCards'])
    wire.answer(1, 't2')
    expect(wire.interrupts).toEqual(['t1', 't2'])
    ledger.turnEnded('t2', { how: 'interrupted' })
    ledger.turnEnded('t3', { how: 'interrupted' })
    expect(said.filter((s) => s.startsWith('waiting_input'))).toEqual(['waiting_input:interrupted', `waiting_input:${INTERRUPTED_BY_TOOL}`])
  })

  it('a Stop with no turn running and nothing in flight says the stop itself, as no turn will', async () => {
    const { wire, ledger, said, give } = await ready()
    ledger.stopByPerson()
    expect(wire.interrupts).toEqual([])
    expect(said).toEqual(['waiting_input:interrupted'])
    give('a')
    await tick()
    ledger.stopByPerson()
    expect(said).toEqual(['waiting_input:interrupted', 'write:a'])
  })

  it('a write refused after a Stop failed its tracked input says nothing more: that Stop already did', async () => {
    const { wire, ledger, events, observe } = await ready()
    void ledger.sendTracked('a', observe('a')).catch(() => {})
    await tick()
    ledger.interrupt()
    wire.writes[0]!.reply.reject(new Error('busy'))
    await tick()
    expect(events).toEqual([])
    expect(wire.log).toEqual(['releaseCards'])
  })

  it('a late answer for an input already completed changes nothing, even one that names no turn', async () => {
    const { wire, ledger, said, observe } = await ready()
    void ledger.sendTracked('a', observe('a'))
    await tick()
    ledger.taken(wire.writes[0]!.inputs, 't1')
    ledger.turnEnded('t1', { how: 'complete' })
    void ledger.sendTracked('b', observe('b')).catch(() => {})
    await tick()
    wire.answer(0, null)
    expect(said.filter((s) => s.startsWith('b:'))).toEqual([])
    expect(ledger.steerable()).toBeNull()
  })

  it('an answer that names no turn for a tracked input fails it, as nothing will say it finished, and stops no turn', async () => {
    const { wire, ledger, said, observe } = await ready()
    ledger.turnStarted('t1')
    void ledger.sendTracked('a', observe('a')).catch(() => {})
    await tick()
    wire.answer(0, null)
    expect(said.slice(-1)).toEqual(['a:fail Tool did not identify the turn accepting the parent note'])
    expect([wire.interrupts, wire.log]).toEqual([[], []])
  })

  it('late answers for several turns that already ended each complete their input, and bring none back for a Stop', async () => {
    const { wire, ledger, said, observe } = await ready()
    void ledger.sendTracked('a', observe('a'))
    void ledger.sendTracked('b', observe('b'))
    await tick()
    ledger.turnEnded('t1', { how: 'complete' })
    ledger.turnEnded('t2', { how: 'complete' })
    wire.answer(0, 't1')
    wire.answer(1, 't2')
    expect(said.filter((s) => s.endsWith(':complete'))).toEqual(['a:complete', 'b:complete'])
    expect(ledger.steerable()).toBeNull()
  })

  it('a turn named after a Stop is stopped quietly: a refusal means it had ended, and nothing runs to say "still running"', async () => {
    const { wire, ledger, events, observe } = await ready()
    void ledger.sendTracked('a', observe('a')).catch(() => {})
    await tick()
    ledger.interrupt()
    wire.refuseStop = 'no such turn'
    wire.answer(0, 't2')
    await tick()
    expect(wire.interrupts).toEqual(['t2'])
    expect(events).toEqual([])
  })

  it('an interrupt the tool made on its own completes the inputs of that turn', async () => {
    const { wire, ledger, said, observe } = await ready()
    void ledger.sendTracked('a', observe('a'))
    await tick()
    wire.answer(0, 't1')
    ledger.turnEnded('t1', { how: 'interrupted' })
    expect(said.slice(-2)).toEqual([`waiting_input:${INTERRUPTED_BY_TOOL}`, 'a:complete'])
  })

  it('says a Stop the tool refused as a notice, with the turn still running', async () => {
    const { wire, ledger, events, give } = await ready()
    give('a')
    await tick()
    ledger.turnStarted('t1')
    wire.refuseStop = 'not now'
    ledger.interrupt()
    await tick()
    expect(events.at(-1)).toMatchObject({ type: 'notice', text: expect.stringContaining('Could not stop: not now. The turn is still running.') })
  })

  it('a turn that failed fails its own tracked inputs with its error before the error is said, and leaves those of the next turn', async () => {
    const { wire, ledger, said, observe } = await ready()
    void ledger.sendTracked('a', observe('a')).catch(() => {})
    await tick()
    wire.answer(0, 't1')
    void ledger.sendTracked('b', observe('b')).catch(() => {})
    await tick()
    ledger.turnEnded('t1', { how: 'failed', error: { code: 'internal', message: 'model refused', retryable: false } })
    expect(said.slice(-2)).toEqual(['a:fail model refused', 'error'])
    wire.answer(1, 't2')
    ledger.turnEnded('t2', { how: 'complete' })
    expect(wire.interrupts).toEqual([])
    expect(said.slice(-2)).toEqual(['turn_complete', 'b:complete'])
  })

  it('a write the tool refused fails its own tracked input alone, and is an error of the session only while no turn runs', async () => {
    const { wire, ledger, events, said, observe, give } = await ready()
    give('a')
    await tick()
    wire.writes[0]!.reply.reject(new Error('busy'))
    await tick()
    expect(events.at(-1)).toMatchObject({ type: 'error', error: { message: 'refused: busy' } })
    void ledger.sendTracked('b', observe('b')).catch(() => {})
    await tick()
    wire.answer(1, 't1')
    void ledger.sendTracked('c', observe('c')).catch(() => {})
    await tick()
    wire.writes[2]!.reply.reject(new Error('busy'))
    await tick()
    expect(said.at(-1)).toBe('c:fail busy')
    expect([wire.interrupts, wire.log]).toEqual([[], []])
    ledger.turnEnded('t1', { how: 'complete' })
    expect(said.at(-1)).toBe('b:complete')
  })

  it('a write whose answer is lost after its turn began keeps the words and is no error: the tool runs them (#3141)', async () => {
    const { wire, ledger, events, give } = await ready()
    give('a', 'a')
    await tick()
    ledger.taken(wire.writes[0]!.inputs, 't1')
    wire.writes[0]!.reply.reject(new Error('no response'))
    await tick()
    expect(events).toEqual([])
  })

  it('a write the tool refused gives the person back their words, beside the error (#3141)', async () => {
    const { wire, events, give } = await ready()
    give('a notice\n\na', 'a')
    await tick()
    wire.writes[0]!.reply.reject(new Error('busy'))
    await tick()
    expect(events).toEqual([
      { type: 'notice', sessionId: 's1', level: 'warning', text: '1 message(s) got no turn from Tool and were not delivered — please resend', undelivered: ['a'] },
      expect.objectContaining({ type: 'error', error: expect.objectContaining({ message: 'refused: busy' }) }),
    ])
  })
})

describe('a tool that answers before it reads what it was handed (#3603)', () => {
  async function handedOver(turn = 't1') {
    const s = await ready()
    s.ledger.turnStarted(turn)
    s.give('a', 'a')
    await tick()
    s.ledger.handed(s.wire.writes[0]!.inputs, turn)
    s.wire.writes[0]!.reply.resolve(undefined)
    await tick()
    return s
  }
  const back = (events: readonly NormalizedEvent[]) => events.flatMap((e) => (e.type === 'notice' ? [e.undelivered] : []))

  it('a turn stopped before it read the input gives the words back, before it says the stop', async () => {
    const { ledger, said, events } = await handedOver()
    expect(ledger.waiting).toBe(1)
    ledger.stopByPerson()
    expect(back(events)).toEqual([])
    ledger.turnEnded('t1', { how: 'interrupted' })
    expect(said.slice(-2)).toEqual(['notice', 'waiting_input:interrupted'])
    expect(back(events)).toEqual([['a']])
    expect(ledger.waiting).toBe(0)
  })

  it('an input named as read just before the stop does not come back', async () => {
    const { ledger, wire, events } = await handedOver()
    ledger.stopByPerson()
    ledger.taken(wire.writes[0]!.inputs, 't1')
    ledger.turnEnded('t1', { how: 'interrupted' })
    await ledger.dispose()
    expect(back(events)).toEqual([])
  })

  it('an input named before the answer comes stays read', async () => {
    const { ledger, wire, events, give } = await ready()
    give('a', 'a')
    await tick()
    ledger.taken(wire.writes[0]!.inputs, 't1')
    ledger.handed(wire.writes[0]!.inputs, 't1')
    ledger.turnEnded('t1', { how: 'interrupted' })
    await ledger.dispose()
    expect(back(events)).toEqual([])
  })

  it('an answer that comes after its turn ended unread gives the words back then', async () => {
    const { ledger, wire, events, give } = await ready()
    ledger.turnStarted('t1')
    give('a', 'a')
    await tick()
    ledger.stopByPerson()
    ledger.turnEnded('t1', { how: 'interrupted' })
    expect(back(events)).toEqual([])
    ledger.handed(wire.writes[0]!.inputs, 't1')
    expect(back(events)).toEqual([['a']])
  })

  it('a session that closes with an unread input gives its words back as closed', async () => {
    const { ledger, events } = await handedOver()
    await ledger.dispose()
    expect(events.filter((e) => e.type === 'notice')).toEqual([expect.objectContaining({ undelivered: ['a'], closed: true })])
  })

  it('the end of another turn leaves it waiting', async () => {
    const { ledger, events } = await handedOver('t2')
    ledger.turnEnded('t1', { how: 'complete' })
    expect(back(events)).toEqual([])
    expect(ledger.waiting).toBe(1)
  })

  it.each([{ how: 'complete' }, { how: 'interrupted' }] as const)('a turn that ends by itself ($how) gives the person their words, says it did not read them, and counts a note as given', async (ending) => {
    const { wire, ledger, said, events, observe } = await handedOver()
    void ledger.sendTracked('note', observe('note')).catch(() => {})
    await tick()
    ledger.handed(wire.writes[1]!.inputs, 't1')
    ledger.turnEnded('t1', ending)
    expect(events.filter((e) => e.type === 'notice')).toEqual([expect.objectContaining({ undelivered: ['a'], text: '1 message(s) were not read before the turn ended and were not delivered — please resend' })])
    expect(said.filter((s) => s.startsWith('note:'))).toEqual(['note:accepted', 'note:complete'])
    expect(ledger.waiting).toBe(0)
  })

  it('a turn that fails gives the person their words, and fails a note it did not read, whether it was named before or after that', async () => {
    const { wire, ledger, said, events, observe } = await handedOver()
    for (const name of ['early', 'late']) void ledger.sendTracked(name, observe(name)).catch(() => {})
    await tick()
    ledger.handed(wire.writes[1]!.inputs, 't1')
    ledger.turnEnded('t1', { how: 'failed', error: { code: 'internal', message: 'no', retryable: true } })
    ledger.handed(wire.writes[2]!.inputs, 't1')
    expect(events.filter((e) => e.type === 'notice')).toEqual([expect.objectContaining({ undelivered: ['a'] })])
    expect(said.filter((s) => s.startsWith('early:') || s.startsWith('late:'))).toEqual(['early:fail no', 'late:fail no'])
    expect(ledger.waiting).toBe(0)
  })

  it('a note of an agent handed over after the Stop fails, so its sender can give it again', async () => {
    const { wire, ledger, said, observe } = await ready()
    ledger.turnStarted('t1')
    ledger.stopByPerson()
    void ledger.sendTracked('note', observe('note')).catch(() => {})
    await tick()
    ledger.handed(wire.writes[0]!.inputs, 't1')
    ledger.turnEnded('t1', { how: 'interrupted' })
    expect(said.filter((s) => s.startsWith('note:'))).toEqual(['note:fail The parent note was stopped before it finished'])
  })

  it('a message beside a note that was cancelled comes back when the turn stopped for the note ends unread', async () => {
    const { wire, ledger, events, observe, give } = await ready()
    give('/compact')
    await tick()
    ledger.turnStarted('compact-1')
    wire.writes[0]!.reply.resolve(undefined)
    void ledger.sendTracked('note', observe('note')).catch(() => {})
    give('a', 'a')
    ledger.turnEnded('compact-1', { how: 'complete' })
    ledger.interrupt()
    ledger.handed(wire.writes[1]!.inputs, 't1')
    expect(wire.interrupts).toEqual(['t1'])
    ledger.turnEnded('t1', { how: 'interrupted' })
    expect(back(events)).toEqual([['a']])
  })
})

describe('a tool that takes input mid-turn: the exit and the close', () => {
  const states = {
    'idle': async () => {},
    'a turn running': async (_w: Wire, l: MidTurnLedger) => l.turnStarted('t1'),
    'a write unanswered': async (_w: Wire, l: MidTurnLedger) => {
      l.send('a')
      await tick()
    },
    'a message sent in the same tick': async (_w: Wire, l: MidTurnLedger) => l.send('a'),
    'a blocking turn': async (w: Wire, l: MidTurnLedger) => {
      l.send('/compact')
      await tick()
      w.writes[0]!.reply.resolve(undefined)
      await tick()
    },
  }
  for (const [state, enter] of Object.entries(states)) {
    it(`an exit with ${state} is ${state === 'idle' ? 'sleep' : 'a crash'} (#1397)`, async () => {
      const { wire, ledger, events } = await ready()
      await enter(wire, ledger)
      ledger.exited(false, 'Tool exited (code 1)')
      expect(events.at(-1)).toEqual(
        state === 'idle'
          ? { type: 'session_live', sessionId: 's1', live: false, reason: 'asleep' }
          : { type: 'error', sessionId: 's1', error: { code: 'adapter_crashed', message: 'Tool exited (code 1)', retryable: true } },
      )
    })
  }

  it('an exit while it opens is a crash, and one this side caused says nothing; either way tracked inputs fail', async () => {
    const opening = setup()
    void opening.ledger.sendTracked('a', opening.observe('a')).catch(() => {})
    opening.ledger.exited(false, 'Tool exited (code 1)')
    expect(opening.said).toEqual(['a:fail The session process ended before the parent note finished', 'error'])
    expect(opening.wire.log).toEqual(['connectionEnded'])
    const closed = await ready()
    closed.ledger.exited(true, 'Tool exited (code 0)')
    expect(closed.events).toEqual([])
  })

  it('the close says what never went, wherever it waited', async () => {
    const opening = setup()
    opening.give('a')
    await opening.ledger.dispose()
    expect(opening.events).toEqual([expect.objectContaining({ type: 'notice', level: 'warning', text: expect.stringContaining('were still queued when the session closed') })])
    expect(opening.wire.log).toEqual(['connectionEnded', 'close'])
    const blocked = await ready()
    blocked.give('/compact')
    await tick()
    blocked.give('b')
    await tick()
    blocked.wire.writes[0]!.reply.resolve(undefined)
    await tick()
    const gone = deferred()
    blocked.wire.close = () => gone.promise
    const closing = blocked.ledger.dispose()
    expect(blocked.events.at(-1)).toMatchObject({ type: 'notice', level: 'warning', text: expect.stringContaining('were still queued when the session closed') })
    gone.resolve()
    await closing
    expect(blocked.events.filter((e) => e.type === 'notice')).toHaveLength(1)
  })

  it('what is sent while the close waits for the process goes back, and a tracked input fails (#3141)', async () => {
    const { wire, ledger, events, said, observe, give } = await ready()
    const closed = deferred()
    wire.close = () => closed.promise
    const closing = ledger.dispose()
    give('a', 'a')
    void ledger.sendTracked('note', observe('note')).catch(() => {})
    await tick()
    expect(wire.writes).toEqual([])
    expect(said[0]).toMatch(/^note:fail/)
    closed.resolve()
    await closing
    expect(events).toEqual([expect.objectContaining({ type: 'notice', undelivered: ['a'], closed: true })])
  })

  it('a message whose turn began beside a cancelled note does not go back at the close (#3141)', async () => {
    const { wire, ledger, events, observe, give } = await ready()
    give('/compact')
    await tick()
    ledger.turnStarted('compact-1')
    wire.writes[0]!.reply.resolve(undefined)
    void ledger.sendTracked('note', observe('note')).catch(() => {})
    give('a', 'a')
    ledger.turnEnded('compact-1', { how: 'complete' })
    ledger.interrupt()
    ledger.taken(wire.writes[1]!.inputs, 't1')
    await ledger.dispose()
    expect(events.filter((e) => e.type === 'notice')).toEqual([])
  })

  it('a write refused after a Stop cancelled the note beside it still gives the person their words (#3141)', async () => {
    const { wire, ledger, events, observe, give } = await ready()
    give('/compact')
    await tick()
    ledger.turnStarted('compact-1')
    void ledger.sendTracked('note', observe('note')).catch(() => {})
    give('a', 'a')
    ledger.turnEnded('compact-1', { how: 'complete' })
    ledger.interrupt()
    expect(wire.writes[1]!.texts).toEqual(['note', 'a'])
    wire.writes[1]!.reply.reject(new Error('busy'))
    await tick()
    expect(events.at(-1)).toMatchObject({ type: 'notice', undelivered: ['a'] })
  })

  it('an opening that finishes after the close (an answer read before the process exits) leaves it closed', async () => {
    const { wire, ledger, give } = setup()
    give('a')
    const closing = ledger.dispose()
    wire.opened.resolve()
    await closing
    await ledger.ready
    await tick()
    expect(ledger.closed).toBe(true)
    expect(wire.writes).toEqual([])
  })

  it('a tracked input sent in the same tick as the close fails and is not written', async () => {
    const { wire, ledger, said, observe } = await ready()
    void ledger.sendTracked('a', observe('a')).catch(() => {})
    await ledger.dispose()
    await tick()
    expect(said).toEqual(['a:fail The session process ended before the parent note finished'])
    expect(wire.writes).toEqual([])
  })
})

function ownInputs(policy: { ms?: number; inFlight?: boolean } = {}) {
  const said: string[] = []
  const answers: ReturnType<typeof deferred<unknown>>[] = []
  const wire: MidTurnWire = {
    label: 'Tool',
    interrupt: (_turn, tracked) => {
      said.push(`interrupt:${tracked}`)
      const answer = deferred<unknown>()
      answers.push(answer)
      return answer.promise
    },
    ...(policy.ms ? { stopConfirmMs: policy.ms } : {}),
    stopRefused: () => said.push('stopRefused'),
    idleStop: (tracked) => said.push(`idleStop:${tracked}`),
    releaseCards: (tracked) => said.push(`releaseCards:${tracked}`),
    inFlight: () => policy.inFlight ?? false,
    exitWords: 'gone with the process',
    connectionEnded: () => said.push('connectionEnded'),
  }
  const ledger = new MidTurnLedger('s1', (e) => {
    said.push(e.type === 'state_change' ? `${e.state}:${e.reason ?? ''}` : e.type === 'notice' ? `notice:${e.text}` : e.type === 'session_live' ? `live:${e.reason}` : e.type)
  }, wire)
  const observe = (name: string) => ({ accepted: () => said.push(`${name}:accepted`), complete: () => said.push(`${name}:complete`), fail: (e: Error) => said.push(`${name}:fail ${e.message}`) })
  return { said, answers, ledger, observe }
}

const usage: NormalizedEvent = { type: 'usage_update', sessionId: 's1', tokens: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheCreationTokens: 0 } }

describe('a tool that writes its own inputs, on the ledger with its policies', () => {
  it('is ready at once; an end said in its own events closes the turn, names its inputs meanwhile, and completes them after turn_complete', () => {
    const { said, ledger, observe } = ownInputs()
    expect(ledger.closed).toBe(false)
    const r = ledger.track(observe('a'), '00000000-0000-4000-8000-000000000001')
    expect(r.id).toBe('00000000-0000-4000-8000-000000000001')
    ledger.turnStarted('t')
    ledger.accept(r.id)
    expect(ledger.turnRunning).toBe(true)
    const named: (readonly string[] | null)[] = []
    const events: NormalizedEvent[] = [usage, { type: 'turn_complete', sessionId: 's1' }, { type: 'notice', sessionId: 's1', level: 'info', text: 'after' }]
    const watched = new MidTurnLedger('s2', () => named.push(watched.endingInputs), { label: 'Tool', interrupt: async () => {}, releaseCards: () => {}, connectionEnded: () => {} })
    watched.endSaid(events, undefined, ['host-name'])
    expect(named).toEqual([['host-name'], ['host-name'], ['host-name']])
    expect(watched.endingInputs).toBeNull()
    ledger.endSaid(events, [r.id], null)
    expect(ledger.turnRunning).toBe(false)
    expect(said).toEqual(['a:accepted', 'usage_update', 'turn_complete', 'a:complete', 'notice:after'])
  })

  it('two Stops are one wait: the bound is said once in every tool\'s words, the answers confirm nothing, and the turn\'s end does', async () => {
    vi.useFakeTimers()
    try {
      const { said, answers, ledger } = ownInputs({ ms: 10_000 })
      ledger.turnStarted('t')
      ledger.stopByPerson()
      ledger.stopByPerson()
      vi.advanceTimersByTime(10_000)
      expect(said.filter((x) => x.startsWith('notice'))).toEqual(['notice:Tool has not confirmed the stop; the turn may still be running.'])
      answers[0]!.resolve(undefined)
      answers[1]!.resolve(undefined)
      await vi.advanceTimersByTimeAsync(0)
      expect(said.filter((x) => x.startsWith('waiting_input'))).toEqual([])
      ledger.endSaid([], undefined, null)
      expect(said.filter((x) => x.startsWith('waiting_input'))).toEqual(['waiting_input:interrupted'])
      vi.advanceTimersByTime(20_000)
      expect(said.filter((x) => x.startsWith('notice'))).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('a refused Stop under a bound gives the turn its own ending back and says why, unless another Stop may still land', async () => {
    const { said, answers, ledger } = ownInputs({ ms: 10_000 })
    ledger.turnStarted('t')
    ledger.stopByPerson()
    ledger.stopByPerson()
    answers[0]!.reject(new Error('no'))
    await tick()
    expect(said).not.toContain('stopRefused')
    answers[1]!.reject(new Error('still no'))
    await tick()
    expect(said.slice(-2)).toEqual(['stopRefused', 'notice:Could not stop: still no. The turn is still running.'])
  })

  it('a tool that names its turns (Codex) gets the same bound and words; its turn\'s end, said or not, lets the Stop go', () => {
    vi.useFakeTimers()
    try {
      const { said, ledger } = ownInputs()
      ledger.turnStarted('t')
      ledger.stopByPerson()
      vi.advanceTimersByTime(10_000)
      expect(said.filter((x) => x.startsWith('notice'))).toEqual(['notice:Tool has not confirmed the stop; the turn may still be running.'])
      ledger.turnEnded('t', { how: 'interrupted' })
      ledger.turnStarted('u')
      ledger.stopByPerson()
      ledger.turnEnded('u', null)
      vi.advanceTimersByTime(20_000)
      expect(said.filter((x) => x.startsWith('notice'))).toHaveLength(1)
      ledger.turnStarted('v')
      ledger.stopByPerson()
      ledger.turnEnded('t', { how: 'complete' })
      ledger.turnStarted('v')
      vi.advanceTimersByTime(10_000)
      expect(said.filter((x) => x.startsWith('notice'))).toHaveLength(2)
      ledger.stopByPerson()
      ledger.exited(false, 'gone')
      vi.advanceTimersByTime(20_000)
      expect(said.filter((x) => x.startsWith('notice'))).toHaveLength(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('the interrupt\'s answer says nothing: only the turn\'s end does', async () => {
    const { said, answers, ledger } = ownInputs()
    ledger.turnStarted('t')
    ledger.stopByPerson()
    answers[0]!.resolve(undefined)
    await tick()
    expect(said).not.toContain('waiting_input:interrupted')
    ledger.turnEnded('t', { how: 'interrupted' })
    expect(said.at(-1)).toBe('waiting_input:interrupted')
  })

  it('the end said by the tool confirms a waiting Stop; a failure among its events lets it go without a word', () => {
    const a = ownInputs({ ms: 10_000 })
    a.ledger.turnStarted('t')
    a.ledger.stopByPerson()
    a.ledger.endSaid([], undefined, null)
    expect(a.said.at(-1)).toBe('waiting_input:interrupted')
    const b = ownInputs({ ms: 10_000 })
    b.ledger.turnStarted('t')
    b.ledger.stopByPerson()
    b.ledger.endSaid([{ type: 'error', sessionId: 's1', error: { code: 'internal', message: 'x', retryable: true } }], undefined, null)
    expect(b.said).not.toContain('waiting_input:interrupted')
  })

  it('a Stop tells the wire whether a tracked input waited, read before they fail; with no turn it tells the tool (`idleStop`) before it is said stopped', () => {
    const running = ownInputs({ ms: 10_000 })
    void running.ledger.track(running.observe('a')).done.catch(() => {})
    running.ledger.turnStarted('t')
    running.ledger.stopByPerson()
    expect(running.said).toEqual(['a:fail The parent note was stopped before it finished', 'releaseCards:true', 'interrupt:true'])
    const idle = ownInputs({ ms: 10_000 })
    idle.ledger.stopByPerson()
    expect(idle.said).toEqual(['releaseCards:false', 'idleStop:false', 'waiting_input:interrupted'])
  })

  it('an exit is a crash with the wire\'s own work in flight, read before the receipts fail, and asleep without; inputs fail in its words', () => {
    const busy = ownInputs({ inFlight: true })
    void busy.ledger.track(busy.observe('a')).done.catch(() => {})
    busy.ledger.exited(false, 'it crashed')
    expect(busy.said).toEqual(['a:fail gone with the process', 'connectionEnded', 'error'])
    const idle = ownInputs()
    idle.ledger.exited(false, 'it crashed')
    expect(idle.said).toEqual(['connectionEnded', 'live:asleep'])
  })

  it('the close says nothing more, and what waits fails only once the process is gone', () => {
    const { said, ledger, observe } = ownInputs()
    void ledger.track(observe('a')).done.catch(() => {})
    ledger.close()
    expect(ledger.closed).toBe(true)
    expect(said).toEqual([])
    ledger.lose()
    expect(said).toEqual([expect.stringMatching(/^a:fail/)])
  })
})
