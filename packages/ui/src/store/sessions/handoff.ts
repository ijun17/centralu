import { gridSessionIds } from '@cc/core'
import { errorMessage, handoffOpening } from '@cc/protocol/client'
import type { AppState, StoreGet, StoreSet } from '../state.js'

// Handing a session off to a fresh one (#78, #102, #142).

/** A re-entry guard: a second call on the same session would birth two sessions */
const handoffInFlight = new Set<string>()

type HandoffActions = Pick<
  AppState,
  | 'handoffSession'
>

export const handoffActions = (set: StoreSet, get: StoreGet): HandoffActions => ({
  async handoffSession(sessionId, opts) {
    const s = get()
    const session = s.sessions[sessionId]
    const project = session?.projectId ? s.projects[session.projectId] : null
    if (!s.platform || !session || !project || handoffInFlight.has(sessionId)) return
    const { tool: heirTool, deleteOld } = opts
    // A worktree session cannot hand off yet. A session with worktree children can (#561): they outlive it
    if (session.worktree) {
      set({ toast: 'Worktree sessions cannot hand off yet — merge or delete them first' })
      return
    }
    handoffInFlight.add(sessionId)
    try {
      /*
       * The host builds the note from its record (#78), asking the agent nothing, places it (#142) and returns its path
       * only after writing this handoff's text, so a file a past failure left is never delivered (#104). `text` is only
       * for the preview; the full text goes in the successor's record (#102).
       */
      const record = await s.platform.agents.exportHandoffRecord(sessionId, heirTool)

      // Every setting carries over (#37), except tool-specific ones when the tool changes: they would fail creation or
      // be silently wrong
      const sameTool = heirTool === session.tool
      const info = await get().createSession(session.projectId!, {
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
      // stays, as the grid holds the work running now
      const grid = get().gridPanels
      if (gridSessionIds(grid).includes(sessionId)) {
        await get().setGridPanels(
          grid.map((p) => (p.kind === 'session' && p.sessionId === sessionId ? { kind: 'session', sessionId: info.id } : p)),
        )
        get().focusSession(info.id, { preferGrid: true })
      }

      /*
       * Nothing is cleaned up here (#106): whether the note was read cannot be observed, and a first turn that dies at
       * once would leave a path to a file gone for good. The host cleans up only at deletion and startup
       * (`sweepOrphanHandoffNotes`).
       */

      if (deleteOld) {
        // Destruction comes last — if this fails, both sessions are left standing (better than half deleted). The person chose to
        // replace it, so its star, which the heir took over, does not hold it (#2633)
        if (session.starred) await s.platform.agents.setStarred(sessionId, false)
        await s.platform.agents.deleteSession(sessionId, false, true)
      }
      set({ toast: `Handed off: ${session.name}` })
    } catch (e) {
      set({ toast: `Handoff failed: ${errorMessage(e)}` })
    } finally {
      handoffInFlight.delete(sessionId)
    }
  },
})
