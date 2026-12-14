export type View = 'focus' | 'grid' | 'assistant' | 'app' | 'report'

export type Onscreen = {
  focusedSessionId: string | null
  assistantId: string | null
  gridSessions: readonly string[]
  projectScreen?: readonly string[]
}

export function isOnScreen(view: View, sessionId: string, ctx: Onscreen): boolean {
  if (view === 'focus') return ctx.focusedSessionId ? ctx.focusedSessionId === sessionId : !!ctx.projectScreen?.includes(sessionId)
  if (view === 'assistant') return ctx.assistantId === sessionId
  if (view === 'app' || view === 'report') return false
  return ctx.gridSessions.includes(sessionId)
}
