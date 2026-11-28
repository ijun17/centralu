import { errorMessage, type UsageProvider } from '@cc/protocol'
import { NO_LIMITS, type LimitsAnswer } from '../contract.js'
import { LimitsFailure, readWithReasons, type LimitsFailureKind, type ReadDeps } from '../token-limits/failure.js'
import { CHATGPT_REASONS, type ProviderLimits } from './chatgpt-limits.js'
import { COPILOT_REASONS } from './copilot-limits.js'
import type { OpenCodeSignIns } from './sign-ins.js'
import { AUTH_ENTRIES } from './usage-contract.js'

export type ProviderLimitsDeps = ReadDeps & {
  signIns(): Promise<OpenCodeSignIns>
  chatGpt(now: number, signIn: NonNullable<OpenCodeSignIns['openai']>): Promise<ProviderLimits>
  copilot(now: number, signIn: NonNullable<OpenCodeSignIns['githubCopilot']>): Promise<ProviderLimits>
}

/**
 * OpenCode's `listUsage` (#2462): OpenCode sets no limit of its own, but the providers it is signed in to do. One row per
 * supported sign-in, read at once, each with its own reason when its read fails, so one failing never hides another. No
 * supported sign-in, or a file that cannot be read, is `NO_LIMITS`: the look of a tool with no limits, its local totals
 * kept. Never throws; a failure's kind and detail go to host.log only
 */
export function openCodeProviderLimits(deps: ProviderLimitsDeps): () => Promise<LimitsAnswer> {
  const chatGpt = readWithReasons('opencode chatgpt', CHATGPT_REASONS, deps, (now, signIn: NonNullable<OpenCodeSignIns['openai']>) => deps.chatGpt(now, signIn))
  const copilot = readWithReasons('opencode github-copilot', COPILOT_REASONS, deps, (now, signIn: NonNullable<OpenCodeSignIns['githubCopilot']>) => deps.copilot(now, signIn))
  const logged = new Set<LimitsFailureKind>()
  const row = async (id: string, label: string, read: Promise<ProviderLimits>): Promise<UsageProvider> => {
    try {
      return { id, label, ...(await read) }
    } catch (e) {
      return { id, label, plan: null, windows: [], unlimited: [], reason: errorMessage(e) }
    }
  }
  return async () => {
    let signIns: OpenCodeSignIns
    try {
      signIns = await deps.signIns()
    } catch (e) {
      const failure = e instanceof LimitsFailure ? e : new LimitsFailure('unreadable', e instanceof Error ? e.name : 'failed')
      if (!logged.has(failure.kind)) {
        logged.add(failure.kind)
        deps.log(`[usage] opencode: sign-ins not read (${failure.kind}: ${failure.detail})`)
      }
      return NO_LIMITS
    }
    const rows: Promise<UsageProvider>[] = []
    if (signIns.openai) rows.push(row(AUTH_ENTRIES.openai, 'ChatGPT', chatGpt(signIns.openai)))
    if (signIns.githubCopilot) rows.push(row(AUTH_ENTRIES.githubCopilot, 'GitHub Copilot', copilot(signIns.githubCopilot)))
    if (rows.length === 0) return NO_LIMITS
    return { plan: null, windows: [], daily: [], providers: await Promise.all(rows) }
  }
}
