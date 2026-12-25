import { afterEach, describe, expect, it, vi } from 'vitest'
import { Drain } from '../drain.js'
import { startStallWatch, STALL_TICK_MS, type StallReading } from './stall-watch.js'

const T0 = Date.UTC(2026, 11, 15, 10, 7, 36)

afterEach(() => vi.restoreAllMocks())

const COUNTS = { pageFaults: 0, fsReads: 0, switches: 0 }

function rig(calls?: Drain, start: Partial<typeof COUNTS> = {}) {
  let due: (() => void) | null = null
  let reading: StallReading = { wallMs: T0, monoMs: 0, cpuMs: 0, ...COUNTS, ...start }
  const lines: string[] = []
  startStallWatch({
    clock: { setTimeout: (fn) => ((due = fn), { cancel: () => (due = null) }) },
    read: () => reading,
    write: (l) => lines.push(l),
    ...(calls ? { calls } : {}),
  })
  const fireAfter = (r: { wall: number; mono: number; cpu: number } & Partial<typeof COUNTS>) => {
    const add = { ...COUNTS, ...r }
    reading = { wallMs: reading.wallMs + r.wall, monoMs: reading.monoMs + r.mono, cpuMs: reading.cpuMs + r.cpu, pageFaults: reading.pageFaults + add.pageFaults, fsReads: reading.fsReads + add.fsReads, switches: reading.switches + add.switches }
    const fn = due
    due = null
    fn?.()
  }
  return { lines, fireAfter }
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
    expect(lines[0]).toContain('stall: the event loop ran nothing for 2.0 s to 2.5 s after 2026-12-15T10:07:36.000Z')
    expect(lines[0]).toContain('the process used 2.4 s of CPU, the monotonic clock moved 2.5 s, the wall clock 2.5 s: blocked: the host ran code')
    expect(lines[0]).toContain('running: none; last slow: none')
  })

  it('names a process that got no CPU across the gap', () => {
    const { lines, fireAfter } = rig()
    fireAfter({ wall: 154_000, mono: 154_000, cpu: 300 })
    expect(lines[0]).toContain('no CPU (suspended, throttled, or waiting in a sync call)')
  })

  it('says some CPU from a twentieth of the gap up to half of it, where the host both ran code and waited (#3164)', () => {
    for (const [share, words] of [[0.5, 'blocked: the host ran code'], [0.49, 'some CPU: the host ran code and waited in between'], [0.05, 'some CPU'], [0.04, 'no CPU (']] as const) {
      const { lines, fireAfter } = rig()
      fireAfter({ wall: 10_000, mono: 10_000, cpu: 10_000 * share })
      expect(lines[0], String(share)).toContain(`the wall clock 10.0 s: ${words}`)
    }
  })

  it('counts what the process read and waited for across the gap, not before it, and leaves out what this OS never counts (#3164)', () => {
    const { lines, fireAfter } = rig(undefined, { pageFaults: 1_000, fsReads: 50 })
    fireAfter({ wall: 5_000, mono: 5_000, cpu: 1_500, pageFaults: 320, fsReads: 0 })
    fireAfter({ wall: 5_000, mono: 5_000, cpu: 1_500, switches: 7 })
    expect(lines[0]).toMatch(/for a CPU; 320 (major )?page faults[^,]*, 0 (read operations|block reads); running: none/)
    expect(lines[1]).toMatch(/for a CPU; 0 (major )?page faults[^,]*, 0 (read operations|block reads), 7 voluntary switches; running: none/)
  })

  it("reads the process's own use", () => {
    const lines: string[] = []
    let due = () => {}
    let wall = T0
    vi.spyOn(Date, 'now').mockImplementation(() => wall)
    const used = process.resourceUsage()
    vi.spyOn(process, 'resourceUsage')
      .mockReturnValueOnce({ ...used, majorPageFault: 1, fsRead: 2, voluntaryContextSwitches: 3 })
      .mockReturnValueOnce({ ...used, majorPageFault: 5, fsRead: 8, voluntaryContextSwitches: 12 })
    startStallWatch({ clock: { setTimeout: (fn) => ((due = fn), { cancel: () => {} }) }, write: (l) => lines.push(l) })
    wall += 60_000
    due()
    expect(lines[0]).toMatch(/the machine slept .*; 4 (major )?page faults[^,]*, 6 (read operations|block reads), 9 voluntary switches;/)
  })

  it('names a machine that slept when the wall clock outran the monotonic one', () => {
    const { lines, fireAfter } = rig()
    fireAfter({ wall: 60_000, mono: STALL_TICK_MS, cpu: 0 })
    expect(lines[0]).toContain('ran nothing for 59.5 s to 60.0 s')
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

  it('names the call that held the thread, still running or just ended (#3164)', async () => {
    let now = 0
    const drain = new Drain(() => now)
    const ended = drain.track('rpc git.status', async () => void (now += 1_500))
    await ended
    void drain.track('rpc files.tree', () => ((now += 4_800), new Promise<void>(() => {})))
    await Promise.resolve()
    const { lines, fireAfter } = rig(drain)
    fireAfter({ wall: 7_000, mono: 7_000, cpu: 3_000 })
    expect(lines[0]).toContain('running: rpc files.tree (4.8 s, its first 4.8 s held the thread)')
    expect(lines[0]).toContain(`last slow: rpc git.status 1.5 s ending ${new Date(1_500).toISOString()}, its first 1.5 s held the thread`)
  })

  it('writes one line per stall and keeps watching after it', () => {
    const { lines, fireAfter } = rig()
    fireAfter({ wall: 5_000, mono: 5_000, cpu: 5_000 })
    fireAfter({ wall: STALL_TICK_MS, mono: STALL_TICK_MS, cpu: 1 })
    fireAfter({ wall: 3_000, mono: 3_000, cpu: 3_000 })
    expect(lines).toHaveLength(2)
  })
})
