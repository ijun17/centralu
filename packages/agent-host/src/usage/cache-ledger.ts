import type { UsageBucket } from '../dev-services/store/usage-history.js'
import type { CacheBilling } from '../adapters/contract.js'
import { cacheCost } from './cache-cost.js'
import type { CacheSessionStats, CacheStats, CacheWindowStats, RebuildCause, RequestInput, ToolName } from '@cc/protocol'
import { DAY_MS, HOUR_MS } from '../kernel/time-constants.js'

export const REBUILD_SHARE = 0.5
export const REBUILD_MIN_TOKENS = 4_096
export const DEFAULT_TTL_MS = 5 * 60_000
const TTL_MS = { '5m': 5 * 60_000, '1h': HOUR_MS } as const

const KEEP_MS = DAY_MS
const MAX_ENTRIES = 50_000
const MAX_LANES = 5_000
const TOP_SESSIONS = 3
const FIVE_HOURS_MS = 5 * HOUR_MS

const NOTED: readonly RebuildCause[] = ['cold_start', 'new_process', 'model_change', 'compaction', 'thread_restart', 'instructions', 'launch_settings']

type Entry = {
  at: number
  sessionId: string
  input: number
  read: number
  write: number
  rebuild: boolean
  rebuildTokens: number
  readCost: number
  writeCost: number
  cause?: RebuildCause
  idleMs?: number
}

type Carried = {
  at: number
  sessionId: string
  requests: number
  input: number
  read: number
  write: number
  rebuilds: number
  rebuildTokens: number | null
  readCost: number
  writeCost: number
  causes: Record<string, number>
}

export type Counted = { rebuild: boolean; cause?: RebuildCause }

type Lane = { lastAt: number; ttlMs: number | null }

export function paidTokens(r: RequestInput): number {
  return r.cacheCreationTokens ?? r.inputTokens
}

export function isRebuild(r: RequestInput): boolean {
  const total = r.inputTokens + r.cacheReadTokens + (r.cacheCreationTokens ?? 0)
  const paid = paidTokens(r)
  return paid >= REBUILD_MIN_TOKENS && paid >= total * REBUILD_SHARE
}

export class CacheLedger {
  private readonly entries = new Map<ToolName, Entry[]>()
  private readonly carried = new Map<ToolName, Carried[]>()
  private readonly reportsWrites = new Set<ToolName>()
  private readonly lanes = new Map<string, Lane>()
  private readonly notes = new Map<string, Set<RebuildCause>>()
  private startedAt: number

  constructor(
    now: number = Date.now(),
    private readonly billingOf: (tool: ToolName) => CacheBilling | undefined = () => undefined,
  ) {
    this.startedAt = now
  }

  note(sessionId: string, cause: RebuildCause): void {
    let set = this.notes.get(sessionId)
    if (!set) {
      if (this.notes.size >= MAX_LANES) this.notes.delete(this.notes.keys().next().value!)
      this.notes.set(sessionId, (set = new Set()))
    }
    set.add(cause)
  }

  forget(sessionId: string): void {
    for (const [tool, list] of this.entries) this.entries.set(tool, list.filter((e) => e.sessionId !== sessionId))
    for (const [tool, list] of this.carried) this.carried.set(tool, list.filter((c) => c.sessionId !== sessionId))
    this.notes.delete(sessionId)
  }

  restore(buckets: readonly UsageBucket[]): void {
    for (const b of buckets) {
      let list = this.carried.get(b.tool)
      if (!list) this.carried.set(b.tool, (list = []))
      list.push({
        at: b.hour + HOUR_MS / 2,
        sessionId: b.sessionId,
        requests: b.requests,
        input: b.input,
        read: b.cacheRead,
        write: b.cacheWrite,
        rebuilds: b.rebuilds,
        rebuildTokens: b.rebuildTokens < b.rebuilds * REBUILD_MIN_TOKENS ? null : b.rebuildTokens,
        ...this.costOfBucket(b),
        causes: b.causes,
      })
      if (b.cacheWrite > 0) this.reportsWrites.add(b.tool)
      this.startedAt = Math.min(this.startedAt, b.hour)
    }
  }

  record(tool: ToolName, sessionId: string, r: RequestInput, at: number = Date.now(), model?: string | null): Counted | undefined {
    const write = r.cacheCreationTokens ?? 0
    if (r.inputTokens + r.cacheReadTokens + write <= 0) return undefined
    if (r.cacheCreationTokens !== undefined) this.reportsWrites.add(tool)

    const key = `${sessionId}\n${r.agent ?? ''}`
    const lane = this.lanes.get(key)
    const notes = r.agent ? undefined : this.notes.get(sessionId)
    if (!r.agent) this.notes.delete(sessionId)
    const rebuild = isRebuild(r)
    const cost = cacheCost(this.billingOf(tool), r.model ?? model, { input: r.inputTokens, read: r.cacheReadTokens, write, write1h: r.cacheWrite1hTokens ?? (r.cacheTtl === '1h' ? write : 0) }, r.cacheCreationTokens !== undefined)
    const entry: Entry = { at, sessionId, input: r.inputTokens, read: r.cacheReadTokens, write, rebuild, rebuildTokens: rebuild ? paidTokens(r) : 0, readCost: cost.read, writeCost: cost.write }
    if (rebuild) Object.assign(entry, causeOf(r, lane, notes, at))

    this.lanes.delete(key)
    const ttlMs = r.cacheTtl ? TTL_MS[r.cacheTtl] : (lane?.ttlMs ?? null)
    this.lanes.set(key, { lastAt: at, ttlMs })
    if (this.lanes.size > MAX_LANES) this.lanes.delete(this.lanes.keys().next().value!)

    let list = this.entries.get(tool)
    if (!list) this.entries.set(tool, (list = []))
    list.push(entry)
    let drop = 0
    while (drop < list.length && list[drop]!.at < at - KEEP_MS) drop++
    drop = Math.max(drop, list.length - MAX_ENTRIES)
    if (drop > 0) list.splice(0, drop)
    return { rebuild, ...(entry.cause ? { cause: entry.cause } : {}) }
  }

  private costOfBucket(b: UsageBucket): { readCost: number; writeCost: number } {
    const billing = this.billingOf(b.tool)
    const { read, write } = cacheCost(billing, b.model, { input: b.input, read: b.cacheRead, write: b.cacheWrite, write1h: b.cacheWrite1h }, billing === 'anthropic' || b.cacheWrite > 0)
    return { readCost: read, writeCost: write }
  }

  stats(tool: ToolName, nameOf: (sessionId: string) => string | undefined, now: number = Date.now()): CacheStats {
    const midnight = new Date(now)
    midnight.setHours(0, 0, 0, 0)
    const list = this.entries.get(tool) ?? []
    const carried = this.carried.get(tool) ?? []
    const writes = this.reportsWrites.has(tool)
    const window = (id: string, label: string, since: number): CacheWindowStats => {
      const { cacheReadCost, cacheWriteCost, ...w } = windowOf(list, carried, id, label, since, writes, nameOf)
      return this.billingOf(tool) ? { ...w, cacheReadCost, cacheWriteCost } : w
    }
    return {
      writes,
      countingSince: new Date(this.startedAt).toISOString(),
      windows: [
        window('5h', 'last 5 h', now - FIVE_HOURS_MS),
        window('today', 'today', midnight.getTime()),
      ],
    }
  }
}

function causeOf(
  r: RequestInput,
  lane: Lane | undefined,
  notes: ReadonlySet<RebuildCause> | undefined,
  at: number,
): { cause: RebuildCause; idleMs?: number } {
  if (notes?.has('cold_start')) return { cause: 'cold_start' }
  if (!lane) return { cause: r.agent ? 'subagent' : 'new_process' }
  for (const c of NOTED) if (notes?.has(c)) return { cause: c }
  const idleMs = at - lane.lastAt
  if (lane.ttlMs !== null) return idleMs > lane.ttlMs ? { cause: 'expired', idleMs } : { cause: 'unknown' }
  return idleMs > DEFAULT_TTL_MS ? { cause: 'probably_expired', idleMs } : { cause: 'unknown' }
}

function windowOf(
  list: readonly Entry[],
  carried: readonly Carried[],
  id: string,
  label: string,
  since: number,
  writes: boolean,
  nameOf: (sessionId: string) => string | undefined,
): CacheWindowStats {
  const w: CacheWindowStats = {
    id,
    label,
    since: new Date(since).toISOString(),
    requests: 0,
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    rebuilds: 0,
    rebuildCauses: {},
    rebuildTokens: 0,
    cacheReadCost: 0,
    cacheWriteCost: 0,
    sessions: [],
  }
  const causes = w.rebuildCauses!
  const unknownTokens = new Set<string>()
  const bySession = new Map<string, CacheSessionStats>()
  for (const e of list) {
    if (e.at < since) continue
    w.requests++
    w.inputTokens += e.input
    w.cacheReadTokens += e.read
    w.cacheCreationTokens += e.write
    let s = bySession.get(e.sessionId)
    if (!s) {
      s = { sessionId: e.sessionId, name: '', requests: 0, inputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, rebuilds: 0, rebuildCauses: {}, rebuildTokens: 0 }
      bySession.set(e.sessionId, s)
    }
    s.requests++
    s.inputTokens += e.input
    s.cacheReadTokens += e.read
    s.cacheCreationTokens += e.write
    w.cacheReadCost = (w.cacheReadCost ?? 0) + e.readCost
    w.cacheWriteCost = (w.cacheWriteCost ?? 0) + e.writeCost
    if (!e.rebuild) continue
    w.rebuilds++
    s.rebuilds++
    w.rebuildTokens = (w.rebuildTokens ?? 0) + e.rebuildTokens
    s.rebuildTokens = (s.rebuildTokens ?? 0) + e.rebuildTokens
    const cause = e.cause ?? 'unknown'
    causes[cause] = (causes[cause] ?? 0) + 1
    s.rebuildCauses![cause] = (s.rebuildCauses![cause] ?? 0) + 1
    if (e.idleMs !== undefined) {
      const idle = w.expiredIdleMs
      w.expiredIdleMs = idle ? { min: Math.min(idle.min, e.idleMs), max: Math.max(idle.max, e.idleMs) } : { min: e.idleMs, max: e.idleMs }
    }
  }
  for (const c of carried) {
    if (c.at < since) continue
    w.requests += c.requests
    w.inputTokens += c.input
    w.cacheReadTokens += c.read
    w.cacheCreationTokens += c.write
    w.rebuilds += c.rebuilds
    if (c.rebuildTokens === null) unknownTokens.add(c.sessionId)
    else w.rebuildTokens = (w.rebuildTokens ?? 0) + c.rebuildTokens
    w.cacheReadCost = (w.cacheReadCost ?? 0) + c.readCost
    w.cacheWriteCost = (w.cacheWriteCost ?? 0) + c.writeCost
    let s = bySession.get(c.sessionId)
    if (!s) {
      s = { sessionId: c.sessionId, name: '', requests: 0, inputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, rebuilds: 0, rebuildCauses: {}, rebuildTokens: 0 }
      bySession.set(c.sessionId, s)
    }
    s.requests += c.requests
    s.inputTokens += c.input
    s.cacheReadTokens += c.read
    s.cacheCreationTokens += c.write
    s.rebuilds += c.rebuilds
    if (c.rebuildTokens !== null) s.rebuildTokens = (s.rebuildTokens ?? 0) + c.rebuildTokens
    const ofSession = (s.rebuildCauses ??= {})
    for (const [cause, n] of Object.entries(c.causes)) {
      causes[cause] = (causes[cause] ?? 0) + n
      ofSession[cause] = (ofSession[cause] ?? 0) + n
    }
  }
  if (unknownTokens.size > 0) delete w.rebuildTokens
  for (const id of unknownTokens) delete bySession.get(id)?.rebuildTokens
  const cost = (s: CacheSessionStats) => (writes ? s.cacheCreationTokens : s.inputTokens)
  w.sessions = [...bySession.values()]
    .filter((s) => cost(s) > 0)
    .sort((a, b) => cost(b) - cost(a))
    .slice(0, TOP_SESSIONS)
    .map((s) => ({ ...s, name: nameOf(s.sessionId) ?? '' }))
  return w
}
