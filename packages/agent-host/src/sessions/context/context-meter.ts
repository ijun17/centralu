import type { NormalizedEvent, SessionInfo } from '@cc/protocol'
import { inTurn } from '../../idle.js'

export const ESTIMATE_GAP_MS = 3_000

type State = { working: boolean; estimated: boolean; readThisTurn: boolean; compacted: boolean; owed: boolean; at: number }

export class ContextMeter {
  private readonly sessions = new Map<string, State>()

  constructor(private readonly now: () => number = Date.now) {}

  private state(id: string): State {
    let s = this.sessions.get(id)
    if (!s) this.sessions.set(id, (s = { working: false, estimated: false, readThisTurn: false, compacted: false, owed: false, at: 0 }))
    return s
  }

  stale(e: NormalizedEvent): boolean {
    if (e.type !== 'context_update' || e.exactness === 'estimate') return false
    const s = this.state(e.sessionId)
    const late = s.owed && !s.compacted
    s.owed = false
    s.compacted = false
    if (late) return s.working && s.estimated
    s.readThisTurn = true
    return false
  }

  observe(e: NormalizedEvent, m: SessionInfo, perRequest = false): NormalizedEvent | null {
    const s = this.state(m.id)
    if (e.type === 'session_deleted') {
      this.sessions.delete(m.id)
      return null
    }
    const working = inTurn(m.state)
    if (working && !s.working) {
      s.estimated = false
      s.readThisTurn = false
    }
    if (s.working && !working) s.owed = !s.readThisTurn
    s.working = working
    if (perRequest && e.type === 'compaction' && !e.failed) s.compacted = true
    if ((perRequest && !s.compacted) || e.type !== 'usage_update' || !e.request || e.request.agent !== undefined) return null
    if (!working || (s.readThisTurn && !s.compacted) || !m.context || m.context.window <= 0) return null
    const used = Math.min(m.context.window, e.request.inputTokens + e.request.cacheReadTokens + (e.request.cacheCreationTokens ?? 0))
    const now = this.now()
    if (used === 0 || used === m.context.used || now - s.at < ESTIMATE_GAP_MS) return null
    s.at = now
    s.estimated = true
    return {
      type: 'context_update',
      sessionId: m.id,
      used,
      window: m.context.window,
      exactness: 'estimate',
      ...(m.context.compactAt !== undefined ? { compactAt: m.context.compactAt } : {}),
    }
  }
}
