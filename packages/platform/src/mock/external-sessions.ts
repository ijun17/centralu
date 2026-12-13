import { importedSessionIds, type ExternalSession, type ToolName } from '@cc/protocol/client'
import type { AgentPort } from '../ports/index.js'
import type { SessionStore } from './session-store.js'

export class ExternalSessionsMock {
  externalSessions: { supported: boolean; reason?: string; sessions: ExternalSession[] } = {
    supported: true,
    sessions: [],
  }
  externalHistory = new Map<string, { role: 'user' | 'assistant'; text: string }[]>()
  holdExternalSessions = false
  private readonly held: (() => void)[] = []
  releaseExternalSessions(): void {
    this.holdExternalSessions = false
    for (const go of this.held.splice(0)) go()
  }
  readonly agents: Pick<AgentPort, 'listExternalSessions'> = {
    listExternalSessions: async (_projectId: string, tool: ToolName, _limit = 30) => {
      if (this.holdExternalSessions) await new Promise<void>((go) => this.held.push(go))
      const known = importedSessionIds(this.store.sessions.values(), tool)
      return {
        ...this.externalSessions,
        sessions: this.externalSessions.sessions
          .filter((s) => s.tool === tool)
          .map((s) => ({
            ...s,
            imported: known.has(s.externalId),
            importedAs: known.get(s.externalId) ?? null,
          })),
      }
    },
  }

  constructor(
    private readonly store: SessionStore,
  ) {}
}
