import { describe, expect, it } from 'vitest'
import { turnStop } from '@cc/protocol/client'
import { turnStopLabel } from './primitives.jsx'

const NOW = new Date(2026, 10, 20, 12, 0).getTime()

describe('turnStopLabel: one wording for the note and the tooltip (#1415)', () => {
  const label = (s: Parameters<typeof turnStop>[0], now = NOW) => turnStopLabel(turnStop(s)!, now)

  it('says a time today alone, on another day with its day', () => {
    const today = new Date(2026, 10, 20, 17, 2).getTime()
    expect(label({ state: 'error', interruption: { reason: 'limit', at: 1, resetAt: today } })).toBe('Stopped: usage limit · resets at 17:02')
    const later = new Date(2026, 10, 23, 17, 2).getTime()
    expect(label({ state: 'error', interruption: { reason: 'limit', at: 1, resetAt: later } })).toBe('Stopped: usage limit · resets at Nov 23, 17:02')
  })

  it('says "soon" once the reset or the continue has passed, never a time behind it', () => {
    const past = new Date(2026, 10, 20, 11, 59).getTime()
    expect(label({ state: 'error', interruption: { reason: 'limit', at: 1, resetAt: past } })).toBe('Stopped: usage limit · resets soon')
    expect(label({ state: 'idle', interruption: { reason: 'limit', at: 1, autoContinue: { at: past, tries: 0 } } })).toBe('Usage limit · continues soon')
    expect(label({ state: 'error', interruption: { reason: 'limit', at: 1, resetAt: NOW } })).toBe('Stopped: usage limit · resets soon')
  })

  it('says a stop with no reset known, and a failed turn, without a time', () => {
    expect(label({ state: 'error', interruption: { reason: 'limit', at: 1 } })).toBe('Stopped: usage limit')
    expect(label({ state: 'idle', interruption: { reason: 'quit', at: 1 } })).toBe('Stopped: Centralu quit or restarted')
    expect(label({ state: 'error' })).toBe('Stopped: error')
  })

  it('says the message was not delivered (#3111)', () => {
    expect(label({ state: 'idle', interruption: { reason: 'interrupted', at: 1, undelivered: true } })).toBe('Stopped: message not delivered')
  })

  it('says Centralu gave up continuing a stop, after its reset (#2360)', () => {
    const today = new Date(2026, 10, 20, 17, 2).getTime()
    expect(label({ state: 'error', interruption: { reason: 'limit', at: 1, resetAt: today, gaveUpAfter: 3 } })).toBe('Stopped: usage limit · resets at 17:02 · Centralu gave up after 3 tries')
    expect(label({ state: 'error', interruption: { reason: 'network', at: 1, gaveUpAfter: 1 } })).toBe('Stopped: network · Centralu gave up after 1 try')
  })
})
