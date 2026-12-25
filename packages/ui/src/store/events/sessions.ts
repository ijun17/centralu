import { SessionInfo, gridWithSuccessor, parseTolerant, type NormalizedEvent } from '@cc/protocol/client'
import { sessionPanelId, withPanel } from '@cc/core'
import type { StoreGet, StoreSet } from '../state.js'
import { noteMissed } from '../missedRows.js'
import { forgetSessions, liveEventWatchers, replayPendingEvents, sessionFromInfo } from '../sessionList.js'
import { withUndelivered } from '../sessions/send.js'

const handOf = (bySession: string | undefined, get: StoreGet): string => (bySession ? (get().sessions[bySession]?.name ?? 'A session') : 'Assistant')

export function sessionEvent(e: NormalizedEvent, sessionId: string, set: StoreSet, get: StoreGet): boolean {
  if (e.type === 'history_synced') {
    set((s) => noteMissed(s, [sessionId]))
    void get().loadHistory(sessionId, { rowsChanged: true })
    return true
  }

  if (e.type === 'settings_changed') {
    const cur0 = get().sessions[sessionId]
    if (!cur0) return true
    const what = [
      e.model !== cur0.model ? `model ${e.model ?? 'default'}` : null,
      e.effort !== cur0.effort ? `effort ${e.effort ?? 'default'}` : null,
      e.verbosity !== cur0.verbosity ? `verbosity ${e.verbosity ?? 'default'}` : null,
      (e.serviceTier ?? null) !== cur0.serviceTier ? `speed ${e.serviceTier ?? 'default'}` : null,
      e.permissionPreset && e.permissionPreset !== cur0.permissionPreset ? `permissions ${e.permissionPreset}` : null,
    ]
      .filter(Boolean)
      .join(' · ')
    set((s) => ({
      sessions: {
        ...s.sessions,
        [sessionId]: {
          ...s.sessions[sessionId]!,
          model: e.model,
          effort: e.effort,
          verbosity: e.verbosity,
          serviceTier: e.serviceTier ?? null,
          permissionPreset: e.permissionPreset ?? s.sessions[sessionId]!.permissionPreset,
        },
      },
      ...(what && e.by !== 'tool' && !e.person ? { toast: `${handOf(e.bySession, get)} changed ${cur0.name}: ${what}` } : {}),
    }))
    for (const touched of liveEventWatchers) {
      const fields = touched.get(sessionId)
      if (fields) for (const k of ['model', 'effort', 'verbosity', 'serviceTier', 'permissionPreset'] as const) fields.add(k)
    }
    return true
  }

  const back = e.type === 'notice' ? e.undelivered : undefined
  if (back?.length && get().sessions[sessionId]) set((s) => ({ drafts: withUndelivered(s.drafts, sessionId, back) }))
  return false
}

export function sessionListEvent(e: NormalizedEvent, sessionId: string, set: StoreSet, get: StoreGet): boolean {
  if (e.type === 'session_created') {
    const s = parseTolerant(SessionInfo, e.session) as SessionInfo | undefined
    const ok = typeof s === 'object' && s !== null && typeof s.id === 'string'
    const held = ok ? get().sessions[s.id] : undefined
    if (ok && held && held.projectId !== s.projectId) {
      const projectId = s.projectId
      set((st) => {
        const cur = st.sessions[s.id]
        return cur ? { sessions: { ...st.sessions, [cur.id]: { ...cur, projectId } } } : {}
      })
      return true
    }
    if (ok && !held) {
      set((st) => ({ sessions: { ...st.sessions, [s.id]: sessionFromInfo(s) } }))
      replayPendingEvents(get)
    }
    return true
  }

  if (e.type === 'session_starred') {
    set((s) => {
      const cur = s.sessions[sessionId]
      return cur ? { sessions: { ...s.sessions, [sessionId]: { ...cur, starred: e.starred } } } : {}
    })
    return true
  }

  if (e.type === 'session_handed_off') {
    const grid = gridWithSuccessor(get().gridPanels, sessionId, e.to)
    if (grid) set({ gridPanels: grid })
    if (get().assistantId === sessionId) set({ assistantId: e.to })
    return true
  }

  if (e.type === 'session_owner') {
    set((s) => {
      const cur = s.sessions[sessionId]
      if (!cur) return {}
      return { sessions: { ...s.sessions, [sessionId]: { ...cur, askedBy: e.askedBy, parentSessionId: e.parentSessionId } } }
    })
    return true
  }

  if (e.type === 'session_deleted') {
    const panelId = sessionPanelId(sessionId)
    const wasPanel = Object.values(get().projectPanels).some((saved) => saved.panels?.includes(panelId))
    set((s) => {
      const sessions = { ...s.sessions }
      delete sessions[sessionId]
      const projectPanels = Object.fromEntries(Object.entries(s.projectPanels).map(([pid, saved]) => [
        pid, saved.panels?.includes(panelId) ? withPanel([], saved, panelId, false) : saved,
      ]))
      return { sessions, ...forgetSessions(s, new Set([sessionId])), projectPanels }
    })
    if (wasPanel) get().saveWorkspace()
    get().pruneFoldedGroups()
    return true
  }
  return false
}
