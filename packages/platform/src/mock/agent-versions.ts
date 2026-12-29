import type { AgentVersions, SleepPolicy } from '@cc/protocol/client'
import { AGENT_UPDATE_LABEL, atRest, runsOlderCli } from '@cc/protocol/client'
import type { HostCalls } from '../ports/index.js'
import type { MockClock } from './clock.js'
import type { SessionStore } from './session-store.js'
import type { ToolsMock } from './tools.js'
import type { BackgroundTasksMock } from './background-tasks.js'
import type { SessionsMock } from './sessions.js'
import type { Emit } from './event-bus.js'

export class AgentVersionsMock {
  agentVersions: AgentVersions = { installed: {}, autoApply: true, checkedAt: null, notUpdated: {} }
  sleepPolicy: SleepPolicy = { afterMinutes: 15 }
  setInstalledVersions(installed: Record<string, string | null>): void {
    this.agentVersions = { ...this.agentVersions, installed: { ...installed }, checkedAt: this.clock.now() }
    this.emit({ type: 'agent_versions', status: { ...this.agentVersions, installed: { ...installed } } })
  }
  readonly agents: Pick<HostCalls['agents'], 'versions' | 'sleepPolicy' | 'setSleepPolicy' | 'setAutoApplyVersions' | 'applyVersions'> = {
    versions: async () => ({ ...this.agentVersions, installed: { ...this.agentVersions.installed } }),
    sleepPolicy: async () => ({ ...this.sleepPolicy }),
    setSleepPolicy: async ({ afterMinutes }) => {
      this.sleepPolicy = { afterMinutes }
      return { ...this.sleepPolicy }
    },
    setAutoApplyVersions: async ({ enabled }) => {
      this.agentVersions = { ...this.agentVersions, autoApply: enabled }
      this.emit({ type: 'agent_versions', status: { ...this.agentVersions } })
      return { ...this.agentVersions }
    },
    applyVersions: async () => {
      const restarted: string[] = []
      const busy: string[] = []
      for (const s of this.store.sessions.values()) {
        const to = this.agentVersions.installed[s.tool]
        const from = s.agentVersion
        if (!s.live || !to || !from || !runsOlderCli(from, to)) continue
        if (!atRest({ ...s, backgroundTasks: this.backgroundMock.backgroundOf(s.id) })) {
          busy.push(s.id)
          continue
        }
        this.sessionsMock.restarted.push(s.id)
        this.emit({ type: 'agent_version', sessionId: s.id, version: to })
        const label = this.toolsMock.detected.find((t) => t.name === s.tool)?.label ?? s.tool
        this.emit({ type: 'notice', sessionId: s.id, level: 'info', from: 'Centralu', label: AGENT_UPDATE_LABEL, text: `${label} restarted on ${to} (was ${from}). The conversation continues.` })
        restarted.push(s.id)
      }
      return { restarted, busy }
    },
  }

  constructor(
    private readonly clock: MockClock,
    private readonly emit: Emit,
    private readonly store: SessionStore,
    private readonly toolsMock: ToolsMock,
    private readonly backgroundMock: BackgroundTasksMock,
    private readonly sessionsMock: SessionsMock,
  ) {}
}
