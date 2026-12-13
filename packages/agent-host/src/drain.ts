import { raceTimeout } from './timing.js'

export class DrainCut extends Error {
  readonly retryable = true
  constructor(message: string) {
    super(message)
    this.name = 'DrainCut'
  }
}

export const REFUSED_MESSAGE =
  'Centralu is restarting the agent host and is not taking new calls for a moment. Try again in a few seconds.'

function cutMessage(boundMs: number): string {
  const s = Math.round(boundMs / 100) / 10
  return (
    `Centralu restarted the agent host and stopped waiting for this call after ${s}s. ` +
    'It may or may not have finished. Check its effect, then call it again if it is needed.'
  )
}

type Entry = { label: string; cut: (e: DrainCut) => void }

export type DrainReport = {
  waitedFor: number
  cut: string[]
  ms: number
}

export class Drain {
  private readonly inflight = new Set<Entry>()
  private refusing = false
  private idle: (() => void)[] = []

  get draining(): boolean {
    return this.refusing
  }

  get running(): number {
    return this.inflight.size
  }

  track<T>(label: string, run: () => Promise<T>): Promise<T> {
    if (this.refusing) return Promise.reject(new DrainCut(REFUSED_MESSAGE))
    return new Promise<T>((resolve, reject) => {
      let settled = false
      const settle = (): boolean => {
        if (settled) return false
        settled = true
        this.inflight.delete(entry)
        if (this.inflight.size === 0) for (const r of this.idle.splice(0)) r()
        return true
      }
      const entry: Entry = { label, cut: (e) => settle() && reject(e) }
      this.inflight.add(entry)
      Promise.resolve()
        .then(run)
        .then(
          (v) => settle() && resolve(v),
          (e: unknown) => settle() && reject(e),
        )
    })
  }

  async drain(boundMs: number): Promise<DrainReport> {
    this.refusing = true
    const t0 = Date.now()
    const waitedFor = this.inflight.size
    if (waitedFor === 0) return { waitedFor, cut: [], ms: 0 }
    const finished = await raceTimeout(
      new Promise<true>((r) => this.idle.push(() => r(true))),
      boundMs,
      false,
    )
    const cut: string[] = []
    if (!finished) {
      for (const e of [...this.inflight]) {
        cut.push(e.label)
        e.cut(new DrainCut(cutMessage(boundMs)))
      }
    }
    return { waitedFor, cut, ms: Date.now() - t0 }
  }
}

export const hostDrain = new Drain()

export function drainToolResult(e: DrainCut): { content: { type: 'text'; text: string }[]; isError: true } {
  return { content: [{ type: 'text', text: e.message }], isError: true }
}
