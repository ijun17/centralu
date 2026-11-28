import { z } from 'zod'
import { APP_NAME } from '@cc/protocol'
import { askFixed } from '../token-limits/ask.js'
import { LimitsFailure, type LimitsReasons } from '../token-limits/failure.js'
import type { ProviderLimits } from './provider.js'
import type { CopilotSignIn } from './sign-ins.js'

/** GitHub's own answer about a Copilot plan; the long-lived GitHub token is sent to this address and nowhere else */
export const COPILOT_URL = 'https://api.github.com/copilot_internal/user'

const QUOTA = z.object({ unlimited: z.boolean().optional(), percent_remaining: z.number().finite().optional() })

/** The fields read of the answer. `quota_reset_at` is 0 in the recording, so the reset is the date's */
export const COPILOT_USER = z.object({
  copilot_plan: z.string().optional(),
  quota_reset_date_utc: z.string().optional(),
  quota_snapshots: z.object({ premium_interactions: QUOTA.optional(), chat: QUOTA.optional(), completions: QUOTA.optional() }).optional(),
})

const BUCKETS = [
  { key: 'premium_interactions', id: 'premium', label: 'Premium requests' },
  { key: 'chat', id: 'chat', label: 'Chat' },
  { key: 'completions', id: 'completions', label: 'Completions' },
] as const

/** A GitHub Enterprise sign-in's token is for its own server: it is never sent to github.com, so nothing is read */
export const COPILOT_ENTERPRISE_REASON = 'GitHub Enterprise Copilot limits are not shown'

export const COPILOT_REASONS: LimitsReasons = {
  'no-token': "OpenCode's GitHub Copilot sign-in could not be read on this computer",
  expired: 'Sign in to GitHub Copilot in OpenCode again to see its usage',
  'signed-out': 'Sign in to GitHub Copilot in OpenCode again to see its usage',
  refused: 'GitHub Copilot did not share its usage',
  unreachable: "GitHub Copilot's usage could not be reached",
  unreadable: "GitHub Copilot's usage answer could not be read",
}

/**
 * A bucket with a limit is a window of the percent used; an `unlimited` one is listed as such, as the recording's chat and
 * completions say 100% remaining of an entitlement of 0, which is no limit and never 0%
 */
export function copilotLimits(answer: unknown): ProviderLimits {
  const read = COPILOT_USER.safeParse(answer)
  if (!read.success) throw new LimitsFailure('unreadable', 'copilot_internal/user: unexpected shape')
  const reset = new Date(read.data.quota_reset_date_utc ?? NaN)
  const resetsAt = Number.isFinite(reset.getTime()) ? reset.toISOString() : null
  const limits: ProviderLimits = { plan: read.data.copilot_plan?.trim() || null, windows: [], unlimited: [] }
  for (const b of BUCKETS) {
    const quota = read.data.quota_snapshots?.[b.key]
    if (quota?.unlimited) limits.unlimited.push({ id: b.id, label: b.label })
    else if (quota?.percent_remaining !== undefined) {
      limits.windows.push({ id: b.id, label: b.label, percent: Math.max(0, Math.min(100, 100 - quota.percent_remaining)), resetsAt, scope: null })
    }
  }
  return limits
}

/**
 * One read with OpenCode's Copilot token. Measured, its `expires` is 0: a long-lived token with no expiry. One that says it
 * expires, and has, asks nothing. GitHub's API refuses a request with no `User-Agent`
 */
export async function readCopilotLimits(now: number, signIn: CopilotSignIn, fetchFn: typeof fetch = fetch): Promise<ProviderLimits> {
  if (signIn.expires > 0 && signIn.expires <= now) throw new LimitsFailure('expired', 'token past its expires')
  const headers = { Authorization: `token ${signIn.access}`, Accept: 'application/json', 'User-Agent': APP_NAME }
  return copilotLimits(await askFixed('copilot_internal/user', COPILOT_URL, { method: 'GET', headers }, fetchFn))
}
