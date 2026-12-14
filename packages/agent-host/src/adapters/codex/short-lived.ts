import { CLIENT_INFO } from '@cc/protocol'
import { CodexClient } from './client.js'
import type { AgentProcess, AgentSpawnSpec } from '../contract.js'

export async function withCodexClient<T>(
  opts: { cwd: string; command: string; recordAs?: string; spawn?: (spec: AgentSpawnSpec) => AgentProcess },
  fn: (client: CodexClient) => Promise<T>,
): Promise<T> {
  const client = new CodexClient(
    { onNotification: () => {}, onServerRequest: (r) => client.respond(r.id, {}), onExit: () => {} },
    { cwd: opts.cwd, command: opts.command, ...(opts.recordAs ? { sessionId: opts.recordAs } : {}), ...(opts.spawn ? { spawn: opts.spawn } : {}) },
  )
  try {
    await client.request('initialize', { clientInfo: CLIENT_INFO, capabilities: null })
    client.notify('initialized')
    return await fn(client)
  } finally {
    await client.dispose().catch(() => {})
  }
}
