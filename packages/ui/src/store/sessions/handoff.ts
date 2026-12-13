import { gridSessionIds, type SessionSummary } from '@cc/core'
import { errorMessage, gridWithSuccessor, handoffOpening, type ProjectInfo, type SessionInfo, type ToolName } from '@cc/protocol/client'
import type { Platform } from '@cc/platform/ports'
import type { AppState, StoreGet, StoreSet } from '../state.js'
import { sessionFromInfo } from '../sessionList.js'

// Handing a session off to a fresh one (#78, #102, #142).

/**
 * The row's "Handing off…" mark from the person's confirm (#2786) and the re-entry guard at once: a second call on the same
 * session would birth two sessions. False when one already runs
 */
function markReplacing(set: StoreSet, get: StoreGet, sessionId: string, doing: AppState['replacing'][string]): boolean {
  if (get().replacing[sessionId]) return false
  set((st) => ({ replacing: { ...st.replacing, [sessionId]: doing } }))
  return true
}

/** The mark taken off: the call ended, refused or not; a session that went is gone from every list by then */
function unmarkReplacing(set: StoreSet, sessionId: string): void {
  set((st) => ({ replacing: Object.fromEntries(Object.entries(st.replacing).filter(([id]) => id !== sessionId)) }))
}

/** An older host, or a linked machine of an older build, has no `agents.handoff` (docs/protocol.md §4) */
const unknownMethod = (e: unknown): boolean => /^Unknown method\b/.test(errorMessage(e))

type HandoffActions = Pick<
  AppState,
  | 'handoffSession'
  | 'resetAssistant'
>

/** The heir a handoff or reset answered, over the row `session_created` registered, as `createSession` does (#2171) */
const withHeir = (st: AppState, heir: SessionInfo): Pick<AppState, 'sessions'> => ({
  sessions: { ...st.sessions, [heir.id]: sessionFromInfo(heir, st.sessions[heir.id]) },
})

export const handoffActions = (set: StoreSet, get: StoreGet): HandoffActions => ({
  async handoffSession(sessionId, opts) {
    const s = get()
    const session = s.sessions[sessionId]
    const project = session?.projectId ? s.projects[session.projectId] : null
    // The Assistant hands off too (#2783); its screen follows the heir on `session_handed_off`
    const assistant = sessionId === s.assistantId
    if (!s.platform || !session || !(project || assistant)) return
    // A worktree session cannot hand off yet. A session with worktree children can (#561): they outlive it
    if (session.worktree) {
      set({ toast: 'Worktree sessions cannot hand off yet — merge or delete them first' })
      return
    }
    if (!markReplacing(set, get, sessionId, 'handoff')) return
    try {
      try {
        /*
         * One call (R4): the host makes the successor, names it, moves its grid panel in the stored grid and says
         * `session_handed_off` (each window moves the panel on its screen, so it does not flicker) and, with `deleteOld`,
         * archives the original, on the session's own machine
         */
        const { heir } = await s.platform.agents.handoff(sessionId, opts)
        if (!project) {
          set((st) => withHeir(st, heir))
        } else {
          set((st) => ({
            ...withHeir(st, heir),
            // The pick becomes the project's default, as the host decides (`personsPick`, #2350); shown at once
            projects: st.projects[project.id] ? { ...st.projects, [project.id]: { ...st.projects[project.id]!, defaultTool: opts.tool } } : st.projects,
          }))
          get().focusSession(heir.id, gridSessionIds(get().gridPanels).includes(heir.id) ? { preferGrid: true, toReply: true } : undefined)
        }
      } catch (e) {
        // A host without `agents.handoff` cannot hand the Assistant off either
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
      const heir = await platform.agents.resetAssistant()
      set((st) => ({ ...withHeir(st, heir), toast: 'The Assistant was reset' }))
    } catch (e) {
      set({ toast: `Reset failed: ${errorMessage(e)}` })
    } finally {
      unmarkReplacing(set, assistantId)
    }
  },
})

/**
 * The same handoff taken step by step, for a host or linked machine without `agents.handoff`. It goes once
 * MIN_SUPPORTED_VERSION passes the release that has the method (docs/protocol.md §4).
 */
async function handoffInSteps(
  platform: Platform,
  get: StoreGet,
  session: SessionSummary,
  project: ProjectInfo,
  { tool: heirTool, deleteOld }: { tool: ToolName; deleteOld: boolean },
): Promise<void> {
  const sessionId = session.id
  /*
   * The host builds the note from its record (#78), asking the agent nothing, places it (#142) and returns its path
   * only after writing this handoff's text, so a file a past failure left is never delivered (#104). `text` is only
   * for the preview; the full text goes in the successor's record (#102).
   */
  const record = await platform.agents.exportHandoffRecord(sessionId, heirTool)

  // Every setting carries over (#37), except tool-specific ones when the tool changes: they would fail creation or
  // be silently wrong
  const sameTool = heirTool === session.tool
  const info = await get().createSession(project.id, {
    tool: heirTool,
    model: sameTool ? (session.model ?? undefined) : undefined,
    effort: sameTool ? (session.effort ?? undefined) : undefined,
    verbosity: sameTool ? (session.verbosity ?? undefined) : undefined,
    serviceTier: sameTool ? (session.serviceTier ?? undefined) : undefined,
    permissionPreset: session.permissionPreset,
    initialPrompt: handoffOpening(session.name, record.text, record.path),
    // The id tells the host's cleanup the note still has an owner (#106). A predecessor that goes next gives this
    // session all its children, which the note lists (#738)
    handoff: { from: session.name, note: record.text, fromSessionId: sessionId, ...(deleteOld ? { removesOriginal: true } : {}) },
  })
  await get().rename(info.id, session.name)

  // The successor takes the same grid index before the delete, so the panel does not flicker; even when the old one
  // stays, as the grid holds the work running now. A host without `agents.handoff` does not move it in its stored grid
  const grid = gridWithSuccessor(get().gridPanels, sessionId, info.id)
  if (grid) {
    await get().setGridPanels(grid)
    get().focusSession(info.id, { preferGrid: true, toReply: true })
  }

  /*
   * Nothing is cleaned up here (#106): whether the note was read cannot be observed, and a first turn that dies at
   * once would leave a path to a file gone for good. The host cleans up only at deletion and startup
   * (`sweepOrphanHandoffNotes`).
   */

  if (deleteOld) {
    // Destruction comes last — if this fails, both sessions are left standing (better than half deleted). The person chose to
    // replace it, so its star, which the heir took over, does not hold it (#2633)
    if (session.starred) await platform.agents.setStarred(sessionId, false)
    await platform.agents.deleteSession(sessionId, false, true)
  }
}
