import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import type { NormalizedEvent } from '@cc/protocol'
import { InputHost } from '../../sessions/input-host.test-helpers.js'
import { CoreSession } from './ledger.js'
import type { CoreIo, RunningTurn, ToolWire, TurnEnding, TurnInput } from './seam.js'

class FakeProc extends EventEmitter {
  readonly stdin = new PassThrough()
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  readonly pid = 1
  exitCode: number | null = null
  signalCode: NodeJS.Signals | null = null
  killed = false
  constructor(readonly name: string) {
    super()
    this.stdin.on('finish', () => this.exit(0))
    this.stdin.resume()
  }
  stderrTail(): string {
    return `${this.name} last words`
  }
  kill(signal: NodeJS.Signals = 'SIGTERM'): boolean {
    this.killed = true
    if (signal === 'SIGKILL' || signal === 'SIGINT') this.exit(null, signal)
    return true
  }
  exit(code: number | null, signal: NodeJS.Signals | null = null): void {
    if (this.exitCode !== null || this.signalCode !== null) return
    this.exitCode = code
    this.signalCode = signal
    this.emit('exit', code, signal)
  }
}

class ScriptedWire implements ToolWire {
  readonly label = 'Tool'
  readonly log: string[] = []
  readonly writes: string[] = []
  readonly turnsSeen: RunningTurn[] = []
  readonly ios: CoreIo[] = []
  readonly questionOpen = () => this.asks

  constructor(private readonly asks = false) {}

  async open(io: CoreIo, resume: { externalId: string } | null): Promise<{ externalId: string | null }> {
    this.ios.push(io)
    return { externalId: resume?.externalId ?? 'conv-1' }
  }

  startTurn(input: TurnInput, turn: RunningTurn): void {
    const io = this.ios.at(-1)
    if (!io) throw new Error('no process')
    this.writes.push(`${input.text}@${(io.process as unknown as FakeProc).name}`)
    io.inputAccepted(input.id)
    if (!this.turnsSeen.includes(turn)) this.turnsSeen.push(turn)
  }

  interrupt(): void {
    this.log.push('interrupt')
  }

  turnOver(why?: string): void {
    this.log.push(why === undefined ? 'turnOver' : `turnOver:${why}`)
  }

  releaseCards(): void {
    this.log.push('releaseCards')
  }

  async close(opts: { turnRunning: boolean }): Promise<void> {
    this.log.push(`close:${opts.turnRunning}`)
  }

  end(ending: TurnEnding): void {
    this.turnsSeen.at(-1)?.end(ending)
  }
}

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r))
}

const SPEC = { command: 'tool', args: [], env: {} }

function world(opts: { stopConfirmMs?: number; questionOpen?: boolean } = {}) {
  const spawned: FakeProc[] = []
  const wire = new ScriptedWire(opts.questionOpen)
  const events: NormalizedEvent[] = []
  const host = new InputHost('s1', (e) => events.push(e))
  const session = host.handing(new CoreSession(
    {
      sessionId: 's1',
      inputs: host.inputs,
      resumeExternalId: null,
      spec: SPEC,
      start: {
        spawn: () => {
          const proc = new FakeProc(`p${spawned.length + 1}`)
          spawned.push(proc)
          return proc
        },
      },
      stopConfirmMs: opts.stopConfirmMs ?? 60_000,
    },
    (e) => {
      host.emit(e)
      if (e.type === 'error' && e.error.code === 'adapter_crashed') void session.dispose()
    },
    wire,
  ))
  return { wire, events, session, spawned }
}

function said(events: readonly NormalizedEvent[]): string[] {
  return events.flatMap((e) => {
    if (e.type === 'state_change') return [e.state === 'working' ? 'working' : `waiting:${e.reason ?? ''}`]
    if (e.type === 'turn_complete') return ['complete']
    if (e.type === 'session_live') return [`live:${e.reason ?? ''}`]
    if (e.type === 'error') return [e.error.code === 'adapter_crashed' ? 'crashed' : `error:${e.error.retryable}`]
    if (e.type === 'notice' && e.text.includes('still queued')) return ['handed back']
    return []
  })
}

type Action = { do: 'send' } | { do: 'stop' } | { do: 'end'; how: 'complete' | 'interrupted' | 'failed' | 'refused' } | { do: 'exit' } | { do: 'dispose' }

class Model {
  phase: 'ready' | 'closed' = 'ready'
  running: string[] | null = null
  stopAsked = false
  queue: string[] = []
  outcome = new Map<string, 'complete' | 'fail'>()
  said: string[] = []
  writes: string[] = []

  step(a: Action, name: string): void {
    switch (a.do) {
      case 'send':
        if (this.phase === 'closed') this.outcome.set(name, 'fail')
        else this.queue.push(name)
        break
      case 'stop':
        if (this.phase !== 'ready' || !this.running) break
        this.stopAsked = true
        for (const q of this.queue.splice(0)) this.outcome.set(q, 'fail')
        break
      case 'end':
        if (this.phase === 'ready' && this.running) this.end(a.how)
        break
      case 'exit':
        if (this.phase === 'closed') break
        this.phase = 'closed'
        if (this.running) for (const r of this.running) this.outcome.set(r, 'fail')
        this.said.push(this.running ? 'crashed' : 'live:asleep')
        for (const q of this.queue.splice(0)) this.outcome.set(q, 'fail')
        this.running = null
        break
      case 'dispose':
        if (this.phase === 'closed') break
        this.phase = 'closed'
        for (const q of [...this.queue.splice(0), ...(this.running ?? [])]) this.outcome.set(q, 'fail')
        this.running = null
    }
    this.drain()
  }

  private end(how: 'complete' | 'interrupted' | 'failed' | 'refused'): void {
    const inputs = this.running ?? []
    const failed = how === 'failed' || (how === 'interrupted' && this.stopAsked)
    this.said.push(how === 'complete' ? 'complete' : how === 'interrupted' ? `waiting:${this.stopAsked ? 'interrupted' : 'interrupted_by_tool'}` : `error:${how === 'failed'}`)
    for (const i of inputs) this.outcome.set(i, failed ? 'fail' : 'complete')
    this.running = null
    this.stopAsked = false
  }

  private drain(): void {
    while (this.phase === 'ready' && this.queue.length) {
      if (this.running) return
      const next = this.queue.shift() ?? ''
      if (!this.running) {
        this.running = []
        this.said.push('working')
      }
      this.running.push(next)
      this.writes.push(`${next}@p1`)
    }
  }
}

function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function actions(next: () => number, length: number): Action[] {
  const out: Action[] = []
  for (let i = 0; i < length; i++) {
    const r = next()
    if (r < 0.35) out.push({ do: 'send' })
    else if (r < 0.5) out.push({ do: 'stop' })
    else if (r < 0.85) out.push({ do: 'end', how: (['complete', 'interrupted', 'failed', 'refused'] as const)[Math.floor(next() * 4)] ?? 'complete' })
    else if (r < 0.95) out.push({ do: 'exit' })
    else out.push({ do: 'dispose' })
  }
  return out
}

const ENDINGS: Record<'complete' | 'interrupted' | 'failed' | 'refused', TurnEnding> = {
  complete: { how: 'complete' },
  interrupted: { how: 'interrupted' },
  failed: { how: 'failed', error: { code: 'internal', message: 'Tool: no answer', retryable: true }, inputError: new Error('no answer') },
  refused: { how: 'failed', error: { code: 'internal', message: 'Tool refused', retryable: false }, inputError: null },
}

async function runAgainstModel(seed: number): Promise<void> {
  const w = world()
  await w.session.ready
  const model = new Model()
  const outcome = new Map<string, 'complete' | 'fail'>()
  const steps = actions(rng(seed), 14)
  for (const [i, a] of steps.entries()) {
    const name = `m${i}`
    if (a.do === 'send') {
      w.session.sendTracked(name).then(
        () => outcome.set(name, 'complete'),
        () => outcome.set(name, 'fail'),
      )
    } else if (a.do === 'stop') w.session.interrupt()
    else if (a.do === 'end') w.wire.end(ENDINGS[a.how])
    else if (a.do === 'exit') {
      const live = w.spawned.at(-1)
      if (live && live.exitCode === null && live.signalCode === null) live.exit(1)
    } else await w.session.dispose()
    model.step(a, name)
    await settle()
  }
  const context = `seed ${seed}: ${JSON.stringify(steps)}`
  expect(said(w.events), context).toEqual(model.said)
  expect(w.wire.writes, context).toEqual(model.writes)
  expect(Object.fromEntries(outcome), context).toEqual(Object.fromEntries(model.outcome))
  await w.session.dispose()
}

describe('the ledger against its model', () => {
  it('keeps what it promises over random inputs, Stops, turn ends, exits and the close', async () => {
    for (let seed = 1; seed <= 150; seed++) await runAgainstModel(seed)
  })
})

describe('the ledger, case by case', () => {
  it('says a Stop the tool has not acted on, once its bound has passed, and nothing for one it ended in time', async () => {
    const w = world({ stopConfirmMs: 5 })
    await w.session.ready
    w.session.send('a')
    w.session.interrupt()
    w.session.interrupt()
    await new Promise((r) => setTimeout(r, 40))
    expect(w.events.filter((e) => e.type === 'notice')).toHaveLength(1)
    w.wire.end({ how: 'interrupted' })
    w.session.send('b')
    w.session.interrupt()
    w.wire.end({ how: 'interrupted' })
    await new Promise((r) => setTimeout(r, 40))
    expect(w.events.filter((e) => e.type === 'notice')).toHaveLength(1)
    expect(w.wire.log.filter((l) => l === 'interrupt')).toHaveLength(3)
    await w.session.dispose()
  })

  it('releases the cards on a Stop, at the turn’s end, on an exit and on the close; ends the calls a closed turn left open', async () => {
    const w = world()
    await w.session.ready
    w.session.send('a')
    w.session.interrupt()
    w.wire.end({ how: 'interrupted' })
    w.session.send('b')
    await w.session.dispose()
    expect(w.wire.log).toEqual([
      'interrupt',
      'releaseCards',
      'turnOver',
      'releaseCards',
      'releaseCards',
      'turnOver:Centralu stopped this session while the call ran',
      'close:true',
    ])
    const crashed = world()
    await crashed.session.ready
    crashed.spawned[0]?.exit(1)
    expect(crashed.wire.log).toEqual(['releaseCards'])
  })

  it("names the input the last turn took by the host's name, and accepts each as the wire writes it", async () => {
    const w = world()
    await w.session.ready
    const seen: string[] = []
    w.session.send('a', { id: 'name-a' })
    void w.session.sendTracked('b', { accepted: () => seen.push('b:accepted'), complete: () => seen.push('b:complete'), fail: () => seen.push('b:fail') })
    expect(seen).toEqual([])
    w.wire.end({ how: 'complete' })
    expect(w.session.turnInputs()).toEqual(['name-a'])
    expect(seen).toEqual(['b:accepted'])
    w.wire.end({ how: 'complete' })
    expect(w.session.turnInputs()).toEqual([])
    expect(seen).toEqual(['b:accepted', 'b:complete'])
    await w.session.dispose()
  })

  it('names the input each turn opens with while its working is handled, and none outside it', async () => {
    const w = world()
    await w.session.ready
    const starts: (readonly string[] | null)[] = []
    const push = w.events.push.bind(w.events)
    w.events.push = (...es: NormalizedEvent[]) => {
      for (const e of es) if (e.type === 'state_change' && e.state === 'working') starts.push(w.session.turnStartInputs())
      return push(...es)
    }
    w.session.send('a', { id: 'name-a' })
    w.wire.end({ how: 'complete' })
    void w.session.sendTracked('b', undefined, { id: 'name-b' }).catch(() => {})
    w.wire.end({ how: 'complete' })
    w.session.send('c')
    expect(starts).toEqual([['name-a'], ['name-b'], [expect.any(String)]])
    expect(w.session.turnStartInputs()).toBeNull()
    await w.session.dispose()
  })

  it("puts the process's last words in a crash, after the marker that keeps them from being read as the turn's failure", async () => {
    const w = world()
    await w.session.ready
    w.session.send('a')
    w.spawned[0]?.exit(3)
    expect(w.events.find((e) => e.type === 'error')).toMatchObject({ error: { code: 'adapter_crashed', message: 'Tool exited (code 3). stderr: p1 last words', retryable: true } })
  })

  it('takes a failed start and the exit after it as one end', async () => {
    const w = world()
    await w.session.ready
    w.spawned[0]?.emit('error', new Error('spawn tool ENOENT'))
    w.spawned[0]?.exit(1)
    expect(said(w.events)).toEqual(['live:asleep'])
  })

  it('a crash while opening is a crash, not sleep', async () => {
    const wire = new ScriptedWire()
    let started: FakeProc | undefined
    wire.open = async (io) => {
      started = io.process as unknown as FakeProc
      started.exit(1)
      throw new Error('Tool exited')
    }
    const events: NormalizedEvent[] = []
    const session = new CoreSession({ sessionId: 's1', resumeExternalId: null, spec: SPEC, start: { spawn: () => new FakeProc('p1') } }, (e) => events.push(e), wire)
    await expect(session.ready).rejects.toThrow('Tool exited')
    expect(said(events)).toEqual(['crashed'])
    expect(started?.exitCode).toBe(1)
  })

  it('is not opened by a tool that ended while it was opening, also when the wire did not notice (#3376)', async () => {
    const wire = new ScriptedWire()
    wire.open = async (io) => {
      ;(io.process as unknown as FakeProc).exit(1)
      return { externalId: 'conv-1' }
    }
    const session = new CoreSession({ sessionId: 's1', resumeExternalId: null, spec: SPEC, start: { spawn: () => new FakeProc('p1') } }, () => {}, wire)
    await expect(session.ready).rejects.toThrow('Tool ended while it was opening')
  })

  it('fails what is sent to a closed session, with no event', async () => {
    const w = world()
    await w.session.ready
    await w.session.dispose()
    await expect(w.session.sendTracked('late')).rejects.toThrow('Tool session is closed')
    expect(w.events).toEqual([])
  })

  it('closing says which words of the person went with the process, and names no other sender’s (#3111)', async () => {
    const closing = async (origin?: { kind: 'human' }) => {
      const w = world()
      await w.session.ready
      w.session.send('one')
      w.session.send('two', origin && { origin })
      await w.session.dispose()
      return w.events.filter((e) => e.type === 'notice')
    }
    expect(await closing({ kind: 'human' })).toEqual([expect.objectContaining({ undelivered: ['two'], closed: true })])
    const [other] = await closing()
    expect(other).toBeDefined()
    expect(other).not.toHaveProperty('closed')
  })

  it('a Stop says what it dropped as a warning, gives the person back their own words and not another sender’s, and rests in waiting_input (#2696)', async () => {
    const w = world()
    await w.session.ready
    w.session.send('one')
    w.session.send('mine', { origin: { kind: 'human' } })
    w.session.send('from another session')
    w.session.interrupt()
    w.wire.end({ how: 'interrupted' })
    await settle()
    expect(w.events.filter((e) => e.type === 'notice')).toEqual([
      { type: 'notice', sessionId: expect.any(String), level: 'warning', text: '2 message(s) were still queued when the turn stopped and were not delivered — please resend', undelivered: ['mine'] },
    ])
    expect(said(w.events)).toEqual(['working', 'handed back', 'waiting:interrupted'])
    await w.session.dispose()
  })

  it('gives back the person’s own words of a message that went with a notice, its files with them (#3141)', async () => {
    const w = world()
    await w.session.ready
    w.session.send('one')
    w.session.send('a notice\n\nsee this', { words: 'see this', attachments: [{ kind: 'file', path: 'src/a.ts', name: 'a.ts' }] })
    await w.session.dispose()
    expect(w.events.filter((e) => e.type === 'notice')).toEqual([expect.objectContaining({ undelivered: ['see this\n\n@src/a.ts'], closed: true })])
  })

  it('gives back a dropped message as the tool was given it, its files as @path lines, an attachment-only one without a blank start (#2696)', async () => {
    const w = world()
    await w.session.ready
    w.session.send('one')
    w.session.send('see this', { origin: { kind: 'human' }, attachments: [{ kind: 'file', path: 'src/a.ts', name: 'a.ts' }] })
    w.session.send('', { origin: { kind: 'human' }, attachments: [{ kind: 'image', path: '/tmp/shot.png', name: 'shot.png' }] })
    w.session.interrupt()
    w.wire.end({ how: 'interrupted' })
    await settle()
    expect(w.events.find((e) => e.type === 'notice')).toMatchObject({ undelivered: ['see this\n\n@src/a.ts', '@/tmp/shot.png'] })
    await w.session.dispose()
  })

  it('gives the person back what waited, before the error that says the process ended (#3141)', async () => {
    const w = world()
    await w.session.ready
    w.session.send('one')
    w.session.send('two', { origin: { kind: 'human' } })
    w.spawned[0]?.exit(1)
    await settle()
    expect(w.events.filter((e) => e.type === 'error' || e.type === 'notice')).toEqual([
      expect.objectContaining({ type: 'notice', level: 'warning', undelivered: ['two'], closed: true }),
      expect.objectContaining({ type: 'error', error: expect.objectContaining({ code: 'adapter_crashed', message: expect.not.stringContaining('message(s)') }) }),
    ])
  })

  it('fails the input a wire could not write, and goes on with the next', async () => {
    const w = world()
    await w.session.ready
    const start = w.wire.startTurn.bind(w.wire)
    w.wire.startTurn = (input, turn) => {
      if (input.text === 'bad') throw new Error('cannot write')
      start(input, turn)
    }
    await expect(w.session.sendTracked('bad')).rejects.toThrow('cannot write')
    w.session.send('good')
    expect(w.wire.writes).toEqual(['good@p1'])
    expect(said(w.events)).toEqual(['working', 'error:true', 'working'])
    await w.session.dispose()
  })

  it('an exit of its own is a crash in a turn and asleep when idle', async () => {
    const busy = world()
    await busy.session.ready
    busy.session.send('one')
    busy.spawned[0]?.exit(1)
    expect(said(busy.events)).toEqual(['working', 'crashed'])
    const idle = world()
    await idle.session.ready
    idle.spawned[0]?.exit(0)
    expect(said(idle.events)).toEqual(['live:asleep'])
  })
})

describe('a message of the person while a question is open', () => {
  it('interrupts the running turn, without dropping the queue', async () => {
    const disabled = world()
    await disabled.session.ready
    disabled.session.send('first')
    disabled.session.send('second', { origin: { kind: 'human' } })
    expect(disabled.wire.log).toEqual([])
    await disabled.session.dispose()

    const w = world({ questionOpen: true })
    await w.session.ready
    w.session.send('first')
    expect(w.wire.writes).toEqual(['first@p1'])
    expect(w.wire.log).toEqual([])

    w.session.send('auto', { origin: { kind: 'channel', server: 'centralu' } })
    expect(w.wire.log).toEqual([])

    w.session.send('second', { origin: { kind: 'human' } })
    expect(w.wire.log).toEqual(['interrupt', 'releaseCards'])
    expect(w.events.some((e) => e.type === 'error' && e.error.message.includes('still queued'))).toBe(false)

    w.wire.end({ how: 'interrupted' })
    await settle()

    expect(w.wire.writes).toEqual(['first@p1', 'auto@p1'])
    w.wire.end({ how: 'complete' })
    await settle()
    expect(w.wire.writes).toEqual(['first@p1', 'auto@p1', 'second@p1'])
    await w.session.dispose()
  })

  it('does so too when it went with a notice (#3141)', async () => {
    const w = world({ questionOpen: true })
    await w.session.ready
    w.session.send('first')
    w.session.send('a notice\n\nsecond', { words: 'second' })
    expect(w.wire.log).toEqual(['interrupt', 'releaseCards'])
    await w.session.dispose()
  })
})
