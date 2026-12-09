import { describe, expect, it } from 'vitest'
import { SESSION_TEXTS } from './session-texts.js'
import { quittingNow } from '../kernel/tool-answers.js'

describe('the sessions words', () => {
  it('says a wake refused because Centralu is leaving as the one quitting sentence', () => {
    expect(SESSION_TEXTS.wakeRefused({ why: 'quitting' })).toBe(quittingNow())
  })

  it('says a session whose tool this build does not run is still readable and goes on in a new session, naming the stored tool', () => {
    expect(SESSION_TEXTS.wakeRefused({ why: 'noAdapter', tool: 'gone' })).toBe(
      'This version of Centralu does not run gone, so this conversation cannot continue. You can still read it; start a new session to go on.',
    )
  })
})
