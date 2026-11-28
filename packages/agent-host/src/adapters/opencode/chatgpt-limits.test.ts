import { describe, expect, it } from 'vitest'
import { failureOf } from '../token-limits/failure.test-helpers.js'
import { chatGptLimits, readChatGptLimits, WHAM_URL } from './chatgpt-limits.js'
import { WHAM_EXPIRED_RECORDED } from './recordings/provider-limits.test-helpers.js'

const NOW = Date.UTC(2026, 10, 22, 12)
const SIGN_IN = { access: 'acc-secret', expires: NOW + 3_600_000, accountId: 'acct-1' }

/**
 * Made by hand, not recorded (the one recorded token had expired): fields as Codex's own client reads them, openai/codex at
 * 065e18b04021008e2e7d504db8dc50275f589f73, `codex-rs/codex-backend-openapi-models/src/models/rate_limit_*.rs`
 */
const WHAM_HAND_MADE = {
  plan_type: 'plus',
  rate_limit: {
    allowed: true,
    limit_reached: false,
    primary_window: { used_percent: 12, limit_window_seconds: 18_000, reset_after_seconds: 3_600, reset_at: 1_795_000_000 },
    secondary_window: { used_percent: 40, limit_window_seconds: 604_800, reset_after_seconds: 86_400, reset_at: 1_795_500_000 },
  },
  credits: { has_credits: false, unlimited: false, balance: null },
  spend_control: null,
  additional_rate_limits: null,
  rate_limit_reached_type: null,
}

function answering(status: number, body: string, calls: { url: string; init: RequestInit }[] = []): typeof fetch {
  return async (input, init) => {
    calls.push({ url: input instanceof Request ? input.url : input.toString(), init: init ?? {} })
    return new Response(body, { status })
  }
}

describe("ChatGPT's limits read with OpenCode's sign-in (#2462)", () => {
  it('names the windows as Codex does, each with its reset, the plan by its type', () => {
    expect(chatGptLimits(WHAM_HAND_MADE)).toEqual({
      plan: 'plus',
      windows: [
        { id: 'primary', label: '5h', percent: 12, resetsAt: new Date(1_795_000_000_000).toISOString(), scope: null },
        { id: 'secondary', label: '1w', percent: 40, resetsAt: new Date(1_795_500_000_000).toISOString(), scope: null },
      ],
      unlimited: [],
    })
  })

  it('leaves out a window the answer does not carry, and keeps the rest when the reset or the length is not said', () => {
    expect(chatGptLimits({ rate_limit: { primary_window: null, secondary_window: { used_percent: 3 } } })).toEqual({
      plan: null,
      windows: [{ id: 'secondary', label: 'Limit', percent: 3, resetsAt: null, scope: null }],
      unlimited: [],
    })
    expect(chatGptLimits({ plan_type: ' ', rate_limit: null })).toEqual({ plan: null, windows: [], unlimited: [] })
    expect(chatGptLimits({})).toEqual({ plan: null, windows: [], unlimited: [] })
  })

  it('reads a length of 0 or less as not known and rounds seconds up to minutes, as Codex does', () => {
    const label = (seconds: number) => chatGptLimits({ rate_limit: { primary_window: { used_percent: 1, limit_window_seconds: seconds } } }).windows[0]?.label
    expect([label(0), label(-60), label(17_999), label(18_000), label(604_800)]).toEqual(['Limit', 'Limit', '5h', '5h', '1w'])
  })

  it('keeps a percent within 0 and 100, and a reset out of range is not known', () => {
    const read = chatGptLimits({ rate_limit: { primary_window: { used_percent: 130, reset_at: 1e20 }, secondary_window: { used_percent: -4 } } })
    expect(read.windows.map((w) => [w.percent, w.resetsAt])).toEqual([
      [100, null],
      [0, null],
    ])
  })

  it('says the answer could not be read when its shape changed', async () => {
    for (const answer of [null, 'text', { rate_limit: 'x' }, { rate_limit: { primary_window: { used_percent: '12' } } }, { plan_type: 3 }]) {
      expect((await failureOf(() => chatGptLimits(answer))).kind).toBe('unreadable')
    }
  })

  it('asks the fixed address with the token and the account, refusing redirects', async () => {
    const calls: { url: string; init: RequestInit }[] = []
    await readChatGptLimits(NOW, SIGN_IN, answering(200, JSON.stringify(WHAM_HAND_MADE), calls))
    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe(WHAM_URL)
    expect(calls[0]?.init).toMatchObject({ method: 'GET', redirect: 'error' })
    expect(calls[0]?.init.headers).toEqual({ Authorization: 'Bearer acc-secret', Accept: 'application/json', 'chatgpt-account-id': 'acct-1' })
    const { accountId: _, ...noAccount } = SIGN_IN
    const bare: { url: string; init: RequestInit }[] = []
    await readChatGptLimits(NOW, noAccount, answering(200, '{}', bare))
    expect(bare[0]?.init.headers).toEqual({ Authorization: 'Bearer acc-secret', Accept: 'application/json' })
  })

  it('asks nothing with a token past its expires, and says it expired; one not past it is sent', async () => {
    const calls: { url: string; init: RequestInit }[] = []
    for (const expires of [NOW, NOW - 1]) {
      expect(await failureOf(readChatGptLimits(NOW, { ...SIGN_IN, expires }, answering(200, '{}', calls)))).toMatchObject({ kind: 'expired' })
    }
    expect(calls).toEqual([])
    await readChatGptLimits(NOW, { ...SIGN_IN, expires: NOW + 1 }, answering(200, '{}', calls))
    expect(calls).toHaveLength(1)
  })

  it("reads the recorded 401 to OpenCode's expired token as signed out, never quoting the answer", async () => {
    const f = await failureOf(readChatGptLimits(NOW, SIGN_IN, answering(401, WHAM_EXPIRED_RECORDED)))
    expect(f).toMatchObject({ kind: 'signed-out', detail: 'wham: HTTP 401' })
    expect(`${f.message} ${f.detail}`).not.toContain('invalid_jwt')
  })
})
