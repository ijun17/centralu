/** What the host remembers and lists: message search and permission rules */
export class RulesMock {
  searchResults: { sessionId: string; seq: number; snippet: string }[] = []
  rulesList: {
    id: number
    scope: string
    matcher: string
    decision: string
    createdAt: number
    projectId?: string | null
    sessionId?: string | null
  }[] = []

  /** A search answers only once this settles */
  searchHold: Promise<void> | null = null
  searchMessagesError: string | null = null
  readonly search = {
    messages: async (query: string) => {
      await this.searchHold
      if (this.searchMessagesError !== null) throw new Error(this.searchMessagesError)
      return this.searchResults.filter((r) => r.snippet.includes(query))
    },
  }

  /** Saves a permission rule as the host's store does (`addApprovalRule`), with the next id and the time it was made */
  addRule(rule: { scope: string; matcher: string; decision: string; projectId?: string | null; sessionId?: string | null }): void {
    const id = this.rulesList.reduce((max, r) => Math.max(max, r.id), 0) + 1
    this.rulesList.push({ id, createdAt: Date.now(), ...rule })
  }

  readonly rules = {
    list: async () => [...this.rulesList],
    remove: async (id: number) => {
      this.rulesList = this.rulesList.filter((r) => r.id !== id)
    },
  }
}
