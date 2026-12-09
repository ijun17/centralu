import { describe, expect, it } from 'vitest'
import { deliveryLine } from './frame.js'

describe('the line a delivery leaves in the conversation (#2332)', () => {
  it('says how many and from whom, with "and" before the last party and no glyph', () => {
    expect(deliveryLine(1, new Set(['Centralu']))).toBe('1 message from Centralu')
    expect(deliveryLine(2, new Set(['your child session', 'Centralu']))).toBe('2 messages from your child session and Centralu')
    expect(deliveryLine(4, new Set(['your child session', 'a session of your project', 'Centralu']))).toBe(
      '4 messages from your child session, a session of your project and Centralu',
    )
  })
})
