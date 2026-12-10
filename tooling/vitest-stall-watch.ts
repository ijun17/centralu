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
 * A late tick has causes that need different fixes: the test kept the worker computing, or the worker
 * did not run, waiting in a synchronous call (a child process, a file a scanner holds) or stopped by a
 * starved or paging machine. The CPU time the worker used over the late tick tells computing from not
 * running, and the free memory at the report says whether the machine was short of it (#2770).
 */

export interface Stall {
  ms: number
  /** The test running when the loop was let go, or the file while it is collected */
  where: string
  /** Time since the worker's previous turn: the gap plus the tick it was due after */
  spanMs: number
  /** CPU time this worker used over `spanMs`: near it when it was computing, near 0 when it did not run */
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

export function stallMessage(s: Stall): string {
  const memory = `Free memory then: ${s.memory.freeMb} of ${s.memory.totalMb} MB.`
  const vitest = `Vitest stops waiting for its own messages after 60 s ("Timeout calling onTaskUpdate", #368)`
  const held = `the worker's event loop was held for ${seconds(s.ms)} at once in ${s.where}. `
  const used = `${seconds(s.cpuMs)} of CPU over the ${seconds(s.spanMs)} since its last turn`
  // Less CPU than half the span: the worker spent most of it not running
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
