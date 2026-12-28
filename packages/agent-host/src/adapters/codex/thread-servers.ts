import { bridgePath } from '../bridge-path.js'
import { CENTRALU_MCP_NAME } from '../contract/tool-contract.js'
import type { CreateSessionOpts } from '../contract.js'
import { CODEX_TOOL_TIMEOUT_SEC, repoFilesConfig } from './launch-config.js'

export type ServersHost = {
  readonly sessionId: string
  readonly opts: CreateSessionOpts
  request<T = unknown>(method: string, params?: unknown): Promise<T>
}

export class CodexServers {
  ownServer = false
  private mcpFailed = new Set<string>()

  constructor(private readonly host: ServersHost) {}

  async personsConfig(): Promise<Record<string, unknown>> {
    const projectFiles = Object.keys(repoFilesConfig(this.host.opts)).length === 0
    try {
      const res = await this.host.request<{ config?: Record<string, unknown> }>('config/read', projectFiles ? { cwd: this.host.opts.cwd } : {})
      return res?.config ?? {}
    } catch {
      return {}
    }
  }

  async mcpConfig(): Promise<Record<string, unknown>> {
    const bridge = this.host.opts.centraluBridge
    this.ownServer = !!(this.host.opts.centraluTools && bridge)
    if (!this.ownServer) return {}
    return {
      mcp_servers: {
        [CENTRALU_MCP_NAME]: {
          command: process.execPath,
          args: [bridgePath()],
          env: { CC_HOST_URL: bridge!.url, CC_BRIDGE_TOKEN: bridge!.token, CC_SESSION_ID: this.host.opts.sessionId },
          default_tools_approval_mode: 'approve',
          tool_timeout_sec: CODEX_TOOL_TIMEOUT_SEC,
        },
      },
    }
  }

  firstMcpFailure(params: unknown): boolean {
    const p = (params ?? {}) as { name?: unknown; status?: unknown }
    const name = typeof p.name === 'string' ? p.name : ''
    if (p.status === 'ready') this.mcpFailed.delete(name)
    if (p.status !== 'failed') return false
    if (this.mcpFailed.has(name)) return false
    this.mcpFailed.add(name)
    return true
  }
}
