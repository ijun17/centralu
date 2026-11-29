import { describe, expect, it } from 'vitest'
import type { UsageProvider } from '@cc/protocol'
import { NO_LIMITS, type LimitsAnswer } from '../contract.js'
import { LimitsFailure } from '../token-limits/failure.js'
import { COPILOT_ENTERPRISE_REASON, COPILOT_REASONS, copilotLimits } from './copilot-limits.js'
import { CHATGPT_REASONS } from './chatgpt-limits.js'
import type { ProviderLimits } from './provider.js'
import { openCodeProviderLimits, type ProviderLimitsDeps } from './provider-limits.js'
import { COPILOT_USER_RECORDED } from './recordings/provider-limits.test-helpers.js'

const NOW = Date.UTC(2026, 10, 22, 12)
const CHATGPT: ProviderLimits = { plan: 'plus', windows: [{ id: 'secondary', label: '1w', percent: 40, resetsAt: null, scope: null }] }

function deps(over: Partial<ProviderLimitsDeps> = {}): ProviderLimitsDeps & { lines: string[]; asked: string[] } {
  const lines: string[] = []
  const asked: string[] = []
  return {
    lines,
    asked,
    signIns: async () => ({ openai: { access: 'acc-secret', expires: NOW + 1 }, githubCopilot: { access: 'gho_secret', expires: 0 } }),
    chatGpt: async () => (asked.push('chatgpt'), CHATGPT),
    copilot: async () => (asked.push('copilot'), copilotLimits(JSON.parse(COPILOT_USER_RECORDED))),
    now: () => NOW,
    log: (line) => lines.push(line),
    ...over,
  }
}

function providers(answer: LimitsAnswer): UsageProvider[] {
  if (!answer.providers) throw new Error('not an answer of providers')
  expect(answer).toEqual({ ...NO_LIMITS, providers: answer.providers })
  return answer.providers
}

describe("OpenCode's listUsage: no limits of its own, a row per provider it is signed in to (#2462)", () => {
  it('answers each signed-in provider with its label, plan and limited windows', async () => {
    const d = deps()
    expect(providers(await openCodeProviderLimits(d)())).toEqual([
      { id: 'openai', label: 'ChatGPT', ...CHATGPT },
      { id: 'github-copilot', label: 'GitHub Copilot', plan: 'individual', windows: [expect.objectContaining({ id: 'premium', percent: 0 })] },
    ])
    expect(d.lines).toEqual([])
  })

  it('reads only the providers signed in to', async () => {
    const copilotOnly = deps({ signIns: async () => ({ githubCopilot: { access: 'gho', expires: 0 } }) })
    expect(providers(await openCodeProviderLimits(copilotOnly)()).map((p) => p.id)).toEqual(['github-copilot'])
    expect(copilotOnly.asked).toEqual(['copilot'])
    const openAiOnly = deps({ signIns: async () => ({ openai: { access: 'acc', expires: NOW + 1 } }) })
    expect(providers(await openCodeProviderLimits(openAiOnly)()).map((p) => p.id)).toEqual(['openai'])
    expect(openAiOnly.asked).toEqual(['chatgpt'])
  })

  it('leaves out a provider read with no limited window, and keeps one with a reason and no window', async () => {
    const d = deps({ copilot: async () => ({ plan: 'free', windows: [] }) })
    expect(providers(await openCodeProviderLimits(d)()).map((p) => p.id)).toEqual(['openai'])
    const failed = deps({ copilot: async () => Promise.reject(new LimitsFailure('refused', '403')) })
    expect(providers(await openCodeProviderLimits(failed)())[1]).toMatchObject({ id: 'github-copilot', windows: [], reason: COPILOT_REASONS.refused })
  })

  it('asks nothing of a GitHub Enterprise sign-in, and says its limits are not shown', async () => {
    const d = deps({ signIns: async () => ({ githubCopilot: { enterprise: true } }) })
    expect(providers(await openCodeProviderLimits(d)())).toEqual([{ id: 'github-copilot', label: 'GitHub Copilot', plan: null, windows: [], reason: COPILOT_ENTERPRISE_REASON }])
    expect(d.asked).toEqual([])
  })

  it("says no limits with no supported sign-in or a file that cannot be read, and logs the latter's kind once", async () => {
    const none = deps({ signIns: async () => ({}) })
    expect(await openCodeProviderLimits(none)()).toBe(NO_LIMITS)
    expect(none.lines).toEqual([])
    const broken = deps({ signIns: async () => Promise.reject(new LimitsFailure('no-token', 'auth file is not JSON')) })
    const read = openCodeProviderLimits(broken)
    expect(await read()).toBe(NO_LIMITS)
    expect(await read()).toBe(NO_LIMITS)
    expect(broken.lines).toEqual(['[usage] opencode: sign-ins not read (no-token: auth file is not JSON)'])
    const odd = deps({ signIns: async () => Promise.reject(new TypeError('acc-secret')) })
    expect(await openCodeProviderLimits(odd)()).toBe(NO_LIMITS)
    expect(odd.lines).toEqual(['[usage] opencode: sign-ins not read (unreadable: TypeError)'])
  })

  it('keeps a provider whose read failed, with its reason only, beside the others, and never throws', async () => {
    const d = deps({ chatGpt: async () => Promise.reject(new LimitsFailure('expired', 'token past its expires')), copilot: async () => Promise.reject(new TypeError('gho_secret')) })
    const rows = providers(await openCodeProviderLimits(d)())
    expect(rows).toEqual([
      { id: 'openai', label: 'ChatGPT', plan: null, windows: [], reason: CHATGPT_REASONS.expired },
      { id: 'github-copilot', label: 'GitHub Copilot', plan: null, windows: [], reason: COPILOT_REASONS.unreadable },
    ])
    // The kind and its detail go to host.log, once per provider and kind, never the token
    expect(d.lines).toEqual([
      '[usage] opencode chatgpt: limits not read (expired: token past its expires)',
      '[usage] opencode github-copilot: limits not read (unreadable: TypeError)',
    ])
    expect(JSON.stringify(rows)).not.toContain('secret')
  })

  it("reads each provider again only after a failure's minute", async () => {
    let now = NOW
    let copilotReads = 0
    const d = deps({ now: () => now, copilot: async () => (copilotReads++, Promise.reject(new LimitsFailure('unreachable', 'copilot_internal/user: TypeError'))) })
    const read = openCodeProviderLimits(d)
    await read()
    now += 30_000
    expect(providers(await read())[1]?.reason).toBe(COPILOT_REASONS.unreachable)
    expect(copilotReads).toBe(1)
    expect(d.asked.filter((p) => p === 'chatgpt')).toHaveLength(2)
  })
})
