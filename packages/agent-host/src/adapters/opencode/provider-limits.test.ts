import { describe, expect, it } from 'vitest'
import type { UsageSnapshot } from '@cc/protocol'
import { NO_LIMITS, type LimitsAnswer } from '../contract.js'
import { LimitsFailure } from '../token-limits/failure.js'
import { COPILOT_REASONS, copilotLimits } from './copilot-limits.js'
import { CHATGPT_REASONS, type ProviderLimits } from './chatgpt-limits.js'
import { openCodeProviderLimits, type ProviderLimitsDeps } from './provider-limits.js'
import { COPILOT_USER_RECORDED } from './recordings/provider-limits.test-helpers.js'

const NOW = Date.UTC(2026, 10, 22, 12)
const CHATGPT: ProviderLimits = { plan: 'plus', windows: [{ id: 'secondary', label: '1w', percent: 40, resetsAt: null, scope: null }], unlimited: [] }

function deps(over: Partial<ProviderLimitsDeps> = {}): ProviderLimitsDeps & { lines: string[]; asked: string[] } {
  const lines: string[] = []
  const asked: string[] = []
  return {
    lines,
    asked,
    signIns: async () => ({ openai: { access: 'acc-secret', expires: NOW + 1 }, githubCopilot: { access: 'gho_secret' } }),
    chatGpt: async () => (asked.push('chatgpt'), CHATGPT),
    copilot: async () => (asked.push('copilot'), copilotLimits(JSON.parse(COPILOT_USER_RECORDED))),
    now: () => NOW,
    log: (line) => lines.push(line),
    ...over,
  }
}

function snapshot(answer: LimitsAnswer): UsageSnapshot {
  if (answer === NO_LIMITS) throw new Error('no limits')
  return answer
}

describe("OpenCode's listUsage: a row per provider it is signed in to (#2462)", () => {
  it('answers each signed-in provider with its label, plan, windows and buckets with no limit, and no limits of its own', async () => {
    const d = deps()
    const snap = snapshot(await openCodeProviderLimits(d)())
    expect(snap).toMatchObject({ plan: null, windows: [], daily: [] })
    expect(snap.providers).toEqual([
      { id: 'openai', label: 'ChatGPT', ...CHATGPT },
      { id: 'github-copilot', label: 'GitHub Copilot', plan: 'individual', windows: [expect.objectContaining({ id: 'premium', percent: 0 })], unlimited: [{ id: 'chat', label: 'Chat' }, { id: 'completions', label: 'Completions' }] },
    ])
    expect(d.lines).toEqual([])
  })

  it('reads only the providers signed in to', async () => {
    const d = deps({ signIns: async () => ({ githubCopilot: { access: 'gho' } }) })
    expect(snapshot(await openCodeProviderLimits(d)()).providers?.map((p) => p.id)).toEqual(['github-copilot'])
    expect(d.asked).toEqual(['copilot'])
  })

  it("says no limits, as today, with no supported sign-in or a file that cannot be read, and logs the latter's kind once", async () => {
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

  it("keeps a provider whose read failed, with its reason only, beside the others, and never throws", async () => {
    const d = deps({ chatGpt: async () => Promise.reject(new LimitsFailure('expired', 'token past its expires')), copilot: async () => Promise.reject(new TypeError('gho_secret')) })
    const snap = snapshot(await openCodeProviderLimits(d)())
    expect(snap.providers).toEqual([
      { id: 'openai', label: 'ChatGPT', plan: null, windows: [], unlimited: [], reason: CHATGPT_REASONS.expired },
      { id: 'github-copilot', label: 'GitHub Copilot', plan: null, windows: [], unlimited: [], reason: COPILOT_REASONS.unreadable },
    ])
    // The kind and its detail go to host.log, once per provider and kind, never the token
    expect(d.lines).toEqual([
      '[usage] opencode chatgpt: limits not read (expired: token past its expires)',
      '[usage] opencode github-copilot: limits not read (unreadable: TypeError)',
    ])
    expect(JSON.stringify(snap)).not.toContain('secret')
  })

  it("reads each provider again only after a failure's minute", async () => {
    let now = NOW
    let copilotReads = 0
    const d = deps({ now: () => now, copilot: async () => (copilotReads++, Promise.reject(new LimitsFailure('unreachable', 'copilot_internal/user: TypeError'))) })
    const read = openCodeProviderLimits(d)
    await read()
    now += 30_000
    expect(snapshot(await read()).providers?.[1]?.reason).toBe(COPILOT_REASONS.unreachable)
    expect(copilotReads).toBe(1)
    expect(d.asked.filter((p) => p === 'chatgpt')).toHaveLength(2)
  })
})
