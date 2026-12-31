import { describe, expect, it } from 'vitest'
import { attachCommitSessions } from './git-attrib.js'
import type { GitCommit } from '@cc/protocol'

describe('attachCommitSessions', () => {
  const commit = (sha: string): GitCommit => ({ sha, shortSha: sha.slice(0, 7), subject: 's', author: 'a', when: 1, parents: [] })

  it('matches a short hash (picked up from truncated output) by prefix too', () => {
    const out = attachCommitSessions(
      [commit('4ce6fc7aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'), commit('bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb')],
      [{ sha: '4ce6fc7', sessionId: 's1' }],
      (id) => (id === 's1' ? 'Auth refactor' : undefined),
    )
    expect(out[0]!.sessionName).toBe('Auth refactor')
    expect(out[1]!.sessionName).toBeUndefined()
  })

  it('the fact of an agent commit survives even when the session is deleted', () => {
    const out = attachCommitSessions([commit('abc')], [{ sha: 'abc', sessionId: 'gone' }], () => undefined)
    expect(out[0]!.sessionName).toBe('(deleted session)')
  })
})
