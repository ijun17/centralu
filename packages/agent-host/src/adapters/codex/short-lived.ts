import { CLIENT_INFO } from '@cc/protocol'
import { CodexClient } from './client.js'

export async function withCodexClient<T>(opts: { cwd: string; command: string }, fn: (client: CodexClient) => Promise<T>): Promise<T> {
  const client = new CodexClient(
    { onNotification: () => {}, onServerRequest: (r) => client.respond(r.id, {}), onExit: () => {} },
    { cwd: opts.cwd, command: opts.command },
  )
  try {
    await client.request('initialize', { clientInfo: CLIENT_INFO, capabilities: null })
    client.notify('initialized')
    return await fn(client)
  } finally {
    await client.dispose().catch(() => {})
  }
}
