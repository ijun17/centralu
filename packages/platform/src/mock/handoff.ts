import { HANDOFF_FROM_ELSEWHERE, handoffOpening, heirSettings, isAssistantKind, usableDefaults, type SessionInfo, type ToolName } from '@cc/protocol/client'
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
    const path = `/mock-data/handoff/${s.projectId ?? 'assistant'}/${s.id}.md`
    this.handoffNotes.set(path, text)
    return path
  }
  readonly agents: Pick<AgentPort, 'exportHandoffRecord' | 'handoff' | 'resetAssistant'> = {
    /** Placed where notes go, as on the host (#102, #142) */
    exportHandoffRecord: async (sessionId: string, toTool?: ToolName) => {
      const s = this.store.sessions.get(sessionId)
      if (!s) throw mockError(`Session not found: ${sessionId}`, 'session_not_found')
      const text = `# CentralU Handoff Record (automatic)\n\npredecessor "${s.name}" (${s.tool}${toTool ? ` → ${toTool}` : ''}) — mock record for ${sessionId}`
      return { text, path: this.placeHandoffNote(s, text) }
    },
    handoff: async (sessionId: string, { tool, deleteOld }: { tool: ToolName; deleteOld: boolean }) => {
      if (this.handoffUnknown) throw mockError('Unknown method: agents.handoff')
      const s = this.store.sessions.get(sessionId)
      if (!s) throw mockError(`Session not found: ${sessionId}`, 'session_not_found')
      // As the host (#2783): the Assistant hands off too, and the one before always goes
      const assistant = s.projectId === null && isAssistantKind(s.kind)
      if (!s.projectId && !assistant) throw mockError(HANDOFF_FROM_ELSEWHERE)
      return { heir: await this.replace(s, tool, true, assistant || deleteOld) }
    },
    // As HandoffFlow.resetAssistant (#2784): a new, empty Assistant with its settings, and the one before archived
    resetAssistant: async () => {
      const s = [...this.store.sessions.values()].find((x) => x.projectId === null && isAssistantKind(x.kind))
      if (!s) throw mockError('There is no Assistant to reset')
      return this.replace(s, s.tool, false, true)
    },
  }

  /** As HandoffFlow.replace, in its order: the successor, its name, its grid panel, the event, then the original's star and archive */
  private async replace(s: SessionInfo, tool: ToolName, keeps: boolean, deleteOld: boolean): Promise<SessionInfo> {
    const port = this.port()
    const record = keeps ? await port.exportHandoffRecord(s.id, tool) : null
    const opening = record && {
      initialPrompt: handoffOpening(s.name, record.text, record.path),
      handoff: { from: s.name, note: record.text, fromSessionId: s.id, ...(deleteOld ? { removesOriginal: true } : {}) },
    }
    const projectId = s.projectId
    const project = this.projectStore.list.find((p) => p.id === projectId)
    const created = projectId
      ? await port.createSession({
          projectId,
          cwd: project?.path ?? '',
          ...heirSettings(s, tool, await usableDefaults(project?.defaultModels[tool], () => port.models(tool))),
          ...opening,
        })
      : this.newAssistant(heirSettings(s, tool, { model: null, effort: null }))
    if (!projectId) this.emit({ type: 'session_created', sessionId: created.id, session: structuredClone(created) })
    await port.rename(created.id, s.name)
    this.handedOff(s.id, created.id)
    this.emit({ type: 'session_handed_off', sessionId: s.id, to: created.id })
    if (deleteOld) {
      await port.setStarred(s.id, false)
      await port.deleteSession(s.id, false, true)
    }
    return { ...(this.store.sessions.get(created.id) ?? created) }
  }

  constructor(
    private readonly store: SessionStore,
    private readonly projectStore: ProjectStore,
    /** The platform's own port, read at each call: a test that replaces one of its calls is followed here too */
    private readonly port: () => Pick<AgentPort, 'exportHandoffRecord' | 'createSession' | 'rename' | 'setStarred' | 'deleteSession' | 'models'>,
    private readonly emit: Emit,
    /** As `SessionLayout.handedOff`: the successor takes the original's panel in the stored grid */
    private readonly handedOff: (from: string, to: string) => void,
    /** `AssistantMock.make`: the Assistant's successor, with the settings it keeps */
    private readonly newAssistant: (settings: ReturnType<typeof heirSettings>) => SessionInfo,
  ) {}
}
