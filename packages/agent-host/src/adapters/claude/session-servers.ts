import type { McpServerConfig } from '@anthropic-ai/claude-agent-sdk'
import type { CreateSessionOpts } from '../contract.js'
import { CENTRALU_MCP_NAME, centraluMcp } from './centralu-mcp.js'

export type ServersHost = {
  readonly sessionId: string
  readonly opts: CreateSessionOpts
}

export class ClaudeServers {
  centraluToolsServer: ReturnType<typeof centraluMcp> | null = null

  constructor(private readonly host: ServersHost) {}

  load(): void {
    const { opts } = this.host
    if (opts.centraluTools) {
      this.centraluToolsServer = centraluMcp(opts.centraluTools)
    }
  }

  mcpServers(): Record<string, McpServerConfig> {
    return this.centraluToolsServer ? { [CENTRALU_MCP_NAME]: this.centraluToolsServer } : {}
  }
}
