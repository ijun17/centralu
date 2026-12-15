import { performance } from 'node:perf_hooks'
import type { Drain } from '../drain.js'
import type { OsClock } from '../os/port.js'
import { realOs } from '../os/real.js'

export const STALL_TICK_MS = 500
export const STALL_MS = 1_000
const RUNNING_SHOWN = 8

export type StallReading = { wallMs: number; monoMs: number; cpuMs: number }

export type StallWatchOptions = {
  clock?: Pick<OsClock, 'setTimeout'>
  read?: () => StallReading
  calls?: Pick<Drain, 'calls' | 'recentSlow'>
  write?: (line: string) => void
}

function processReading(): StallReading {
  const cpu = process.cpuUsage()
  return { wallMs: Date.now(), monoMs: performance.now(), cpuMs: (cpu.user + cpu.system) / 1000 }
}

const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`
const iso = (at: number): string => new Date(at).toISOString()

function stallCause(wall: number, mono: number, cpu: number): string {
  if (wall - mono >= STALL_MS) return 'the machine slept (the wall clock moved further than the monotonic one)'
  if (cpu >= mono / 2) return 'blocked: the host ran code'
  return 'no CPU (suspended, throttled, or waiting in a sync call)'
}

export function stallLine(before: StallReading, after: StallReading, calls: Pick<Drain, 'calls' | 'recentSlow'> | undefined): string | null {
  const wall = after.wallMs - before.wallMs
  const mono = after.monoMs - before.monoMs
  const late = Math.max(wall, mono) - STALL_TICK_MS
  if (late < STALL_MS) return null
  const cpu = after.cpuMs - before.cpuMs
  const running = calls?.calls().slice(0, RUNNING_SHOWN).map((c) => `${c.label} (${seconds(c.ms)})`) ?? []
  const slow = calls?.recentSlow().map((c) => `${c.label} ${seconds(c.ms)} ending ${iso(c.endedAt)}`) ?? []
  return (
    `[agent-host] stall: the event loop ran nothing for ${seconds(late)} from ${iso(before.wallMs + STALL_TICK_MS)}; ` +
    `across it the process used ${seconds(cpu)} of CPU, the monotonic clock moved ${seconds(mono)}, the wall clock ${seconds(wall)}: ` +
    `${stallCause(wall, mono, cpu)}; running: ${running.join(', ') || 'none'}; last slow: ${slow.join(', ') || 'none'}`
  )
}

export function createStallWatch(opts: StallWatchOptions = {}) {
  const clock = opts.clock ?? realOs().clock
  const read = opts.read ?? processReading
  const write = opts.write ?? ((line: string) => console.error(line))
  let timer: { cancel(): void } | null = null
  let last: StallReading | null = null

  const tick = () => {
    const now = read()
    const line = last ? stallLine(last, now, opts.calls) : null
    if (line) write(line)
    last = now
    timer = clock.setTimeout(tick, STALL_TICK_MS)
  }

  return {
    start(): void {
      if (timer) return
      last = read()
      timer = clock.setTimeout(tick, STALL_TICK_MS)
    },
    stop(): void {
      timer?.cancel()
      timer = null
      last = null
    },
  }
}
