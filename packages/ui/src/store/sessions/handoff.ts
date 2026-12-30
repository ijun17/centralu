import { gridSessionIds, type SessionSummary } from '@cc/core'
import { errorMessage, handoffBar, type SessionInfo } from '@cc/protocol/client'
import type { AppState, StoreGet, StoreSet } from '../state.js'
import { sessionFromInfo } from '../sessionList.js'

const BARRED = {
  worktree: 'Worktree sessions cannot hand off yet.',
  notOrdinary: "Only a project's own sessions can be handed off.",
}

export function handoffBarred(s: Pick<AppState, 'assistantId'>, session: SessionSummary): string | null {
  const why = session.id === s.assistantId ? null : handoffBar(session)
  return why && BARRED[why]
}

function markReplacing(set: StoreSet, get: StoreGet, sessionId: string, doing: AppState['replacing'][string]): boolean {
  if (get().replacing[sessionId]) return false
  set((st) => ({ replacing: { ...st.replacing, [sessionId]: doing } }))
  return true
}

function unmarkReplacing(set: StoreSet, sessionId: string): void {
  set((st) => ({ replacing: Object.fromEntries(Object.entries(st.replacing).filter(([id]) => id !== sessionId)) }))
}

type HandoffActions = Pick<
  AppState,
  | 'handoffSession'
  | 'resetAssistant'
>

const withHeir = (st: AppState, heir: SessionInfo): Pick<AppState, 'sessions'> => ({
  sessions: { ...st.sessions, [heir.id]: sessionFromInfo(heir, st.sessions[heir.id]) },
})

export const handoffActions = (set: StoreSet, get: StoreGet): HandoffActions => ({
  async handoffSession(sessionId, opts) {
    const s = get()
    const session = s.sessions[sessionId]
    const project = session?.projectId ? s.projects[session.projectId] : null
    const assistant = sessionId === s.assistantId
    if (!s.platform || !session || !(project || assistant)) return
    const barred = handoffBarred(s, session)
    if (barred) {
      set({ toast: barred })
      return
    }
    if (!markReplacing(set, get, sessionId, 'handoff')) return
    try {
      const { heir } = await s.platform.agents.handoff({ sessionId, ...opts })
      if (!project) {
        set((st) => withHeir(st, heir))
      } else {
        set((st) => ({
          ...withHeir(st, heir),
          projects: st.projects[project.id] ? { ...st.projects, [project.id]: { ...st.projects[project.id]!, defaultTool: opts.tool } } : st.projects,
        }))
        get().focusSession(heir.id, gridSessionIds(get().gridPanels).includes(heir.id) ? { preferGrid: true } : undefined)
        get().askComposerFocus(heir.id)
      }
      set({ toast: `Handed off: ${session.name}` })
    } catch (e) {
      set({ toast: `Handoff failed: ${errorMessage(e)}` })
    } finally {
      unmarkReplacing(set, sessionId)
    }
  },

  async resetAssistant() {
    const { platform, assistantId } = get()
    if (!platform || !assistantId || !markReplacing(set, get, assistantId, 'reset')) return
    try {
      const heir = await platform.assistant.reset()
      set((st) => ({ ...withHeir(st, heir), toast: 'The Assistant was reset' }))
    } catch (e) {
      set({ toast: `Reset failed: ${errorMessage(e)}` })
    } finally {
      unmarkReplacing(set, assistantId)
    }
  },
})
