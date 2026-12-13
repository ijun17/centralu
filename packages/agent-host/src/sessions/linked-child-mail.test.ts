import { mailInput } from '../mail/mail.test-helpers.js'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { sessionLiveDefaults } from '@cc/protocol'
import { Store } from '../dev-services/store.js'
import type { HostMail } from '../mail/port.js'
import { scriptedAdapters } from '../links/scripted-agent.test-helpers.js'
import { addressOf as addr, wireHostMail } from './host-mail.test-helpers.js'
import { testHost, type TestHost } from '../test-host.js'

const CHILD = { sessionId: 'm1.c1', callerId: 'h1', machineId: 'm1', machine: 'Box', name: 'Child', tool: 'claude', project: 'api', startedAt: 1, sent: 'TASK' }

let store: Store
let mgr: TestHost
let m: HostMail

beforeEach(() => {
  store = new Store()
  store.sessions.upsertSession({
    id: 'h1', projectId: null, kind: 'worker', name: 'Parent', tool: 'claude', externalId: 'ext-h1', autoNamed: false,
    state: 'idle', lastReadSeq: 0, lastSeq: 0, createdAt: 1, waitingSince: null, live: false, model: null, effort: null, verbosity: null,
    serviceTier: null, permissionPreset: 'ask', importedFrom: null, worktree: null, parentSessionId: null, scopeSessionIds: null,
    roleAppend: null, appId: null, ...sessionLiveDefaults(),
  })
  store.settings.setRemoteAgents([CHILD])
  mgr = testHost(store, scriptedAdapters(), () => {})
  m = wireHostMail(mgr, store)
})
afterEach(async () => {
  m.delivery.stop()
  await mgr.tenure.disposeAll()
  store.close()
})

describe('mail to a child on a linked machine (#2067)', () => {
  it('with no link to its machine is out of view, refused at once and written nowhere; by its address it is refused as one', async () => {
    const sent = await mgr.assistantSlot.runCentraluTool('h1', 'mail', mailInput({ action: 'send', to: CHILD.sessionId, text: 'one more thing' }))
    expect(sent).toMatchObject({ isError: true, text: expect.stringContaining('no session you can see matches "m1.c1"') })
    expect(await mgr.assistantSlot.runCentraluTool('h1', 'mail', mailInput({ action: 'send', to: addr(CHILD.sessionId), text: 'one more thing' }))).toMatchObject({ isError: true, text: expect.stringMatching(/^Not sent: /) })
    expect(store.mailbox.messages.feedOf(addr('h1'), { limit: 10 })).toEqual([])
  })

  it('and the mailbox itself, asked for that address, refuses it as elsewhere, not as gone', () => {
    expect(() => m.mailbox.send(addr('h1'), { to: addr(CHILD.sessionId), text: 'one more thing', needsReply: false })).toThrow(
      expect.objectContaining({ refusal: { why: 'cannot_write', to: addr(CHILD.sessionId), reason: 'elsewhere' } }),
    )
    expect(store.mailbox.messages.feedOf(addr('h1'), { limit: 10 })).toEqual([])
  })

  it('a session no linked machine lists is refused as one the caller cannot see', async () => {
    expect((await mgr.assistantSlot.runCentraluTool('h1', 'mail', mailInput({ action: 'send', to: 'm1.never', text: 'hello' }))).text).toContain('no session you can see matches "m1.never"')
  })
})
