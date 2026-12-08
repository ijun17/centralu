import { describe, expect, it } from 'vitest'
import { startFailedOf } from './start-facts.js'

describe("a start's fact read from its error", () => {
  it('reads the fact an error carries, and an error without one as the start failing with its own text', () => {
    const fact = { step: 'start', cause: 'claude: not found', left: [] }
    expect(startFailedOf(Object.assign(new Error('Could not start claude session: claude: not found'), { data: fact }))).toEqual(fact)
    expect(startFailedOf(new Error('spawn EACCES'))).toEqual({ step: 'start', cause: 'spawn EACCES', left: [] })
  })
})
