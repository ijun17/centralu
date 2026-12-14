import type { CacheStats, ToolName, UsageHistory } from '@cc/protocol/client'
import type { AgentPort, MachineRef, UsageAnswer } from '../ports/index.js'

export class UsageMock {
  usageState: UsageAnswer = {
    supported: true,
    usage: { plan: 'max', windows: [], daily: [] },
  }
  machineUsage: Record<string, UsageAnswer> = {}
  toolUsage: Record<string, UsageAnswer> = {}
  settledUsage: Record<string, UsageAnswer> = {}
  settleDelayMs = 0
  usageCalls: { tool: ToolName; machine: string | null; settle: boolean; poll: boolean }[] = []
  cacheStats: Record<string, CacheStats> = {}
  usageHistoryState: UsageHistory = { by: 'session', readings: [], rows: [] }
  usageHistoryCalls: { by: string; groupBy: string; machine: string | null }[] = []
  usageHistoryError: string | null = null
  readonly agents: Pick<AgentPort, 'usage' | 'usageHistory'> = {
    usageHistory: async (range, machine) => {
      this.usageHistoryCalls.push({ by: range.by, groupBy: range.groupBy, machine: machine ?? null })
      if (this.usageHistoryError !== null) throw new Error(this.usageHistoryError)
      return { ...this.usageHistoryState, by: range.by }
    },
    usage: async (tool: ToolName, machine?: MachineRef, opts?: { settle?: boolean; poll?: boolean }) => {
      this.usageCalls.push({ tool, machine: machine ?? null, settle: opts?.settle === true, poll: opts?.poll === true })
      if (opts?.settle && this.settleDelayMs > 0) await new Promise((r) => setTimeout(r, this.settleDelayMs))
      const key = machine ? `${machine}.${tool}` : tool
      const cache = this.cacheStats[key]
      const answer = (opts?.settle && this.settledUsage[key]) || this.toolUsage[key] || ((machine && this.machineUsage[machine]) || this.usageState)
      return { ...answer, ...(cache ? { cache } : {}) }
    },
  }
}
