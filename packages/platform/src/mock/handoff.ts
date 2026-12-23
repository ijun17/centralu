import { HANDOFF_FROM_ELSEWHERE, handoffOpening, heirSettings, isAssistantKind, usableDefaults, type SessionInfo, type ToolName } from '@cc/protocol/client'
import type { HostCalls } from '../ports/index.js'
import type { SessionStore } from './session-store.js'
import type { ProjectStore } from './project-store.js'
import type { Emit } from './event-bus.js'
import { mockError } from './mock-error.js'

export class HandoffMock {
  handoffNotes = new Map<string, string>()
  handoffUnknown = false

  private placeHandoffNote(s: SessionInfo, text: string): string {
    const path = `/mock-data/handoff/${s.projectId ?? 'assistant'}/${s.id}.md`
    this.handoffNotes.set(path, text)
    return path
  }
  readonly agents: Pick<HostCalls['agents'], 'exportHandoffRecord' | 'handoff'> = {
    exportHandoffRecord: async ({ sessionId, toTool }) => {
      const s = this.store.sessions.get(sessionId)
      if (!s) throw mockError(`Session not found: ${sessionId}`, 'session_not_found')
      const text = `# CentralU Handoff Record (automatic)\n\npredecessor "${s.name}" (${s.tool}${toTool ? ` → ${toTool}` : ''}) — mock record for ${sessionId}`
      return { text, path: this.placeHandoffNote(s, text) }
    },
    handoff: async ({ sessionId, tool, deleteOld }) => {
      if (this.handoffUnknown) throw mockError('Unknown method: agents.handoff')
      const s = this.store.sessions.get(sessionId)
      if (!s) throw mockError(`Session not found: ${sessionId}`, 'session_not_found')
      const assistant = s.projectId === null && isAssistantKind(s.kind)
      if (!s.projectId && !assistant) throw mockError(HANDOFF_FROM_ELSEWHERE)
      return { heir: await this.replace(s, tool, true, assistant || deleteOld === true) }
    },
  }

  readonly assistant: Pick<HostCalls['assistant'], 'reset'> = {
    reset: async () => {
      const s = [...this.store.sessions.values()].find((x) => x.projectId === null && isAssistantKind(x.kind))
      if (!s) throw mockError('There is no Assistant to reset')
      return this.replace(s, s.tool, false, true)
    },
  }

  private async replace(s: SessionInfo, tool: ToolName, keeps: boolean, deleteOld: boolean): Promise<SessionInfo> {
    const { agents, sessions } = this.host()
    const record = keeps ? await agents.exportHandoffRecord({ sessionId: s.id, toTool: tool }) : null
    const opening = record && {
      initialPrompt: handoffOpening(s.name, record.text, record.path),
      handoff: { from: s.name, note: record.text, fromSessionId: s.id, ...(deleteOld ? { removesOriginal: true } : {}) },
    }
    const projectId = s.projectId
    const project = this.projectStore.list.find((p) => p.id === projectId)
    const created = projectId
      ? await agents.createSession({
          projectId,
          cwd: project?.path ?? '',
          ...heirSettings(s, tool, await usableDefaults(project?.defaultModels[tool], () => agents.models({ tool }))),
          ...opening,
        })
      : this.newAssistant(heirSettings(s, tool, { model: null, effort: null }))
    if (!projectId) this.emit({ type: 'session_created', sessionId: created.id, session: structuredClone(created) })
    await sessions.rename({ sessionId: created.id, name: s.name })
    this.handedOff(s.id, created.id)
    this.emit({ type: 'session_handed_off', sessionId: s.id, to: created.id })
    if (deleteOld) {
      await sessions.setStarred({ sessionId: s.id, starred: false })
      await agents.deleteSession({ sessionId: s.id, deleteExternal: true })
    }
    return { ...(this.store.sessions.get(created.id) ?? created) }
  }

  constructor(
    private readonly store: SessionStore,
    private readonly projectStore: ProjectStore,
    private readonly host: () => Pick<HostCalls, 'agents' | 'sessions'>,
    private readonly emit: Emit,
    private readonly handedOff: (from: string, to: string) => void,
    private readonly newAssistant: (settings: ReturnType<typeof heirSettings>) => SessionInfo,
  ) {}
}
