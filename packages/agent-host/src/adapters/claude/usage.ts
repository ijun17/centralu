import { createHash } from 'node:crypto'
import type { UsageSnapshot, UsageWindow } from '@cc/protocol'
import { withTimeout } from '../../timing.js'
import { filled, finite, isObj } from '../../kernel/json-value.js'
import { usedPercent } from '../usage-percent.js'

const LABEL: Record<string, string> = {
  session: '5 hours',
  weekly_all: 'Weekly',
  weekly_scoped: 'Weekly (per model)',
}

type RawLimit = {
  kind?: unknown
  group?: unknown
  percent?: unknown
  resets_at?: unknown
  scope?: { model?: { id?: unknown; display_name?: unknown } | null } | null
}


export function toSnapshot(raw: unknown): UsageSnapshot {
  const res = (raw ?? {}) as { subscription_type?: unknown; rate_limits?: { limits?: unknown } | null }
  const limits = Array.isArray(res.rate_limits?.limits) ? (res.rate_limits.limits.filter(isObj) as RawLimit[]) : []

  const windows: UsageWindow[] = []
  for (const l of limits) {
    const kind = filled(l.kind)
    const percent = finite(l.percent) ?? null
    if (!kind || percent === null) continue
    const model = filled(l.scope?.model?.display_name) ?? filled(l.scope?.model?.id)
    windows.push({
      id: kind,
      label: LABEL[kind] ?? kind,
      percent: usedPercent(percent),
      resetsAt: filled(l.resets_at),
      scope: model,
    })
  }

  return {
    plan: filled(res.subscription_type),
    windows,
    daily: [],
  }
}

export type UsageQuery = {
  usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET?: () => Promise<unknown>
}

export const UNSUPPORTED =
  'The installed Claude Code SDK does not support usage queries (update the SDK)'

async function readUsage(q: UsageQuery | null): Promise<UsageSnapshot> {
  const fn = q?.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET
  if (typeof fn !== 'function') throw new Error(UNSUPPORTED)
  return toSnapshot(await fn.call(q))
}

const USAGE_ASK_MS = 4_000

export async function readUsageFromAny(
  queries: readonly { query: UsageQuery; sessionId: string | null }[],
  { timeoutMs = USAGE_ASK_MS, log = (line: string) => console.error(line) }: { timeoutMs?: number; log?: (line: string) => void } = {},
): Promise<UsageSnapshot> {
  let first: unknown = null
  for (const [i, { query, sessionId }] of queries.entries()) {
    try {
      return await withTimeout(readUsage(query), timeoutMs, 'The usage read')
    } catch (e) {
      first ??= e
      const why = e instanceof Error ? e.message : String(e)
      log(`[usage] claude: session ${sessionId ?? 'unknown'} could not read usage (${i + 1} of ${queries.length}): ${why}`)
      if (why === UNSUPPORTED) break
    }
  }
  throw first instanceof Error ? first : new Error('A running session is required to read usage')
}

export function accountFingerprint(status: unknown): string | null {
  const s = (status ?? {}) as { loggedIn?: unknown; orgId?: unknown; email?: unknown }
  if (s.loggedIn !== true) return null
  const org = filled(s.orgId)
  const email = filled(s.email)
  if (!org || !email) return null
  return createHash('sha256').update(`claude\0${org}\0${email.toLowerCase()}`).digest('hex').slice(0, 32)
}
