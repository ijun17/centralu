import { errorMessage, type UsageProvider } from '@cc/protocol'
import { NO_LIMITS, type LimitsAnswer } from '../contract.js'
import { LimitsFailure, readWithReasons, type LimitsFailureKind, type ReadDeps } from '../token-limits/failure.js'
import { CHATGPT_REASONS } from './chatgpt-limits.js'
import { COPILOT_ENTERPRISE_REASON, COPILOT_REASONS } from './copilot-limits.js'
import type { ProviderLimits } from './provider.js'
import type { CopilotSignIn, OpenCodeSignIns } from './sign-ins.js'
import { AUTH_ENTRIES } from './usage-contract.js'

export type ProviderLimitsDeps = ReadDeps & {
  signIns(): Promise<OpenCodeSignIns>
  chatGpt(now: number, signIn: NonNullable<OpenCodeSignIns['openai']>): Promise<ProviderLimits>
  copilot(now: number, signIn: CopilotSignIn): Promise<ProviderLimits>
}

const NOTHING: ProviderLimits = { plan: null, windows: [] }

/**
 * OpenCode's `listUsage` (#2462): OpenCode sets no limit of its own, so the answer is that, with a row per supported
 * sign-in, read at once, each with its own reason when its read fails, so one failing never hides another. No supported
 * sign-in, or a file that cannot be read, is `NO_LIMITS`. Never throws; a failure's kind and detail go to host.log only
 */
export function openCodeProviderLimits(deps: ProviderLimitsDeps): () => Promise<LimitsAnswer> {
  const chatGpt = readWithReasons('opencode chatgpt', CHATGPT_REASONS, deps, (now, signIn: NonNullable<OpenCodeSignIns['openai']>) => deps.chatGpt(now, signIn))
  const copilot = readWithReasons('opencode github-copilot', COPILOT_REASONS, deps, (now, signIn: CopilotSignIn) => deps.copilot(now, signIn))
  const logged = new Set<LimitsFailureKind>()
  const row = async (id: string, label: string, read: Promise<ProviderLimits>): Promise<UsageProvider> => {
    try {
      return { id, label, ...(await read) }
    } catch (e) {
      return { id, label, ...NOTHING, reason: errorMessage(e) }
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
    const gh = signIns.githubCopilot
    if (gh && 'enterprise' in gh) rows.push(Promise.resolve({ id: AUTH_ENTRIES.githubCopilot, label: 'GitHub Copilot', ...NOTHING, reason: COPILOT_ENTERPRISE_REASON }))
    else if (gh) rows.push(row(AUTH_ENTRIES.githubCopilot, 'GitHub Copilot', copilot(gh)))
    if (rows.length === 0) return NO_LIMITS
    // A provider with no limited window and nothing failed has nothing to show (Copilot's free plan, every bucket unlimited)
    return { noLimitsOfItsOwn: true, providers: (await Promise.all(rows)).filter((p) => p.windows.length > 0 || p.reason !== undefined) }
  }
}
