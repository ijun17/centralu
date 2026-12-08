/**
 * Mail to a child this hub started on a linked machine (#2067): the mail tool sends it to that machine (item 2; since #1948 its starter's send is
 * more work through the link, as agent_session's send was), and with no link to it the send is refused at once, never as a session this host never had (`unknown`) or one in the archive (`gone`) while it is alive there.
 * The mailbox itself never writes to another computer's session (`elsewhere`). Delivery over a real link: links/linked-mail-across.test.ts.
 */
import { mailInput } from '../mail/mail-tool.test-helpers.js'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { sessionLiveDefaults } from '@cc/protocol'
import { Store } from '../dev-services/store.js'
import type { HostMail } from '../mail/host-mail.js'
import { scriptedAdapters } from '../links/scripted-agent.test-helpers.js'
import { addressOf as addr, wireHostMail } from './host-mail.test-helpers.js'
import { HostSessionManager } from '../host-session-manager.js'
import { REMOTE_AGENTS_KEY } from './remote/remote-agents.js'

const CHILD = { sessionId: 'm1.c1', callerId: 'h1', machineId: 'm1', machine: 'Box', name: 'Child', tool: 'claude', project: 'api', startedAt: 1, sent: 'TASK' }

let store: Store
let mgr: HostSessionManager
let m: HostMail

beforeEach(() => {
  store = new Store()
  store.sessions.upsertSession({
    id: 'h1', projectId: null, kind: 'worker', name: 'Parent', tool: 'claude', externalId: 'ext-h1', autoNamed: false,
    state: 'idle', lastReadSeq: 0, lastSeq: 0, createdAt: 1, waitingSince: null, live: false, model: null, effort: null, verbosity: null,
    serviceTier: null, permissionPreset: 'ask', importedFrom: null, worktree: null, parentSessionId: null, scopeSessionIds: null,
    roleAppend: null, appId: null, ...sessionLiveDefaults(),
  })
  // The hub's record of the child it started on the linked machine, as a hub restart reads it back
  store.settings.setAppSetting(REMOTE_AGENTS_KEY, JSON.stringify([CHILD]))
  mgr = new HostSessionManager(store, scriptedAdapters(), () => {})
  m = wireHostMail(mgr, store)
})
afterEach(async () => {
  m.delivery.stop()
  await mgr.tenure.disposeAll()
  store.close()
})

describe('mail to a child on a linked machine (#2067)', () => {
  // #1948: mail to a child of the caller's is more work, here or on a linked machine, as agent_session's send was; to any other session there it is mail
  it('with no link to its machine is out of view, refused at once and written nowhere; by its address it is refused as one', async () => {
    const sent = await mgr.assistantSlot.runCentraluTool('h1', 'mail', mailInput({ action: 'send', to: CHILD.sessionId, text: 'one more thing' }))
    // A session out of the linked machines' view, as with no link to its machine, is one the caller cannot see
    expect(sent).toMatchObject({ isError: true, text: expect.stringContaining('no session you can see matches "m1.c1"') })
    expect(await mgr.assistantSlot.runCentraluTool('h1', 'mail', mailInput({ action: 'send', to: addr(CHILD.sessionId), text: 'one more thing' }))).toMatchObject({ isError: true, text: expect.stringMatching(/^Not sent: /) })
    expect(store.mailbox.feedOf(addr('h1'), { limit: 10 })).toEqual([])
  })

  it('and the mailbox itself, asked for that address, refuses it as elsewhere, not as gone', () => {
    expect(() => m.mailbox.send(addr('h1'), { to: addr(CHILD.sessionId), text: 'one more thing', needsReply: false })).toThrow(
      expect.objectContaining({ refusal: { why: 'cannot_write', to: addr(CHILD.sessionId), reason: 'elsewhere' } }),
    )
    expect(store.mailbox.feedOf(addr('h1'), { limit: 10 })).toEqual([])
  })

  it('a session no linked machine lists is refused as one the caller cannot see', async () => {
    expect((await mgr.assistantSlot.runCentraluTool('h1', 'mail', mailInput({ action: 'send', to: 'm1.never', text: 'hello' }))).text).toContain('no session you can see matches "m1.never"')
  })
})
