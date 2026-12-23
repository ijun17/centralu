import type { MiniappCallOutcome } from '../runtime/runtime.js'
import { DETACHED_KEEP_MS } from './miniapp-call-bounds.js'

const DETACHED_PER_SESSION = 50

export type DetachedRun = { sessionId: string; server: string; startedAt: number; outcome: MiniappCallOutcome | null }

const runKeyOf = (sessionId: string, runId: string) => `${sessionId}\0${runId}`

export class DetachedRuns {
  private readonly runs = new Map<string, DetachedRun>()

  of(sessionId: string, runId: string): DetachedRun | undefined {
    return this.runs.get(runKeyOf(sessionId, runId))
  }

  keep(runId: string, d: DetachedRun): void {
    const now = Date.now()
    for (const [id, x] of this.runs) {
      if (x.outcome && now - x.startedAt > DETACHED_KEEP_MS) this.runs.delete(id)
    }
    const mine = [...this.runs].filter(([, x]) => x.sessionId === d.sessionId)
    for (const [id, x] of mine.slice(0, Math.max(0, mine.length - DETACHED_PER_SESSION + 1))) {
      if (x.outcome) this.runs.delete(id)
    }
    this.runs.set(runKeyOf(d.sessionId, runId), d)
  }
}
