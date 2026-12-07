import { describe, expect, it } from 'vitest'
import { shownPath } from './place-labels.js'

describe('shownPath', () => {
  it('quotes a path whole, however long: a path cut short names another place (owner 12-05 Q5: no cap nobody stated)', () => {
    const path = `/srv/${'deep/'.repeat(1000)}end`
    expect(shownPath(path)).toBe(JSON.stringify(path))
  })
})
