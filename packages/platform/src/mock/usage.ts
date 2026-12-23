import type { CacheStats, RpcResult, ToolName, UsageHistory } from '@cc/protocol/client'
import type { HostCalls } from '../ports/index.js'

export class UsageMock {
  usageState: RpcResult<'agents.usage'> = {
    supported: true,
    usage: { plan: 'max', windows: [], daily: [] },
  }
  machineUsage: Record<string, RpcResult<'agents.usage'>> = {}
  toolUsage: Record<string, RpcResult<'agents.usage'>> = {}
  settledUsage: Record<string, RpcResult<'agents.usage'>> = {}
  settleDelayMs = 0
  usageCalls: { tool: ToolName; machine: string | null; settle: boolean; poll: boolean }[] = []
  cacheStats: Record<string, CacheStats> = {}
  usageHistoryState: UsageHistory = { by: 'session', readings: [], rows: [] }
  usageHistoryCalls: { by: string; groupBy: string; machine: string | null }[] = []
  usageHistoryError: string | null = null
  readonly usage: Pick<HostCalls['usage'], 'history'> = {
    history: async ({ by, groupBy, machine }) => {
      this.usageHistoryCalls.push({ by, groupBy, machine: machine ?? null })
      if (this.usageHistoryError !== null) throw new Error(this.usageHistoryError)
      return { ...this.usageHistoryState, by }
    },
  }

  readonly agents: Pick<HostCalls['agents'], 'usage'> = {
    usage: async ({ tool, machine, settle = false, poll = false }) => {
      this.usageCalls.push({ tool, machine: machine ?? null, settle, poll })
      if (settle && this.settleDelayMs > 0) await new Promise((r) => setTimeout(r, this.settleDelayMs))
      const key = machine ? `${machine}.${tool}` : tool
      const cache = this.cacheStats[key]
      const answer = (settle && this.settledUsage[key]) || this.toolUsage[key] || ((machine && this.machineUsage[machine]) || this.usageState)
      return { ...answer, ...(cache ? { cache } : {}) }
    },
  }
}
