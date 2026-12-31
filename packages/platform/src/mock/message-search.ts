import type { HostCalls } from '../ports/index.js'

export class MessageSearchMock {
  searchResults: { sessionId: string; seq: number; snippet: string }[] = []
  searchHold: Promise<void> | null = null
  searchMessagesError: string | null = null
  readonly messages: Pick<HostCalls['messages'], 'search'> = {
    search: async ({ query }) => {
      await this.searchHold
      if (this.searchMessagesError !== null) throw new Error(this.searchMessagesError)
      return { list: this.searchResults.filter((r) => r.snippet.includes(query)) }
    },
  }
}
