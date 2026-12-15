import { describe, expect, it } from 'vitest'
import { Drain } from '../drain.js'
import { createStallWatch, STALL_TICK_MS, type StallReading } from './stall-watch.js'

const T0 = Date.UTC(2026, 11, 15, 10, 7, 36)

function rig(calls?: Drain) {
  let due: (() => void) | null = null
  let reading: StallReading = { wallMs: T0, monoMs: 0, cpuMs: 0 }
  const lines: string[] = []
  const watch = createStallWatch({
    clock: { setTimeout: (fn) => ((due = fn), { cancel: () => (due = null) }) },
    read: () => reading,
    write: (l) => lines.push(l),
    ...(calls ? { calls } : {}),
  })
  watch.start()
  const fireAfter = (r: { wall: number; mono: number; cpu: number }) => {
    reading = { wallMs: reading.wallMs + r.wall, monoMs: reading.monoMs + r.mono, cpuMs: reading.cpuMs + r.cpu }
    const fn = due
    due = null
    fn?.()
  }
  return { watch, lines, fireAfter }
}

describe('stall watch (#2944)', () => {
  it('stays quiet while the loop wakes on time or less than a second late', () => {
    const { lines, fireAfter } = rig()
    fireAfter({ wall: STALL_TICK_MS, mono: STALL_TICK_MS, cpu: 3 })
    fireAfter({ wall: STALL_TICK_MS + 999, mono: STALL_TICK_MS + 999, cpu: 900 })
    expect(lines).toEqual([])
  })

  it('names a blocked loop when the process used the gap on CPU, with its start time', () => {
    const { lines, fireAfter } = rig()
    fireAfter({ wall: STALL_TICK_MS + 2_000, mono: STALL_TICK_MS + 2_000, cpu: 2_400 })
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain('stall: the event loop ran nothing for 2.0 s from 2026-12-15T10:07:36.500Z')
    expect(lines[0]).toContain('the process used 2.4 s of CPU, the monotonic clock moved 2.5 s, the wall clock 2.5 s: blocked: the host ran code')
    expect(lines[0]).toContain('running: none; last slow: none')
  })

  it('names a process that got no CPU across the gap', () => {
    const { lines, fireAfter } = rig()
    fireAfter({ wall: 154_000, mono: 154_000, cpu: 300 })
    expect(lines[0]).toContain('no CPU (suspended, throttled, or waiting in a sync call)')
  })

  it('names a machine that slept when the wall clock outran the monotonic one', () => {
    const { lines, fireAfter } = rig()
    fireAfter({ wall: 60_000, mono: STALL_TICK_MS, cpu: 0 })
    expect(lines[0]).toContain('ran nothing for 59.5 s')
    expect(lines[0]).toContain('the machine slept')
  })

  it('lists the calls running across the gap and the last slow ones by label', async () => {
    let now = 0
    const drain = new Drain(() => now)
    let release = () => {}
      const held = new Promise<void>((r) => (release = r))
    const slow = drain.track('rpc git.status', () => held)
    void drain.track('rpc agents.answerQuestion', () => new Promise<void>(() => {}))
    now = 1_500
    release()
    await slow
    now = 4_000
    const { lines, fireAfter } = rig(drain)
    fireAfter({ wall: 3_000, mono: 3_000, cpu: 3_000 })
    expect(lines[0]).toContain('running: rpc agents.answerQuestion (4.0 s)')
    expect(lines[0]).toContain(`last slow: rpc git.status 1.5 s ending ${new Date(1_500).toISOString()}`)
  })

  it('writes one line per stall and keeps watching after it', () => {
    const { lines, fireAfter } = rig()
    fireAfter({ wall: 5_000, mono: 5_000, cpu: 5_000 })
    fireAfter({ wall: STALL_TICK_MS, mono: STALL_TICK_MS, cpu: 1 })
    fireAfter({ wall: 3_000, mono: 3_000, cpu: 3_000 })
    expect(lines).toHaveLength(2)
  })

  it('stops scheduling once stopped', () => {
    const { watch, lines, fireAfter } = rig()
    watch.stop()
    fireAfter({ wall: 5_000, mono: 5_000, cpu: 0 })
    expect(lines).toEqual([])
  })
})
