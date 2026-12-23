import { describe, expect, it } from 'vitest'
import { Store } from '../../dev-services/store.js'
import { seedSession } from '../../links/links-world.test-helpers.js'
import { LinkedHost } from './linked-host.js'
import { noSiblings } from '../other-modules.test-helpers.js'

const WORKER = 'a1a1a1a1-0000-4000-8000-000000000000'
const ASSISTANT = 'b2b2b2b2-0000-4000-8000-000000000000'

function host(): LinkedHost {
  const store = new Store()
  seedSession(store, null, WORKER)
  seedSession(store, null, ASSISTANT, 'assistant')
  const meta = new Map(store.sessions.listSessions().map((s) => [s.id, s]))
  return new LinkedHost({ meta, store }, noSiblings)
}

describe("the hub's lookup of a session a machine's mail names (#2898)", () => {
  it('completes a short id it shares, keeps the whole id of a session it does not share, and names no session for an id nobody has', () => {
    const linked = host()
    expect(linked.sharedId(WORKER.slice(0, 8))).toBe(WORKER)
    expect(linked.sharedId(ASSISTANT)).toBe(ASSISTANT)
    expect(linked.sharedId('abcdef12')).toBeNull()
    expect(linked.sharedId('abcdef12-0000-4000-8000-000000000000')).toBeNull()
  })
})
