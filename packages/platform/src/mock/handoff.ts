import { HANDOFF_FROM_ELSEWHERE, handoffOpening, heirSettings, usableDefaults, type SessionInfo, type ToolName } from '@cc/protocol/client'
import type { AgentPort } from '../ports/index.js'
import type { SessionStore } from './session-store.js'
import type { ProjectStore } from './project-store.js'
import type { Emit } from './event-bus.js'
import { mockError } from './mock-error.js'

/** Handoff notes and records (#78, #102, #142), written to the host's data folder rather than the project */
export class HandoffMock {
  /** Path → text, kept apart from the project files (#142) */
  handoffNotes = new Map<string, string>()
  /** As an older host or linked machine without `agents.handoff`: the window takes the steps itself */
  handoffUnknown = false

  private placeHandoffNote(s: SessionInfo, text: string): string {
    const path = `/mock-data/handoff/${s.projectId}/${s.id}.md`
    this.handoffNotes.set(path, text)
    return path
  }
  readonly agents: Pick<AgentPort, 'exportHandoffRecord' | 'handoff'> = {
    /** Placed where notes go, as on the host (#102, #142) */
    exportHandoffRecord: async (sessionId: string, toTool?: ToolName) => {
      const s = this.store.sessions.get(sessionId)
      if (!s) throw mockError(`Session not found: ${sessionId}`, 'session_not_found')
      const text = `# CentralU Handoff Record (automatic)\n\npredecessor "${s.name}" (${s.tool}${toTool ? ` → ${toTool}` : ''}) — mock record for ${sessionId}`
      return { text, path: this.placeHandoffNote(s, text) }
    },
    // As HandoffFlow.forWindow, in its order: the successor, its name, its grid panel, the event, then the original's star and archive
    handoff: async (sessionId: string, { tool, deleteOld }: { tool: ToolName; deleteOld: boolean }) => {
      if (this.handoffUnknown) throw mockError('Unknown method: agents.handoff')
      const s = this.store.sessions.get(sessionId)
      if (!s) throw mockError(`Session not found: ${sessionId}`, 'session_not_found')
      const projectId = s.projectId
      if (!projectId) throw mockError(HANDOFF_FROM_ELSEWHERE)
      const port = this.port()
      const record = await port.exportHandoffRecord(sessionId, tool)
      const project = this.projectStore.list.find((p) => p.id === projectId)
      const created = await port.createSession({
        projectId,
        cwd: project?.path ?? '',
        ...heirSettings(s, tool, await usableDefaults(project?.defaultModels[tool], () => port.models(tool))),
        initialPrompt: handoffOpening(s.name, record.text, record.path),
        handoff: { from: s.name, note: record.text, fromSessionId: sessionId, ...(deleteOld ? { removesOriginal: true } : {}) },
      })
      await port.rename(created.id, s.name)
      this.handedOff(sessionId, created.id)
      this.emit({ type: 'session_handed_off', sessionId, to: created.id })
      if (deleteOld) {
        await port.setStarred(sessionId, false)
        await port.deleteSession(sessionId, false, true)
      }
      return { heir: { ...(this.store.sessions.get(created.id) ?? created) } }
    },
  }

  constructor(
    private readonly store: SessionStore,
    private readonly projectStore: ProjectStore,
    /** The platform's own port, read at each call: a test that replaces one of its calls is followed here too */
    private readonly port: () => Pick<AgentPort, 'exportHandoffRecord' | 'createSession' | 'rename' | 'setStarred' | 'deleteSession' | 'models'>,
    private readonly emit: Emit,
    /** As `SessionLayout.handedOff`: the successor takes the original's panel in the stored grid */
    private readonly handedOff: (from: string, to: string) => void,
  ) {}
}
