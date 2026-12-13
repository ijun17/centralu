import { describe, expect, it } from 'vitest'
import { mockError } from './mock-error.js'

describe('mockError (#850)', () => {
  it('carries the message and a protocol code, internal unless given', () => {
    const e = mockError('Terminal not found')
    expect(e).toBeInstanceOf(Error)
    expect({ message: e.message, code: e.code }).toEqual({ message: 'Terminal not found', code: 'internal' })
    expect(mockError('Session not found', 'session_not_found').code).toBe('session_not_found')
  })
})
