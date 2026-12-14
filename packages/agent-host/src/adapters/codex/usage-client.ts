import { homedir } from 'node:os'
import { errorMessage, notSignedIn, type UsageSnapshot } from '@cc/protocol'
import { rpcError } from '../../kernel/rpc-error.js'
import { CODEX_DESCRIPTOR } from './descriptor.js'
import type { AgentProcess, AgentSpawnSpec } from '../contract.js'
import { lookupRecording } from '../frames/recorder.js'
import { withCodexClient } from './short-lived.js'
import { toSnapshot } from './usage.js'

const SIGN_IN_REFUSED = /\b401 Unauthorized\b/

export async function readCodexUsage(command: string, spawn?: (spec: AgentSpawnSpec) => AgentProcess): Promise<UsageSnapshot> {
  const recordAs = lookupRecording()
  return withCodexClient({ cwd: homedir(), command, ...(recordAs ? { recordAs } : {}), ...(spawn ? { spawn } : {}) }, async (client) => {
    const [rateLimits, usage] = await Promise.all([
      client.request<unknown>('account/rateLimits/read', undefined as never).catch((e: unknown) => {
        throw SIGN_IN_REFUSED.test(errorMessage(e)) ? rpcError(notSignedIn(CODEX_DESCRIPTOR), 'not_logged_in') : e
      }),
      client.request<unknown>('account/usage/read', undefined as never).catch(() => null),
    ])
    return toSnapshot(rateLimits, usage)
  })
}
