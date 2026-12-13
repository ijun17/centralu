import { homedir } from 'node:os'
import type { UsageSnapshot } from '@cc/protocol'
import { withCodexClient } from './short-lived.js'
import { toSnapshot } from './usage.js'

export async function readCodexUsage(command: string): Promise<UsageSnapshot> {
  return withCodexClient({ cwd: homedir(), command }, async (client) => {
    const [rateLimits, usage] = await Promise.all([
      client.request<unknown>('account/rateLimits/read', undefined as never),
      client.request<unknown>('account/usage/read', undefined as never).catch(() => null),
    ])
    return toSnapshot(rateLimits, usage)
  })
}
