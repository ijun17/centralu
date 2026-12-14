import { homedir } from 'node:os'
import type { UsageSnapshot } from '@cc/protocol'
import type { AgentProcess, AgentSpawnSpec } from '../contract.js'
import { lookupRecording } from '../frames/recorder.js'
import { withCodexClient } from './short-lived.js'
import { toSnapshot } from './usage.js'

export async function readCodexUsage(command: string, spawn?: (spec: AgentSpawnSpec) => AgentProcess): Promise<UsageSnapshot> {
  const recordAs = lookupRecording()
  return withCodexClient({ cwd: homedir(), command, ...(recordAs ? { recordAs } : {}), ...(spawn ? { spawn } : {}) }, async (client) => {
    const [rateLimits, usage] = await Promise.all([
      client.request<unknown>('account/rateLimits/read', undefined as never),
      client.request<unknown>('account/usage/read', undefined as never).catch(() => null),
    ])
    return toSnapshot(rateLimits, usage)
  })
}
