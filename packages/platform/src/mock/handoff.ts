import type { SessionInfo, ToolName } from '@cc/protocol/client'
import type { AgentPort } from '../ports/index.js'
import type { SessionStore } from './session-store.js'
import { mockError } from './mock-error.js'

/** Handoff notes and records (#78, #102, #142), written to the host's data folder rather than the project */
export class HandoffMock {
  /** Path → text, kept apart from the project files (#142) */
  handoffNotes = new Map<string, string>()

  private placeHandoffNote(s: SessionInfo, text: string): string {
    const path = `/mock-data/handoff/${s.projectId}/${s.id}.md`
    this.handoffNotes.set(path, text)
    return path
  }
  readonly agents: Pick<AgentPort, 'exportHandoffRecord'> = {
    /** Placed where notes go, as on the host (#102, #142) */
    exportHandoffRecord: async (sessionId: string, toTool?: ToolName) => {
      const s = this.store.sessions.get(sessionId)
      if (!s) throw mockError(`Session not found: ${sessionId}`, 'session_not_found')
      const text = `# CentralU Handoff Record (automatic)\n\npredecessor "${s.name}" (${s.tool}${toTool ? ` → ${toTool}` : ''}) — mock record for ${sessionId}`
      return { text, path: this.placeHandoffNote(s, text) }
    },
  }

  constructor(
    private readonly store: SessionStore,
  ) {}
}
