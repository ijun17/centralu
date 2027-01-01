import { performance } from 'node:perf_hooks'
import type { Drain } from '../drain.js'
import { familyOf } from '../os.js'
import type { OsClock } from '../os/port.js'
import { realOs } from '../os/real.js'

export const STALL_TICK_MS = 2_000
export const STALL_MS = 1_000
const RUNNING_SHOWN = 8
const SOME_CPU = 0.05

export type StallReading = { wallMs: number; monoMs: number; cpuMs: number; pageFaults: number; fsReads: number; switches: number }

export type StallWatchOptions = {
  clock?: Pick<OsClock, 'setTimeout'>
  read?: () => StallReading
  calls?: Pick<Drain, 'calls' | 'recentSlow'>
  write?: (line: string) => void
}

function processReading(): StallReading {
  const used = process.resourceUsage()
  return {
    wallMs: Date.now(),
    monoMs: performance.now(),
    cpuMs: (used.userCPUTime + used.systemCPUTime) / 1000,
    pageFaults: used.majorPageFault,
    fsReads: used.fsRead,
    switches: used.voluntaryContextSwitches,
  }
}

const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`
const iso = (at: number): string => new Date(at).toISOString()

function stallCause(wall: number, mono: number, cpu: number): string {
  if (wall - mono >= STALL_MS) return 'the machine slept (the wall clock moved further than the monotonic one)'
  if (cpu >= mono / 2) return 'blocked: the host ran code'
  if (cpu >= mono * SOME_CPU) return 'some CPU: the host ran code and waited in between, for example for the disk or for a CPU'
  return 'no CPU (suspended, throttled, or waiting in a sync call)'
}

const onWindows = familyOf() === 'windows'
const COUNTED = [
  ['pageFaults', onWindows ? 'page faults (memory only ones too)' : 'major page faults'],
  ['fsReads', onWindows ? 'read operations' : 'block reads'],
  ['switches', 'voluntary switches'],
] as const

function gapCounts(before: StallReading, after: StallReading): string {
  const shown = COUNTED.filter(([key]) => after[key] > 0).map(([key, name]) => `${after[key] - before[key]} ${name}`)
  return shown.length > 0 ? `; ${shown.join(', ')}` : ''
}

const holding = (heldMs: number | undefined): string => (heldMs === undefined ? '' : `, its first ${seconds(heldMs)} held the thread`)

export function stallLine(before: StallReading, after: StallReading, calls: Pick<Drain, 'calls' | 'recentSlow'> | undefined): string | null {
  const wall = after.wallMs - before.wallMs
  const mono = after.monoMs - before.monoMs
  const gap = Math.max(wall, mono)
  const late = gap - STALL_TICK_MS
  if (late < STALL_MS) return null
  const cpu = after.cpuMs - before.cpuMs
  const running = calls?.calls().slice(0, RUNNING_SHOWN).map((c) => `${c.label} (${seconds(c.ms)}${holding(c.heldMs)})`) ?? []
  const slow = calls?.recentSlow().map((c) => `${c.label} ${seconds(c.ms)} ending ${iso(c.endedAt)}${holding(c.heldMs)}`) ?? []
  return (
    `[agent-host] stall: the event loop ran nothing for ${seconds(late)} to ${seconds(gap)} after ${iso(before.wallMs)}; ` +
    `across it the process used ${seconds(cpu)} of CPU, the monotonic clock moved ${seconds(mono)}, the wall clock ${seconds(wall)}: ` +
    `${stallCause(wall, mono, cpu)}${gapCounts(before, after)}; running: ${running.join(', ') || 'none'}; last slow: ${slow.join(', ') || 'none'}`
  )
}

export function startStallWatch(opts: StallWatchOptions = {}) {
  const clock = opts.clock ?? realOs().clock
  const read = opts.read ?? processReading
  const write = opts.write ?? ((line: string) => console.error(line))
  let last = read()

  const tick = () => {
    const now = read()
    const line = stallLine(last, now, opts.calls)
    if (line) write(line)
    last = now
    clock.setTimeout(tick, STALL_TICK_MS)
  }

  clock.setTimeout(tick, STALL_TICK_MS)
}
