import type { McpServerConfig } from '@anthropic-ai/claude-agent-sdk'
import type { CreateSessionOpts } from '../contract.js'
import { appCallOf } from '../tool-titles.js'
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

  noteAppCalls(msg: unknown): void {
    const apps = this.host.opts.apps
    const m = msg as { type?: string; message?: { content?: unknown } }
    if (!apps || (m.type !== 'assistant' && m.type !== 'user') || !Array.isArray(m.message?.content)) return
    for (const b of m.message.content as { type?: string; id?: unknown; name?: unknown; input?: unknown; tool_use_id?: unknown }[]) {
      if (b?.type === 'tool_use' && typeof b.id === 'string' && typeof b.name === 'string') {
        const call = appCallOf({ name: b.name }, b.input)
        if (call) apps.noteCall(b.id, call.app, call.tool, call.args)
      } else if (b?.type === 'tool_result' && typeof b.tool_use_id === 'string') {
        apps.callEnded(b.tool_use_id)
      }
    }
  }
}
