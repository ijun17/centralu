import type { SessionInfo } from '@cc/protocol'
import { beforeEach, describe, expect, it } from 'vitest'
import type { Store } from '../dev-services/store.js'
import type { FakeAdapter } from './manager.test-helpers.js'
import { managerWorld, projectDirs } from './manager.test-helpers.js'
import type { TestHost } from '../test-host.js'
import { SESSION_TEXTS } from './session-texts.test-helpers.js'
import { MINIAPP_NAMES_PREFIX } from '../miniapps/miniapps.test-helpers.js'
import { addressOf, wireHostMail } from './host-mail.test-helpers.js'
import { trustedProject } from './trusted-project.test-helpers.js'

let store: Store
let adapter: FakeAdapter
let mgr: TestHost
let rpc: ReturnType<typeof managerWorld>['rpc']
const dir = projectDirs()

beforeEach(() => {
  ;({ store, adapter, mgr, rpc } = managerWorld())
})

const LINE = `[Centralu] Notice: ${SESSION_TEXTS.rootApps}`

describe('the one-time line on root apps no longer attached (#1205)', () => {
  it('goes before the first turn of an Assistant that had a root app, once', async () => {
    const orc = await mgr.assistantSlot.assistant()
    store.settings.setAppSetting(`${MINIAPP_NAMES_PREFIX}${orc.id}`, JSON.stringify({ '_user/timer': 'app-timer', 'p1/board': 'app-board' }))
    await mgr.inputs.send(orc.id, 'what is on the board?')
    await mgr.inputs.send(orc.id, 'and now?')
    const sent = adapter.handleOf(orc.id)!.sent
    expect(sent[0]).toBe(`${LINE}\n\nwhat is on the board?`)
    expect(sent[1]).toBe('and now?')
    expect(SESSION_TEXTS.rootApps).toContain('miniapp(action="find")')
    const said = store.messages.loadMessages(orc.id).filter((r) => r.role === 'user').map((r) => (r.payload as { text: string }).text)
    expect(said).toEqual(['what is on the board?', 'and now?'])
  })

  it("goes before the mail's words when mail is the first turn", async () => {
    wireHostMail(mgr, store)
    const orc = await mgr.assistantSlot.assistant()
    const tools = adapter.lastCentraluTools!
    store.settings.setAppSetting(`${MINIAPP_NAMES_PREFIX}${orc.id}`, JSON.stringify({ 'p1/board': 'app-board' }))
    const cwd = dir('cc-notice-')
    const { id: projectId } = await trustedProject(rpc, cwd)
    const started = await tools.run('sessions', { action: 'create', args: { task: 'tell me when done', project: projectId } })
    expect(started.text).toMatch(/^Started /)
    const worker = adapter.last!
    expect(worker.sessionId).not.toBe(orc.id)
    expect(worker.sent).toEqual([expect.stringContaining('tell me when done')])
    const [task] = store.mailbox.messages.feedOf(addressOf(worker.sessionId), { limit: 10 })
    const replied = await mgr.assistantSlot.runCentraluTool(worker.sessionId, 'mail', { action: 'reply', args: { mailId: task!.id, kind: 'answer', text: 'done' } })
    expect(replied.isError).toBeFalsy()
    await new Promise((r) => setTimeout(r, 0))
    const sent = adapter.handleOf(orc.id)!.sent[0]!
    expect(sent.startsWith(`${LINE}\n\n`)).toBe(true)
    expect(sent).toContain('> done')
  })

  it('is not said to an Assistant that had only user-folder apps, nor later when it attaches a root app itself', async () => {
    const orc = await mgr.assistantSlot.assistant()
    store.settings.setAppSetting(`${MINIAPP_NAMES_PREFIX}${orc.id}`, JSON.stringify({ '_user/timer': 'app-timer' }))
    await mgr.inputs.send(orc.id, 'hello')
    store.settings.setAppSetting(`${MINIAPP_NAMES_PREFIX}${orc.id}`, JSON.stringify({ '_user/timer': 'app-timer', 'p1/board': 'app-board' }))
    await mgr.inputs.send(orc.id, 'again')
    expect(adapter.handleOf(orc.id)!.sent).toEqual(['hello', 'again'])
  })

  it('is never said to a session that is not the Assistant', async () => {
    const orc = await mgr.assistantSlot.assistant()
    store.settings.setAppSetting(`${MINIAPP_NAMES_PREFIX}${orc.id}`, JSON.stringify({ 'p1/board': 'app-board' }))
    const cwd = dir('cc-notice-')
    const { id: projectId } = await trustedProject(rpc, cwd)
    const worker = (await rpc('agents.createSession', { projectId, cwd, tool: 'claude' })) as SessionInfo
    store.settings.setAppSetting(`${MINIAPP_NAMES_PREFIX}${worker.id}`, JSON.stringify({ 'p2/board': 'app-board' }))
    await mgr.inputs.send(worker.id, 'hi')
    expect(adapter.handleOf(worker.id)!.sent).toEqual(['hi'])
  })
})
