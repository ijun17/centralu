import { describe, expect, it } from 'vitest'
import { failureOf } from '../token-limits/failure.test-helpers.js'
import { answering, type FetchCall } from '../token-limits/fetch.test-helpers.js'
import { COPILOT_URL, copilotLimits, readCopilotLimits } from './copilot-limits.js'
import { COPILOT_USER_DRIFT_PRINTED, COPILOT_USER_RECORDED } from './recordings/provider-limits.test-helpers.js'

const RESET = '2026-12-01T00:00:00.000Z'
/** As measured: a long-lived token, `expires` 0 */
const SIGN_IN = { access: 'gho_secret', expires: 0 }


const recorded = (): { quota_snapshots: Record<string, Record<string, unknown>> } & Record<string, unknown> => JSON.parse(COPILOT_USER_RECORDED)

describe("GitHub Copilot's limits read with OpenCode's sign-in (#2462)", () => {
  it('reads the recorded answer: premium requests as a window, and chat and completions, which have no limit, left out', () => {
    expect(copilotLimits(recorded())).toEqual({
      plan: 'individual',
      windows: [{ id: 'premium', label: 'Premium requests', percent: 0, resetsAt: RESET, scope: null }],
    })
  })

  it('reads the later recording, with fields the first lacked, the same way', () => {
    expect(copilotLimits(JSON.parse(COPILOT_USER_DRIFT_PRINTED))).toEqual(copilotLimits(recorded()))
  })

  it('takes the percent used as what is not remaining, within 0 and 100', () => {
    const percent = (remaining: number) => {
      const a = recorded()
      a.quota_snapshots.premium_interactions = { ...a.quota_snapshots.premium_interactions, percent_remaining: remaining }
      return copilotLimits(a).windows[0]?.percent
    }
    expect([percent(27), percent(0), percent(120), percent(-5)]).toEqual([73, 100, 0, 100])
  })

  it('leaves out an unlimited bucket even when it says how much remains, and a bucket the answer does not carry', () => {
    const a = recorded()
    a.quota_snapshots.premium_interactions = { ...a.quota_snapshots.premium_interactions, unlimited: true }
    a.quota_snapshots.chat = { ...a.quota_snapshots.chat, unlimited: false, percent_remaining: 75 }
    delete a.quota_snapshots.completions
    expect(copilotLimits(a).windows).toEqual([expect.objectContaining({ id: 'chat', percent: 25 })])
    expect(copilotLimits({})).toEqual({ plan: null, windows: [] })
  })

  it('leaves out a limited bucket that does not say how much remains, rather than drawing it as 0%', () => {
    const a = recorded()
    a.quota_snapshots.premium_interactions = { unlimited: false, entitlement: 200 }
    expect(copilotLimits(a).windows).toEqual([])
  })

  it('does not know the reset when the date is absent or not a date', () => {
    for (const date of [undefined, 'soon']) {
      const a = { ...recorded(), quota_reset_date_utc: date }
      expect(copilotLimits(a).windows[0]?.resetsAt).toBeNull()
    }
  })

  it('says the answer could not be read when its shape changed', async () => {
    for (const answer of [null, 'text', { quota_snapshots: 'x' }, { quota_snapshots: { chat: { unlimited: 'yes' } } }, { copilot_plan: 1 }]) {
      expect((await failureOf(() => copilotLimits(answer))).kind).toBe('unreadable')
    }
  })

  it('asks nothing with a token that says it expires and has, and says it expired; 0, as measured, or not yet past, is sent', async () => {
    const NOW = Date.UTC(2026, 10, 22)
    const calls: FetchCall[] = []
    for (const expires of [NOW, NOW - 1]) {
      expect(await failureOf(readCopilotLimits(NOW, { access: 'gho', expires }, answering(200, '{}', calls)))).toMatchObject({ kind: 'expired' })
    }
    expect(calls).toEqual([])
    for (const expires of [0, NOW + 1]) await readCopilotLimits(NOW, { access: 'gho', expires }, answering(200, '{}', calls))
    expect(calls).toHaveLength(2)
  })

  it('sends the GitHub token to the fixed address only, as GitHub asks it, refusing redirects', async () => {
    const calls: FetchCall[] = []
    await expect(readCopilotLimits(0, SIGN_IN, answering(200, COPILOT_USER_RECORDED, calls))).resolves.toMatchObject({ plan: 'individual' })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe(COPILOT_URL)
    expect(new URL(calls[0]?.url ?? '').origin).toBe('https://api.github.com')
    expect(calls[0]?.init).toMatchObject({ method: 'GET', redirect: 'error' })
    expect(calls[0]?.init.headers).toEqual({ Authorization: 'token gho_secret', Accept: 'application/json', 'User-Agent': 'Centralu' })
  })

  it('reads a 401 as signed out and a 403 as refused, never quoting the token', async () => {
    const out = await failureOf(readCopilotLimits(0, SIGN_IN, answering(401, '{"message":"Bad credentials"}')))
    expect(out).toMatchObject({ kind: 'signed-out', detail: 'copilot_internal/user: HTTP 401' })
    const refused = await failureOf(readCopilotLimits(0, SIGN_IN, answering(403, 'gho_secret')))
    expect(refused.kind).toBe('refused')
    expect(`${out.detail} ${refused.detail} ${refused.message}`).not.toContain('secret')
  })
})
