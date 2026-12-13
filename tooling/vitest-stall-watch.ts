export interface Stall {
  ms: number
  where: string
  spanMs: number
  cpuMs: number
  memory: { freeMb: number; totalMb: number }
}

export interface StallWatchOptions {
  now: () => number
  where: () => string
  cpuMs: () => number
  memory: () => Stall['memory']
  everyMs: number
  reportMs: number
  failMs: number
  report: (stall: Stall) => void
}

export class StallWatch {
  private last: number
  private lastCpu: number
  private worst: Stall | undefined

  constructor(private readonly o: StallWatchOptions) {
    this.last = o.now()
    this.lastCpu = o.cpuMs()
  }

  tick(): void {
    const now = this.o.now()
    const cpu = this.o.cpuMs()
    const spanMs = now - this.last
    const held = spanMs - this.o.everyMs
    const cpuMs = cpu - this.lastCpu
    this.last = now
    this.lastCpu = cpu
    if (held < this.o.reportMs) return
    const stall = { ms: held, where: this.o.where(), spanMs, cpuMs, memory: this.o.memory() }
    this.o.report(stall)
    if (held >= this.o.failMs && (!this.worst || held > this.worst.ms)) this.worst = stall
  }

  take(): Stall | undefined {
    this.tick()
    const worst = this.worst
    this.worst = undefined
    return worst
  }
}

export const STALL_REPORT_MS = 15_000
export const STALL_FAIL_MS = 45_000

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`

export function stallMessage(s: Stall): string {
  const memory = `Free memory then: ${s.memory.freeMb} of ${s.memory.totalMb} MB.`
  const vitest = `Vitest stops waiting for its own messages after 60 s ("Timeout calling onTaskUpdate", #368)`
  const held = `the worker's event loop was held for ${seconds(s.ms)} at once in ${s.where}. `
  const used = `${seconds(s.cpuMs)} of CPU over the ${seconds(s.spanMs)} since its last turn`
  if (s.cpuMs >= s.spanMs / 2)
    return (
      held +
      `The worker was computing: it used ${used}. ${memory} ${vitest}: ` +
      'give the loop a turn (await a setImmediate) between long synchronous steps.'
    )
  return (
    held +
    `The worker was not running: it used only ${used}, so it waited in a ` +
    `synchronous call (a child process, a file) or the machine stopped it. ${memory} ${vitest}.`
  )
}
