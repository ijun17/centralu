import { gridSessionIds, type SessionSummary } from '@cc/core'
import { errorMessage, gridWithSuccessor, handoffOpening, type ProjectInfo, type SessionInfo, type ToolName } from '@cc/protocol/client'
import type { Platform } from '@cc/platform/ports'
import type { AppState, StoreGet, StoreSet } from '../state.js'
import { sessionFromInfo } from '../sessionList.js'
import { unknownMethod } from '../unknownMethod.js'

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
    if (session.worktree) {
      set({ toast: 'Worktree sessions cannot hand off yet — merge or delete them first' })
      return
    }
    if (!markReplacing(set, get, sessionId, 'handoff')) return
    try {
      try {
        const { heir } = await s.platform.agents.handoff({ sessionId, ...opts })
        if (!project) {
          set((st) => withHeir(st, heir))
        } else {
          set((st) => ({
            ...withHeir(st, heir),
            projects: st.projects[project.id] ? { ...st.projects, [project.id]: { ...st.projects[project.id]!, defaultTool: opts.tool } } : st.projects,
          }))
          get().focusSession(heir.id, gridSessionIds(get().gridPanels).includes(heir.id) ? { preferGrid: true, toReply: true } : undefined)
        }
      } catch (e) {
        if (!unknownMethod(e) || !project) throw e
        await handoffInSteps(s.platform, get, session, project, opts)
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

async function handoffInSteps(
  platform: Platform,
  get: StoreGet,
  session: SessionSummary,
  project: ProjectInfo,
  { tool: heirTool, deleteOld }: { tool: ToolName; deleteOld: boolean },
): Promise<void> {
  const sessionId = session.id
  const record = await platform.agents.exportHandoffRecord({ sessionId, toTool: heirTool })

  const sameTool = heirTool === session.tool
  const info = await get().createSession(project.id, {
    tool: heirTool,
    model: sameTool ? (session.model ?? undefined) : undefined,
    effort: sameTool ? (session.effort ?? undefined) : undefined,
    verbosity: sameTool ? (session.verbosity ?? undefined) : undefined,
    serviceTier: sameTool ? (session.serviceTier ?? undefined) : undefined,
    permissionPreset: session.permissionPreset,
    initialPrompt: handoffOpening(session.name, record.text, record.path),
    handoff: { from: session.name, note: record.text, fromSessionId: sessionId, ...(deleteOld ? { removesOriginal: true } : {}) },
  })
  await get().rename(info.id, session.name)

  const grid = gridWithSuccessor(get().gridPanels, sessionId, info.id)
  if (grid) {
    await get().setGridPanels(grid)
    get().focusSession(info.id, { preferGrid: true, toReply: true })
  }

  if (deleteOld) {
    if (session.starred) await platform.sessions.setStarred({ sessionId, starred: false })
    await platform.agents.deleteSession({ sessionId, deleteWorktree: false, deleteExternal: true })
  }
}
