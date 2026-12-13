import { z } from 'zod'
import { APP_NAME } from '@cc/protocol'
import { askFixed } from '../token-limits/ask.js'
import { LimitsFailure, type LimitsReasons } from '../token-limits/failure.js'
import { usedPercent } from '../usage-percent.js'
import type { ProviderLimits } from './provider.js'
import type { CopilotSignIn } from './sign-ins.js'

export const COPILOT_URL = 'https://api.github.com/copilot_internal/user'

const QUOTA = z.object({ unlimited: z.boolean().optional(), percent_remaining: z.number().finite().optional() })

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

export const COPILOT_ENTERPRISE_REASON = 'GitHub Enterprise Copilot limits are not shown'

export const COPILOT_REASONS: LimitsReasons = {
  'no-token': "OpenCode's GitHub Copilot sign-in could not be read on this computer",
  expired: 'Sign in to GitHub Copilot in OpenCode again to see its usage',
  'signed-out': 'Sign in to GitHub Copilot in OpenCode again to see its usage',
  refused: 'GitHub Copilot did not share its usage',
  unreachable: "GitHub Copilot's usage could not be reached",
  unreadable: "GitHub Copilot's usage answer could not be read",
}

export function copilotLimits(answer: unknown): ProviderLimits {
  const read = COPILOT_USER.safeParse(answer)
  if (!read.success) throw new LimitsFailure('unreadable', 'copilot_internal/user: unexpected shape')
  const reset = new Date(read.data.quota_reset_date_utc ?? NaN)
  const resetsAt = Number.isFinite(reset.getTime()) ? reset.toISOString() : null
  const limits: ProviderLimits = { plan: read.data.copilot_plan?.trim() || null, windows: [] }
  for (const b of BUCKETS) {
    const quota = read.data.quota_snapshots?.[b.key]
    if (!quota?.unlimited && quota?.percent_remaining !== undefined) {
      limits.windows.push({ id: b.id, label: b.label, percent: usedPercent(100 - quota.percent_remaining), resetsAt, scope: null })
    }
  }
  return limits
}

export async function readCopilotLimits(now: number, signIn: CopilotSignIn, fetchFn: typeof fetch = fetch): Promise<ProviderLimits> {
  if (signIn.expires > 0 && signIn.expires <= now) throw new LimitsFailure('expired', 'token past its expires')
  const request = { method: 'GET', token: { scheme: 'token', value: signIn.access }, headers: { 'User-Agent': APP_NAME } } as const
  return copilotLimits(await askFixed('copilot_internal/user', COPILOT_URL, request, fetchFn))
}
