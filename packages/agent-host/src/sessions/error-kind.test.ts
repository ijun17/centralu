import { describe, expect, it } from 'vitest'
import { failureSentence } from '@cc/protocol'
import { isNetworkFailure } from './error-kind.js'

describe("a process's last words after its exit", () => {
  it('are not read as the turn\'s own failure', () => {
    const message = 'Fake exited (code 1). stderr: connection reset: fetch failed'
    expect(failureSentence(message)).toBe('Fake exited (code 1).')
    expect(isNetworkFailure(message)).toBe(false)
  })
})
