import { CLIENT_INFO } from '@cc/protocol'
import { CodexClient, type CodexClientHandlers } from './client.js'
import { answerCodexRequest } from './server-requests.js'
import type { AgentProcess, AgentSpawnSpec } from '../contract.js'

export type ShortLived = {
  cwd: string
  command: string
  recordAs?: string
  spawn?: (spec: AgentSpawnSpec) => AgentProcess
  quiet?: boolean
  endedBy?: AbortSignal
  onNotification?: CodexClientHandlers['onNotification']
}

export async function withCodexClient<T>(opts: ShortLived, fn: (client: CodexClient) => Promise<T>): Promise<T> {
  const { endedBy } = opts
  let gone = () => {}
  const processGone = new Promise<void>((resolve) => (gone = resolve))
  const client = new CodexClient(
    { onNotification: opts.onNotification ?? (() => {}), onServerRequest: (r) => answerCodexRequest(r, { sessionId: '', emit: () => {}, client, ownServer: false }), onExit: () => gone() },
    {
      cwd: opts.cwd,
      command: opts.command,
      ...(opts.quiet ? { quiet: true } : {}),
      ...(opts.recordAs ? { sessionId: opts.recordAs } : {}),
      ...(opts.spawn ? { spawn: opts.spawn } : {}),
    },
  )
  const stop = () => client.dispose().catch(() => {})
  const stopNow = () => void stop()
  endedBy?.addEventListener('abort', stopNow, { once: true })
  const ended = processGone.then(() => {
    throw new Error('Codex exited before it was done')
  })
  ended.catch(() => {})
  try {
    await client.request('initialize', { clientInfo: CLIENT_INFO, capabilities: null })
    client.notify('initialized')
    return await (endedBy ? Promise.race([fn(client), ended]) : fn(client))
  } finally {
    endedBy?.removeEventListener('abort', stopNow)
    await stop()
    if (endedBy) await processGone
  }
}
