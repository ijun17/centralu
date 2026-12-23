import type { ApprovalScope, RpcResult } from '@cc/protocol/client'
import type { HostCalls } from '../ports/index.js'
export class RulesMock {
  searchResults: { sessionId: string; seq: number; snippet: string }[] = []
  rulesList: RpcResult<'approvals.rules'> = []

  searchHold: Promise<void> | null = null
  searchMessagesError: string | null = null
  readonly messages: Pick<HostCalls['messages'], 'search'> = {
    search: async ({ query }) => {
      await this.searchHold
      if (this.searchMessagesError !== null) throw new Error(this.searchMessagesError)
      return this.searchResults.filter((r) => r.snippet.includes(query))
    },
  }

  addRule(rule: { scope: ApprovalScope; matcher: string; decision: string; projectId?: string | null; sessionId?: string | null }): void {
    const id = this.rulesList.reduce((max, r) => Math.max(max, r.id), 0) + 1
    this.rulesList.push({ id, createdAt: Date.now(), projectId: null, sessionId: null, ...rule })
  }

  readonly approvals: HostCalls['approvals'] = {
    rules: async () => [...this.rulesList],
    deleteRule: async ({ id }) => {
      this.rulesList = this.rulesList.filter((r) => r.id !== id)
    },
  }
}
