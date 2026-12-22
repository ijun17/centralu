import type { CacheStats, MachineInfo, ToolName, ToolStatus, UsageSnapshot } from '@cc/protocol/client'

export type Snap = {
  usage: UsageSnapshot | null
  reason?: string
  cache?: CacheStats
  sameAccount?: boolean
  readAt?: number
  limits: 'read' | 'never' | 'unknown'
}

export function toSnap(r: {
  supported?: boolean
  reason?: string
  notReported?: boolean
  usage: UsageSnapshot | null
  cache?: CacheStats
  sameAccountAsHub?: boolean
  readAgeMs?: number
}, now = Date.now()): Snap {
  return {
    usage: r.usage,
    reason: r.supported ? undefined : r.reason,
    cache: r.cache,
    sameAccount: r.sameAccountAsHub,
    readAt: r.readAgeMs === undefined ? undefined : now - r.readAgeMs,
    limits: r.supported === true ? 'read' : r.supported === false && r.notReported === true ? 'never' : 'unknown',
  }
}

export type Group = {
  live: ToolName[] | null
  signedOut: ToolName[]
  tools: ToolStatus[]
  order: ToolName[]
  snap: Partial<Record<ToolName, Snap>>
}

export const HERE = ''

export const POLL_MS = 5 * 60_000
export const RETRY_MS = 15_000

export const EMPTY: Group = { live: null, signedOut: [], tools: [], order: [], snap: {} }

export function connectedIds(machines: Record<string, MachineInfo>): string[] {
  return Object.values(machines)
    .filter((m) => m.status === 'connected')
    .map((m) => m.id)
}
