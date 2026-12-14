import { describe, expect, it } from 'vitest'
import { MINUTE, HOUR } from '../../app/labelClock.js'
import { OLD_READING_MS, readAgoLine } from './ReadAgo.jsx'

describe('the line saying how old a usage reading is (#2904)', () => {
  it('says nothing up to ten minutes, then the age', () => {
    expect(readAgoLine(0, OLD_READING_MS)).toBeNull()
    expect(readAgoLine(0, OLD_READING_MS + 1)).toBe('Read 10m ago')
    expect(readAgoLine(0, 2 * HOUR + 5 * MINUTE)).toBe('Read 2h ago')
  })
})
