import { describe, expect, it } from 'vitest'
import { toSnap } from './useUsageGroups.js'

describe('toSnap — whether a tool reports limits (#1616)', () => {
  it('is never only for the host’s own mark that the tool has no way to report them', () => {
    expect(toSnap({ supported: false, notReported: true, usage: null }).limits).toBe('never')
  })

  it('is unknown for a failed read, and for an older host that sends no mark', () => {
    expect(toSnap({ supported: false, reason: 'not logged in', usage: null }).limits).toBe('unknown')
    expect(toSnap({ supported: false, notReported: false, usage: null }).limits).toBe('unknown')
  })

  it('is read when the host could read them', () => {
    expect(toSnap({ supported: true, usage: null }).limits).toBe('read')
  })
})

describe('toSnap — when the reading was taken (#2904)', () => {
  it('puts the age the host says back on this clock, and none for an older host', () => {
    expect(toSnap({ supported: true, usage: null, readAgeMs: 300_000 }, 1_000_000).readAt).toBe(700_000)
    expect(toSnap({ supported: true, usage: null }, 1_000_000).readAt).toBeUndefined()
  })
})
