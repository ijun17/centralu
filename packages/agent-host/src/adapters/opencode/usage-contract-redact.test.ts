import { describe, expect, it } from 'vitest'
import { WHAM } from './chatgpt-limits.js'
import { COPILOT_USER } from './copilot-limits.js'
import { redactAnswer } from './usage-contract.js'
import { COPILOT_USER_RECORDED } from './recordings/provider-limits.test-helpers.js'

const TOKEN = 'gho_secret0123456789'
const ACCOUNT = 'acct-secret-42'
const EMAIL = 'person@example.com'

describe("a provider's answer as the live read prints it (#2462)", () => {
  it('keeps the values of the fields the reader reads, and only the name and type of every other one', () => {
    const answer = {
      plan_type: 'plus',
      account_id: ACCOUNT,
      email: EMAIL,
      rate_limit: { allowed: true, primary_window: { used_percent: 12, limit_window_seconds: 18_000, reset_at: 1_795_000_000, reset_after_seconds: 60 }, secondary_window: null },
      credits: { balance: '12.00', tokens: [TOKEN] },
    }
    expect(redactAnswer(answer, WHAM)).toEqual({
      plan_type: 'plus',
      account_id: '<string>',
      email: '<string>',
      rate_limit: { allowed: '<boolean>', primary_window: { used_percent: 12, limit_window_seconds: 18_000, reset_at: 1_795_000_000, reset_after_seconds: '<number>' }, secondary_window: '<null>' },
      credits: { balance: '<string>', tokens: '<array(1)>' },
    })
  })

  it('never lets a token, an account id or an email through, in a value or as a key', () => {
    const answer = {
      ...JSON.parse(COPILOT_USER_RECORDED),
      login: EMAIL,
      token: TOKEN,
      organization_list: [{ id: ACCOUNT }],
      endpoints: { [EMAIL]: { [ACCOUNT]: TOKEN } },
      // A field the reader reads, holding an object where a value was expected
      copilot_plan: { owner: EMAIL },
    }
    const printed = JSON.stringify(redactAnswer(answer, COPILOT_USER))
    for (const secret of [TOKEN, ACCOUNT, EMAIL]) expect(printed).not.toContain(secret)
    expect(printed).toContain('"percent_remaining":100')
    expect(printed).toContain('"quota_reset_date_utc":"2026-12-01T00:00:00.000Z"')
  })

  it('prints a whole answer of another kind by its type', () => {
    expect(redactAnswer(TOKEN, null)).toBe('<string>')
    expect(redactAnswer([TOKEN], WHAM)).toBe('<array(1)>')
    expect(redactAnswer(TOKEN, WHAM)).toBe('<string>')
  })
})
