import { z } from 'zod'
import type { UsageWindow } from '@cc/protocol'
import { windowLengthLabel } from '../codex/usage.js'
import { askFixed } from '../token-limits/ask.js'
import { LimitsFailure, type LimitsReasons } from '../token-limits/failure.js'
import type { OpenCodeSignIns } from './sign-ins.js'

/** ChatGPT's answer about a plan's limit windows; the token is sent to this address and nowhere else */
export const WHAM_URL = 'https://chatgpt.com/backend-api/wham/usage'

/** Codex's own client sends the account under this name (openai/codex `codex-rs/http-client/src/openai_headers.rs`) */
export const ACCOUNT_HEADER = 'chatgpt-account-id'

const WINDOW = z.object({ used_percent: z.number().finite(), limit_window_seconds: z.number().finite().optional(), reset_at: z.number().finite().optional() })

/**
 * The fields read of the answer, as Codex's own client reads them (openai/codex `codex-rs/codex-backend-openapi-models/src/models/
 * rate_limit_status_payload.rs` and its window snapshot); each window may be absent. `additional_rate_limits` is not read
 */
export const WHAM = z.object({
  plan_type: z.string().optional(),
  rate_limit: z.object({ primary_window: WINDOW.nullish(), secondary_window: WINDOW.nullish() }).nullish(),
})

export const CHATGPT_REASONS: LimitsReasons = {
  'no-token': "OpenCode's ChatGPT sign-in could not be read on this computer",
  // Measured: OpenCode renews the token only when it uses it, and the service answers such a token 401
  expired: "OpenCode's ChatGPT sign-in has expired: it renews the next time OpenCode uses ChatGPT",
  'signed-out': 'Sign in to ChatGPT in OpenCode again to see its usage',
  refused: 'ChatGPT did not share its usage',
  unreachable: "ChatGPT's usage could not be reached",
  unreadable: "ChatGPT's usage answer could not be read",
}

export type ProviderLimits = { plan: string | null; windows: UsageWindow[]; unlimited: { id: string; label: string }[] }

/** ChatGPT's windows as Codex names them (`5h`, `1w`): one plan reads alike from either tool */
export function chatGptLimits(answer: unknown): ProviderLimits {
  const read = WHAM.safeParse(answer)
  if (!read.success) throw new LimitsFailure('unreadable', 'wham: unexpected shape')
  const window = (id: string, w: z.infer<typeof WINDOW> | null | undefined): UsageWindow[] => {
    if (!w) return []
    const at = w.reset_at === undefined ? NaN : w.reset_at * 1000
    // As Codex's client: a length of 0 or less is not known, and seconds round up to minutes
    const seconds = w.limit_window_seconds ?? 0
    return [
      {
        id,
        label: windowLengthLabel(seconds > 0 ? Math.ceil(seconds / 60) : null),
        percent: Math.max(0, Math.min(100, w.used_percent)),
        resetsAt: Number.isFinite(new Date(at).getTime()) ? new Date(at).toISOString() : null,
        scope: null,
      },
    ]
  }
  const limits = read.data.rate_limit
  return {
    plan: read.data.plan_type?.trim() || null,
    windows: [...window('primary', limits?.primary_window), ...window('secondary', limits?.secondary_window)],
    unlimited: [],
  }
}

/** One read with OpenCode's ChatGPT token; one past its `expires` asks nothing, as the service would only refuse it */
export async function readChatGptLimits(now: number, signIn: NonNullable<OpenCodeSignIns['openai']>, fetchFn: typeof fetch = fetch): Promise<ProviderLimits> {
  if (signIn.expires <= now) throw new LimitsFailure('expired', 'token past its expires')
  const headers: Record<string, string> = { Authorization: `Bearer ${signIn.access}`, Accept: 'application/json' }
  if (signIn.accountId) headers[ACCOUNT_HEADER] = signIn.accountId
  return chatGptLimits(await askFixed('wham', WHAM_URL, { method: 'GET', headers }, fetchFn))
}
