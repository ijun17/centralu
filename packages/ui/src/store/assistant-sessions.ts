import type { SessionSummary } from '@cc/core'
import { isAssistantKind } from '@cc/protocol/client'
import type { AppState } from './state.js'

type Known = Pick<AppState, 'sessions' | 'assistantId'>

function assistantGroup({ sessions, assistantId }: Known, s: SessionSummary): 'current' | 'earlier' | null {
  if (s.projectId || s.appId || s.machine || isAssistantKind(s.kind) || !s.askedBy) return null
  const asker = sessions[s.askedBy]
  if (s.askedBy === assistantId || (asker && isAssistantKind(asker.kind) && !asker.machine)) return 'current'
  return asker ? null : 'earlier'
}

export function assistantSessions(known: Known): Record<'current' | 'earlier', SessionSummary[]> {
  const of = (group: 'current' | 'earlier') => Object.values(known.sessions).filter((s) => assistantGroup(known, s) === group)
  return { current: of('current'), earlier: of('earlier') }
}

export function assistantOnScreen(s: Known & Pick<AppState, 'view' | 'focusedSessionId'>): boolean {
  if (s.view === 'assistant') return true
  const open = s.view === 'focus' && s.focusedSessionId ? s.sessions[s.focusedSessionId] : undefined
  return !!open && assistantGroup(s, open) !== null
}

export function assistantPanelShown(s: Parameters<typeof assistantOnScreen>[0]): boolean {
  return assistantOnScreen(s) && Object.values(s.sessions).some((x) => assistantGroup(s, x) !== null)
}
