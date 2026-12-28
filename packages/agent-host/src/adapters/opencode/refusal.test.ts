import { describe, expect, it, vi } from 'vitest'
import type { UsageWindow } from '@cc/protocol'
import { NO_LIMITS } from '../contract.js'
import { openCodeRefusals } from './refusal.js'

const SES = 'ses_e600df488ffeGAYTEpMWl3DhiT'

const line = (error: string, { agent = 'build', session = SES, provider = 'openai' } = {}) =>
  `timestamp=2026-11-03T05:47:05.067Z level=ERROR run=63c04314 message="stream error" providerID=${provider} modelID=gpt-5 session.id=${session} small=${agent === 'title'} agent=${agent} mode=primary error.error="AI_APICallError: ${error}"`

const window = (id: string, percent: number, resetsAt: string | null): UsageWindow => ({ id, label: id, percent, resetsAt, scope: null })
const EARLY = '2030-01-01T12:00:00.000Z'
const LATE = '2030-01-04T12:00:00.000Z'
const limits = vi.fn(async () => ({
  ...NO_LIMITS,
  providers: [
    { id: 'openai', label: 'ChatGPT', plan: null, windows: [window('primary', 100, EARLY), window('secondary', 100, LATE), window('other', 40, '2031-01-01T00:00:00.000Z')] },
    { id: 'github-copilot', label: 'GitHub Copilot', plan: null, windows: [window('premium', 90, EARLY)] },
  ],
}))
const refusal = openCodeRefusals(limits)
const words = (error: string, of?: Parameters<typeof line>[1]) => refusal(line(error, of), SES)?.words ?? null

describe('OpenCode’s log line for a refused request', () => {
  it('gives the provider’s words for the turn’s own request', () => {
    expect(words('You exceeded your current quota, please check your plan and billing details.')).toBe('You exceeded your current quota, please check your plan and billing details.')
    expect(words('Free usage limit reached. Subscribe to continue.')).toBe('Free usage limit reached. Subscribe to continue.')
  })

  it('reads the log’s JSON escapes', () => {
    expect(words('You\u2019ve hit your \\"usage limit\\"')).toBe('You’ve hit your "usage limit"')
  })

  it('ignores the title request, another session’s request, a rate limit, an error that is not a limit, and any other line', () => {
    expect(words('You exceeded your current quota', { agent: 'title' })).toBeNull()
    expect(words('You exceeded your current quota', { session: 'ses_other' })).toBeNull()
    expect(words('Rate limit reached for gpt-5 on tokens per min. Please try again in 6.0s')).toBeNull()
    expect(words('You exceeded your current quota. Quota exceeded for metric: generate_content_free_tier_requests, limit: 10. Please retry in 41s.')).toBeNull()
    expect(words('Cannot connect to API: socket hang up')).toBeNull()
    expect(refusal('timestamp=2026-11-03T05:47:05.067Z level=INFO message=stream small=false', SES)).toBeNull()
  })

  it.each([
    ['59 minutes', false],
    ['60 minutes', true],
    ['90 minutes', true],
    ['3 hours', true],
    ['2 days', true],
  ])('takes "Retry in %s" for a limit from one hour on: %s', (wait, limit) => {
    expect(words(`Subscription quota exceeded. Retry in ${wait}.`) !== null).toBe(limit)
  })
})

describe('the reset of an OpenCode limit whose words name none', () => {
  const later = (error: string, provider?: string) => refusal(line(error, provider ? { provider } : {}), SES)?.resetLater

  it('is the last full window of the provider that refused, and none when no window of it is full', async () => {
    expect(await later('You’ve hit your usage limit')?.()).toBe(LATE)
    expect(await later('You’ve hit your usage limit', 'github-copilot')?.()).toBeUndefined()
  })

  it('is not read for a provider Centralu has no usage of, for spent money, or when the words name it', () => {
    expect(later('usage limit reached', 'opencode-go')).toBeUndefined()
    expect(later('Insufficient credits')).toBeUndefined()
    expect(later('usage limit reached. Resets in 3 hours.')).toBeUndefined()
  })
})
