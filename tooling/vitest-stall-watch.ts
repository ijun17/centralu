/**
 * **A test that holds its worker's event loop is named, not guessed at** (#368).
 *
 * Vitest's worker sends the main process a report as tests run (`onTaskUpdate`) and gives up on the
 * answer after 60 s, a limit no option changes. The answer can only be read when the worker's event
 * loop gets a turn, so synchronous work in a test (SQLite writes, `execFileSync`, a big
 * `JSON.stringify`) that runs for about a minute fails the whole run with one unhandled
 * `Error: [vitest-worker]: Timeout calling "onTaskUpdate"`, printed after every test has passed and
 * naming none of them. On windows-2022 that was the most frequent red `windows tests` job in
 * October 2026: the heavy-store fixture's seeds alone held a worker for 45 to 62 s.
 *
 * This watch ticks once a second on timers captured before any test can fake them, and measures
 * how late each tick is. A gap is time the loop was held. A long one is written to stderr with the
 * test that was running, and one long enough to put the run at risk fails that test, so the failure
 * points at the code that blocked instead of at vitest.
 *
 * A late tick has two causes that need opposite fixes: the test kept the worker busy, or something
 * outside stopped the whole worker (a starved or paging machine, a scanner holding a file). The CPU
 * time the worker used over the gap tells them apart, and the free memory at the report says whether
 * the machine was short of it (#2770).
 */

export interface Stall {
  ms: number
  /** The test running when the loop was let go, or the file while it is collected */
  where: string
  /** CPU time this worker used over the gap: near `ms` when it was busy, near 0 when it was stopped */
  cpuMs: number
  /** The machine's memory when the gap was reported */
  memory: { freeMb: number; totalMb: number }
}

export interface StallWatchOptions {
  /** A clock in milliseconds that tests cannot fake */
  now: () => number
  /** The test (or file) running right now */
  where: () => string
  /** CPU time this worker has used so far, in milliseconds */
  cpuMs: () => number
  memory: () => Stall['memory']
  /** How often the watch expects a turn */
  everyMs: number
  /** A gap at least this long is reported */
  reportMs: number
  /** A gap at least this long fails the test it happened in */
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

  /** One tick of the interval: how late it came is how long the loop was held */
  tick(): void {
    const now = this.o.now()
    const cpu = this.o.cpuMs()
    const held = now - this.last - this.o.everyMs
    const cpuMs = cpu - this.lastCpu
    this.last = now
    this.lastCpu = cpu
    if (held < this.o.reportMs) return
    const stall = { ms: held, where: this.o.where(), cpuMs, memory: this.o.memory() }
    this.o.report(stall)
    if (held >= this.o.failMs && (!this.worst || held > this.worst.ms)) this.worst = stall
  }

  /** Called after each test: the stall that should fail it, once */
  take(): Stall | undefined {
    // A stall that ended with this test's last synchronous step has not ticked yet
    this.tick()
    const worst = this.worst
    this.worst = undefined
    return worst
  }
}

export const STALL_REPORT_MS = 15_000
/** Vitest gives up at 60 s; failing here leaves room for the answer to be late for other reasons */
export const STALL_FAIL_MS = 45_000

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`

/** A worker that used less CPU than half the gap spent most of it stopped, not working */
export function heldByWorker(s: Stall): boolean {
  return s.cpuMs >= s.ms / 2
}

export function stallMessage(s: Stall): string {
  const memory = `Free memory then: ${s.memory.freeMb} of ${s.memory.totalMb} MB.`
  const vitest = `Vitest stops waiting for its own messages after 60 s ("Timeout calling onTaskUpdate", #368)`
  const held = `the worker's event loop was held for ${seconds(s.ms)} at once in ${s.where}. `
  if (heldByWorker(s))
    return (
      held +
      `The worker was busy: it used ${seconds(s.cpuMs)} of CPU in that time. ${memory} ${vitest}: ` +
      'give the loop a turn (await a setImmediate) between long synchronous steps.'
    )
  return (
    held +
    `The worker was stopped from outside: it used only ${seconds(s.cpuMs)} of CPU in that time, so the ` +
    `machine held it, not this test. ${memory} ${vitest}.`
  )
}
