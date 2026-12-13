import { z } from 'zod'
import type { UsageWindow } from '@cc/protocol'
import { windowLengthLabel } from '../codex/usage.js'
import { askFixed } from '../token-limits/ask.js'
import { LimitsFailure, type LimitsReasons } from '../token-limits/failure.js'
import { usedPercent } from '../usage-percent.js'
import type { ProviderLimits } from './provider.js'
import type { ChatGptSignIn } from './sign-ins.js'

export const WHAM_URL = 'https://chatgpt.com/backend-api/wham/usage'

export const ACCOUNT_HEADER = 'chatgpt-account-id'

const WINDOW = z.object({ used_percent: z.number().finite(), limit_window_seconds: z.number().finite().optional(), reset_at: z.number().finite().optional() })

export const WHAM = z.object({
  plan_type: z.string().optional(),
  rate_limit: z.object({ primary_window: WINDOW.nullish(), secondary_window: WINDOW.nullish() }).nullish(),
})

export const CHATGPT_REASONS: LimitsReasons = {
  'no-token': "OpenCode's ChatGPT sign-in could not be read on this computer",
  expired: "OpenCode's ChatGPT sign-in has expired: it renews the next time OpenCode uses ChatGPT",
  'signed-out': 'Sign in to ChatGPT in OpenCode again to see its usage',
  refused: 'ChatGPT did not share its usage',
  unreachable: "ChatGPT's usage could not be reached",
  unreadable: "ChatGPT's usage answer could not be read",
}

export function chatGptLimits(answer: unknown): ProviderLimits {
  const read = WHAM.safeParse(answer)
  if (!read.success) throw new LimitsFailure('unreadable', 'wham: unexpected shape')
  const window = (id: string, w: z.infer<typeof WINDOW> | null | undefined): UsageWindow[] => {
    if (!w) return []
    const at = w.reset_at === undefined ? NaN : w.reset_at * 1000
    const seconds = w.limit_window_seconds ?? 0
    return [
      {
        id,
        label: windowLengthLabel(seconds > 0 ? Math.ceil(seconds / 60) : null),
        percent: usedPercent(w.used_percent),
        resetsAt: Number.isFinite(new Date(at).getTime()) ? new Date(at).toISOString() : null,
        scope: null,
      },
    ]
  }
  const limits = read.data.rate_limit
  return {
    plan: read.data.plan_type?.trim() || null,
    windows: [...window('primary', limits?.primary_window), ...window('secondary', limits?.secondary_window)],
  }
}

export async function readChatGptLimits(now: number, signIn: ChatGptSignIn, fetchFn: typeof fetch = fetch): Promise<ProviderLimits> {
  if (signIn.expires <= now) throw new LimitsFailure('expired', 'token past its expires')
  const headers: Record<string, string> = signIn.accountId ? { [ACCOUNT_HEADER]: signIn.accountId } : {}
  return chatGptLimits(await askFixed('wham', WHAM_URL, { method: 'GET', token: { scheme: 'Bearer', value: signIn.access }, headers }, fetchFn))
}
