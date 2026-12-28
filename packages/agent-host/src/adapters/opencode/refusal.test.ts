import { describe, expect, it } from 'vitest'
import { openCodeRefusal } from './refusal.js'

const SES = 'ses_e600df488ffeGAYTEpMWl3DhiT'

const line = (error: string, { agent = 'build', session = SES, provider = 'openai' } = {}) =>
  `timestamp=2026-11-03T05:47:05.067Z level=ERROR run=63c04314 message="stream error" providerID=${provider} modelID=gpt-5 session.id=${session} small=${agent === 'title'} agent=${agent} mode=primary error.error="AI_APICallError: ${error}"`

const words = (error: string, of?: Parameters<typeof line>[1]) => openCodeRefusal(line(error, of), SES)?.words ?? null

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
    expect(openCodeRefusal('timestamp=2026-11-03T05:47:05.067Z level=INFO message=stream small=false', SES)).toBeNull()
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
