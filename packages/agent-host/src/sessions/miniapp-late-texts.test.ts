import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeTree, tempRoot } from '../temp-dir.test-helpers.js'
import { testHost } from '../test-host.js'
import type { HookAnswer, LateText } from './hooks.js'
import { addressOf, mailReader, wireHostMail } from './host-mail.test-helpers.js'
import { managerWorld } from './manager.test-helpers.js'
import { trustedProject } from './trusted-project.test-helpers.js'

const root = tempRoot('cc-miniapp-late-')
afterAll(() => removeTree(root))

const LATE = { text: 'Memory answered late: note', adds: true }
const UNREACHED = { text: 'Memory could not be reached', adds: false }
const unreachedText = (name: string) => `${name} could not be reached`

let w: ReturnType<typeof managerWorld>
let project: { id: string }
let on: boolean
let come: (said: LateText | null) => Promise<void>

beforeEach(async () => {
  w = managerWorld()
  project = await trustedProject(w.rpc, root)
  on = true
  let resolve: (said: LateText | null) => void = () => {}
  const promise = new Promise<LateText | null>((r) => (resolve = r))
  come = async (said) => {
    resolve(said)
    await new Promise(setImmediate)
  }
  w.mgr.late.hooks.set({
    fire: (point) => (point === 'session.start' ? Promise.resolve<HookAnswer>({ parts: [], refused: null, missed: [], late: [{ miniapp: 'p1/memory', name: 'Memory', answer: promise }] }) : null),
    isOn: () => on,
  })
  wireHostMail(w.mgr, w.store)
})

const start = (more: object = {}) => w.mgr.starts.createSession({ projectId: project.id, cwd: root, tool: 'claude', permissionPreset: 'ask', ...more })
const send = (id: string) => w.rpc('agents.send', { sessionId: id, text: 'hello' })
const mails = (id: string) => mailReader(w.store).to(addressOf(id)).map((m) => m.message.body)
const waiting = () => w.store.settings.settingKeys('miniapp_late_text:')
const restarted = async () => {
  await w.mgr.tenure.disposeAll()
  const next = testHost(w.store, new Map([['claude', w.adapter]]), () => {})
  next.late.hooks.set({ fire: () => null, isOn: () => on })
  wireHostMail(next, w.store)
  next.apps.lateTexts.goOnAfterRestart(unreachedText)
  return next
}

describe('a mini app that is late at a start', () => {
  it.each([[LATE], [UNREACHED]])('is told of by one mail once the session has had an input: %j', async (said) => {
    const { id } = await start()
    await send(id)
    expect([mails(id), waiting().length]).toEqual([[], 1])
    await come(said)
    expect([mails(id), waiting()]).toEqual([[`[Centralu] Notice: ${said.text}`], []])
    await send(id)
    expect(mails(id)).toHaveLength(1)
  })

  it('starts no turn in a session that waits for its first message, and is told of after it', async () => {
    const { id } = await start()
    await come(LATE)
    expect([mails(id), w.adapter.last!.sent]).toEqual([[], []])
    await send(id)
    expect([mails(id), w.adapter.last!.sent, waiting()]).toEqual([[`[Centralu] Notice: ${LATE.text}`], ['hello'], []])
  })

  it('is told of after the first message a start came with', async () => {
    const { id } = await start({ initialPrompt: 'go' })
    await come(LATE)
    expect(mails(id)).toHaveLength(1)
  })

  it('is not told of when it had nothing to add', async () => {
    const { id } = await start()
    await send(id)
    await come(null)
    expect([mails(id), waiting()]).toEqual([[], []])
  })

  it('is not told of when it may add nothing to the project any more', async () => {
    const { id } = await start()
    await send(id)
    on = false
    await come(LATE)
    expect([mails(id), waiting()]).toEqual([[], []])
  })

  it('is not told of to a session that was archived meanwhile', async () => {
    const { id } = await start()
    await send(id)
    w.adapter.last!.finishTurn()
    await w.mgr.archive.archive(id)
    await come(LATE)
    expect([mails(id), waiting()]).toEqual([[], []])
  })

  it('leaves nothing behind for a start that failed', async () => {
    w.adapter.failCreate = 'no'
    await expect(start()).rejects.toThrow()
    await come(LATE)
    expect(waiting()).toEqual([])
  })

  it('is as good as its text at the start when it is taken off later, and is not in the start text too', async () => {
    const { id } = await start()
    await send(id)
    await come(LATE)
    w.adapter.last!.finishTurn()
    await w.mgr.processes.sleepSession(id)
    await send(id)
    expect(w.adapter.lastOpts!.systemPromptAppend ?? '').not.toContain('note')
    w.mgr.apps.startTexts.withdraw('p1/memory', [project.id], (name) => `${name} is off`)
    expect(w.adapter.last!.nudges).toEqual(['[Centralu] Notice: Memory is off'])
  })

  it('is asked no more after a host restart: the session is told once that it could not be reached', async () => {
    const { id } = await start()
    await send(id)
    await restarted()
    expect([mails(id), waiting()]).toEqual([[`[Centralu] Notice: ${UNREACHED.text}`], []])
    await come(LATE)
    await restarted()
    expect(mails(id)).toHaveLength(1)
  })

  it.each([['had come', LATE], ['had not come', null]])('waits for the first message also after a host restart, when its text %s', async (_what, came) => {
    const { id } = await start()
    if (came) await come(came)
    const next = await restarted()
    expect([mails(id), waiting()]).toEqual([[], [`miniapp_late_text:${id}`]])
    next.apps.lateTexts.hadInput(id)
    expect(mails(id)).toEqual([`[Centralu] Notice: ${(came ?? UNREACHED).text}`])
  })

  it('is told of once when the host stopped between the mail and its note of it', async () => {
    const { id } = await start()
    await send(id)
    const noted = w.store.settings.appSetting(waiting()[0]!)!
    await come(LATE)
    w.store.settings.setAppSetting(`miniapp_late_text:${id}`, noted)
    await restarted()
    expect([mails(id), waiting()]).toEqual([[`[Centralu] Notice: ${LATE.text}`], []])
  })

  it('is told of later when the mail could not be written', async () => {
    const { id } = await start()
    await send(id)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const broken = vi.spyOn(w.store.mailbox.messages, 'insert').mockImplementation(() => {
      throw new Error('disk full')
    })
    await come(LATE)
    broken.mockRestore()
    expect([mails(id), waiting().length]).toEqual([[], 1])
    await restarted()
    expect(mails(id)).toEqual([`[Centralu] Notice: ${LATE.text}`])
  })

  it('is told of to a session on a linked computer for as long as this one knows it', async () => {
    const known = vi.spyOn(w.mgr.mail.view, 'onLinkedMachine').mockImplementation((id) => (id === 'm1.here' ? { name: 'here' } : undefined))
    const late = [{ miniapp: 'p1/memory', name: 'Memory', answer: Promise.resolve(LATE) }]
    for (const id of ['m1.here', 'm1.gone']) w.mgr.apps.lateTexts.wait(id, late, { project: project.id, hadInput: true })
    await come(null)
    expect(known).toHaveBeenCalled()
    expect([mails('m1.here'), mails('m1.gone'), waiting()]).toEqual([[`[Centralu] Notice: ${LATE.text}`], [], []])
  })
})
