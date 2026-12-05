import { describe, expect, it } from 'vitest'
import { SESSION_TEXTS } from './session-texts.js'
import { quittingNow } from '../sessions/host-tenure.js'

describe('the sessions words', () => {
  it('says a wake refused because Centralu is leaving as the one quitting sentence', () => {
    expect(SESSION_TEXTS.wakeRefused({ why: 'quitting' })).toBe(quittingNow())
  })
})
