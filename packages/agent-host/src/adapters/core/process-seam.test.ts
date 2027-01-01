import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSpawnSpec } from '../contract.js'
import type { FrameRecorder } from '../frames/recorder.js'
import { fakeAgentCli, goneWithin, helperPid, killLeftovers, ownCli } from '../fake-agent-cli.test-helpers.js'
import { startToolProcess, stopToolProcess } from './tool-process.js'
import { SLOW } from '../../../../../tooling/test-timing.js'

vi.setConfig({ testTimeout: 30_000 * SLOW })

const recorded: string[] = []
const recorder: FrameRecorder = { frame: (direction, line) => recorded.push(`${direction}:${line}`), exit: () => recorded.push('exit') }
vi.mock('../frames/recorder.js', () => ({ frameRecorder: () => recorder }))
beforeEach(() => {
  recorded.length = 0
})

class FakeProc extends EventEmitter {
  readonly stdin = new PassThrough()
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  exitCode: number | null = null
  signalCode: NodeJS.Signals | null = null
  killed = false
  constructor(
    readonly log: string[],
    readonly name = 'p',
    endsOnEof = true,
  ) {
    super()
    this.stdin.on('finish', () => {
      log.push(`${name}:eof`)
      if (endsOnEof) this.exit(0)
    })
    this.stdin.resume()
  }
  kill(signal: NodeJS.Signals = 'SIGTERM'): boolean {
    this.log.push(`${this.name}:${signal}`)
    this.killed = true
    if (signal === 'SIGKILL') this.exit(null, signal)
    return true
  }
  exit(code: number | null, signal: NodeJS.Signals | null = null): void {
    if (this.exitCode !== null || this.signalCode !== null) return
    this.exitCode = code
    this.signalCode = signal
    this.emit('exit', code, signal)
  }
}

describe('starting a tool', () => {
  const spec: AgentSpawnSpec = { command: 'tool', args: ['serve'], cwd: '/work', env: {} }

  it('started here, ends with this host, whatever the tool asked (#1654 Q3: every tool)', () => {
    const specs: AgentSpawnSpec[] = []
    startToolProcess({ ...spec, endsWithHost: false }, { spawn: (s) => (specs.push(s), new FakeProc([])) })
    expect(specs).toEqual([{ ...spec, endsWithHost: true }])
  })

  it('hands the SDK’s abort signal to the local start, which kills the process on it (Claude)', () => {
    const specs: unknown[] = []
    const signal = new AbortController().signal
    startToolProcess({ ...spec, signal }, { spawn: (s) => (specs.push(s), new FakeProc([])) })
    expect(specs).toEqual([{ ...spec, signal, endsWithHost: true }])
  })

  it('records a session’s process before anyone reads it, and a lookup process not at all', () => {
    const tapped = new FakeProc([])
    startToolProcess(spec, { sessionId: 's1', spawn: () => tapped })
    tapped.stdout.write('{"a":1}\n')
    const plain = new FakeProc([])
    startToolProcess(spec, { spawn: () => plain })
    plain.stdout.write('{"b":1}\n')
    expect(recorded).toEqual(['in:{"a":1}'])
  })
})

describe('stopping a tool', () => {
  it('ends its stdin and waits: a tool that ends on that is not killed', async () => {
    const log: string[] = []
    await stopToolProcess(new FakeProc(log), { graceMs: 5_000 })
    expect(log).toEqual(['p:eof'])
  })

  it('kills the tree of a tool still there after the bound', async () => {
    const log: string[] = []
    await stopToolProcess(new FakeProc(log, 'p', false), { graceMs: 20 })
    expect(log).toEqual(['p:eof', 'p:SIGKILL'])
  })

  it('gives a look at its programs that does not answer a quarter of the bound, and kills no later than without one', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    try {
      const log: string[] = []
      const proc = Object.assign(new FakeProc(log, 'p', false), { noteTree: () => new Promise<void>(() => {}) })
      const stopped = stopToolProcess(proc, { graceMs: 2_000 })
      const pass = async (ms: number) => {
        await vi.advanceTimersByTimeAsync(ms)
        await new Promise((r) => setImmediate(r))
        return [...log]
      }
      expect(await pass(499)).toEqual([])
      expect(await pass(1)).toEqual(['p:eof'])
      expect(await pass(1_499)).toEqual(['p:eof'])
      expect(await pass(1)).toEqual(['p:eof', 'p:SIGKILL'])
      await stopped
    } finally {
      vi.useRealTimers()
    }
  })

  it('waits for nothing when the caller already saw it end', async () => {
    const proc = new FakeProc([], 'p', false)
    await stopToolProcess(proc, { graceMs: 60_000, exited: true })
    expect(proc.stdin.writableEnded).toBe(true)
    expect(proc.killed).toBe(false)
  })
})

describe('a real tool through the seam, on this OS', () => {
  const started: number[] = []
  afterEach(() => killLeftovers(started))

  it('is stopped with the helper it started, the tool ending on stdin’s end', async () => {
    const proc = startToolProcess({ ...fakeAgentCli(), env: process.env })
    const helper = await helperPid(proc.stdout)
    started.push(helper, ownCli(proc))
    await stopToolProcess(proc, { graceMs: 10_000 * SLOW })
    expect(proc.killed).toBe(false)
    expect(await goneWithin(proc.pid!, 10_000 * SLOW)).toBe(true)
    expect(await goneWithin(helper, 10_000 * SLOW)).toBe(true)
  })

  it('is stopped with the helper it started, the tool deaf to stdin’s end and to SIGTERM', async () => {
    const cli = fakeAgentCli({ ignoreTerm: true })
    const deaf = { command: cli.command, args: cli.args.map((a) => a.replace("process.stdin.on('end', () => process.exit(0))", '')) }
    const proc = startToolProcess({ ...deaf, env: process.env })
    const helper = await helperPid(proc.stdout)
    started.push(helper, ownCli(proc))
    await stopToolProcess(proc, { graceMs: 200 })
    expect(proc.killed).toBe(true)
    expect(await goneWithin(proc.pid!, 10_000 * SLOW)).toBe(true)
    expect(await goneWithin(helper, 10_000 * SLOW)).toBe(true)
  })
})
