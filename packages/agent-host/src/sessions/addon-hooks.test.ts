import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HookPoint } from '@cc/protocol'
import { removeTree, tempRoot } from '../temp-dir.test-helpers.js'
import type { HookAnswer, HookGiven } from './hooks.js'
import { managerWorld } from './manager.test-helpers.js'
import { trustedProject } from './trusted-project.test-helpers.js'

const root = tempRoot('cc-addon-hooks-')
afterAll(() => removeTree(root))

const says = (text: string): HookAnswer => ({ parts: [{ addon: 'p1/memory', name: 'Memory', text }], refused: null, missed: [] })
const offText = (name: string) => `${name} is off.`
const OFF = '[Centralu] Notice: Memory is off.'

let w: ReturnType<typeof managerWorld>
let project: { id: string }
let asked: { point: HookPoint; session: object; given: HookGiven[HookPoint] }[]
let answer: (point: HookPoint, given: HookGiven[HookPoint]) => Promise<HookAnswer> | null

beforeEach(async () => {
  w = managerWorld()
  project = await trustedProject(w.rpc, root)
  asked = []
  answer = (point) => Promise.resolve(says(`note at ${point}`))
  w.mgr.late.hooks.set((point, session, given) => {
    asked.push({ point, session, given })
    return answer(point, given)
  })
})

const start = (more: object = {}) => w.mgr.starts.createSession({ projectId: project.id, cwd: root, tool: 'claude', permissionPreset: 'ask', ...more })
const at = (point: HookPoint) => asked.filter((a) => a.point === point)
const kept = (id: string) => w.store.settings.appSetting(`addon_start_text:${id}`)
const sleep = async () => {
  await w.mgr.tenure.disposeAll()
  w.mgr.processes.running.clear()
}
const startText = () => w.adapter.lastOpts!.systemPromptAppend ?? ''

describe('what an add-on adds at a start', () => {
  it('ends the start text of every process of the session, and is asked for once', async () => {
    const { id } = await start()
    expect(at('session.start')).toEqual([
      { point: 'session.start', session: { id, project: project.id, kind: 'worker', tool: 'claude' }, given: { by: 'person', askedBy: null, worktree: false, machine: null } },
    ])
    expect(startText().endsWith('note at session.start')).toBe(true)
    await sleep()
    w.adapter.lastOpts = null
    await w.rpc('agents.send', { sessionId: id, text: 'wake up' })
    expect(startText().endsWith('note at session.start')).toBe(true)
    expect(at('session.start')).toHaveLength(1)
  })

  it('is what the asker was given already, for a start that was asked about at the door', async () => {
    await start({ startTexts: says('from the door').parts })
    expect(startText().endsWith('from the door')).toBe(true)
    await start({ startTexts: [] })
    expect(startText()).not.toContain('note at')
    expect(at('session.start')).toEqual([])
  })

  it('is not kept for a start that failed', async () => {
    w.adapter.failCreate = 'no'
    await expect(start()).rejects.toThrow()
    expect(w.store.settings.settingKeys('addon_start_text:')).toEqual([])
  })

  it('leaves the start text alone when nobody has anything to add', async () => {
    answer = () => null
    const { id } = await start()
    const bare = startText()
    expect(kept(id)).toBeNull()
    w.mgr.late.hooks.set(() => null)
    await start()
    expect(startText()).toBe(bare)
  })
})

describe('an add-on taken off a project', () => {
  it('loses its start text in the sessions of that project alone, and each is told once', async () => {
    const { id } = await start()
    const handle = w.adapter.last!
    w.mgr.apps.startTexts.withdraw('p1/memory', ['another project'], offText)
    w.mgr.apps.startTexts.withdraw('p1/other', [project.id], offText)
    expect([kept(id) !== null, handle.nudges]).toEqual([true, []])
    w.mgr.apps.startTexts.withdraw('p1/memory', [project.id], offText)
    w.mgr.apps.startTexts.withdraw('p1/memory', [project.id], offText)
    expect([kept(id), handle.nudges]).toEqual([null, [OFF]])
    await sleep()
    answer = () => null
    await w.rpc('agents.send', { sessionId: id, text: 'wake up' })
    expect(startText()).not.toContain('note at')
    expect(w.adapter.last!.sent.at(-1)).toBe('wake up')
  })

  it.each([['asleep', true], ['in a tool that takes no nudge', false]])('tells a session %s in front of its next input, once', async (_how, asleep) => {
    const { id } = await start()
    if (asleep) await sleep()
    else w.adapter.last!.takesNudges = false
    answer = () => null
    w.mgr.apps.startTexts.withdraw('p1/memory', [project.id], offText)
    await w.rpc('agents.send', { sessionId: id, text: 'one' })
    await w.rpc('agents.send', { sessionId: id, text: 'two' })
    expect(w.adapter.last!.sent.slice(-2)).toEqual([`${OFF}\n\none`, 'two'])
    expect(kept(id)).toBeNull()
  })
})

describe('what an add-on adds to a turn', () => {
  it("goes beside the person's words in a tool that takes quiet input, and they keep their stamp", async () => {
    const { id } = await start()
    Object.assign(w.adapter, { quietInput: true })
    await w.rpc('agents.send', { sessionId: id, text: 'hello' })
    expect(w.adapter.last!.sent).toEqual(['hello'])
    expect(w.adapter.last!.aheads).toEqual(['note at turn.start'])
    expect(w.adapter.last!.origins).toEqual([{ kind: 'human' }])
  })

  it("comes after the person's words in a tool that does not, and they are not stamped human", async () => {
    const { id } = await start()
    await w.rpc('agents.send', { sessionId: id, text: 'hello' })
    answer = () => Promise.resolve({ parts: [], refused: null, missed: [] })
    await w.rpc('agents.send', { sessionId: id, text: 'again' })
    expect(w.adapter.last!.sent).toEqual(['hello\n\nnote at turn.start', 'again'])
    expect(w.adapter.last!.origins).toEqual([undefined, { kind: 'human' }])
    expect(at('turn.start').map((a) => a.given)).toEqual([{ source: 'person', text: 'hello' }, { source: 'person', text: 'again' }])
  })

  it('is not asked for a command of the tool', async () => {
    const { id } = await start()
    await w.rpc('agents.send', { sessionId: id, text: '/compact keep the plan' })
    expect(w.adapter.last!.sent).toEqual(['/compact keep the plan'])
    expect(at('turn.start')).toEqual([])
  })

  it('keeps the order of the inputs when the first is answered last', async () => {
    const { id } = await start()
    let first: (a: HookAnswer) => void = () => {}
    answer = (_point, given) => ('text' in given && given.text === 'one' ? new Promise((r) => (first = r)) : Promise.resolve(says('b')))
    const sent = [w.rpc('agents.send', { sessionId: id, text: 'one' }), w.rpc('agents.send', { sessionId: id, text: 'two' })]
    await vi.waitFor(() => expect(at('turn.start')).toHaveLength(2))
    first(says('a'))
    await Promise.all(sent)
    expect(w.adapter.last!.sent).toEqual(['one\n\na', 'two\n\nb'])
  })

  it('is not waited for after a Stop: every message still being asked about goes back to its sender, and the next one is sent', async () => {
    const { id } = await start()
    answer = (_point, given) => ('text' in given && given.text === 'three' ? null : new Promise(() => {}))
    const sent = ['one', 'two'].map((text) => expect(w.rpc('agents.send', { sessionId: id, text })).rejects.toThrow('Stopped before it was sent.'))
    await vi.waitFor(() => expect(at('turn.start')).toHaveLength(2))
    const before = w.events.length
    const stop = vi.spyOn(w.adapter.last!, 'interrupt')
    await w.rpc('agents.interrupt', { sessionId: id })
    await Promise.all(sent)
    expect([stop.mock.calls, w.events.slice(before)]).toEqual([[], []])
    await w.rpc('agents.send', { sessionId: id, text: 'three' })
    expect(w.adapter.last!.sent).toEqual(['three'])
  })

  it('stops the running turn too when a message to it is still being asked about', async () => {
    const { id } = await start()
    await w.rpc('agents.send', { sessionId: id, text: 'one' })
    const stop = vi.spyOn(w.adapter.last!, 'interrupt')
    answer = () => new Promise(() => {})
    const sent = expect(w.rpc('agents.send', { sessionId: id, text: 'two' })).rejects.toThrow('Stopped before it was sent.')
    await vi.waitFor(() => expect(at('turn.start')).toHaveLength(2))
    await w.rpc('agents.interrupt', { sessionId: id })
    await sent
    expect(stop).toHaveBeenCalledOnce()
  })

  it('leaves mail in the mailbox when it is stopped while asked about', async () => {
    const { id } = await start()
    answer = () => new Promise(() => {})
    const taken = vi.fn()
    const given = w.mgr.events.deliverMail(id, { text: 'mail', quiet: false, line: '', taken })
    await vi.waitFor(() => expect(at('turn.start')).toHaveLength(1))
    w.mgr.inputs.interrupt(id)
    await expect(given).rejects.toMatchObject({ name: 'MailNotAtRest' })
    expect([taken.mock.calls, w.adapter.last!.sent]).toEqual([[], []])
  })

  it('keeps a session from counting as at rest while it is asked for', async () => {
    const { id } = await start()
    let give: (a: HookAnswer) => void = () => {}
    answer = () => new Promise((r) => (give = r))
    const sent = w.rpc('agents.send', { sessionId: id, text: 'one' })
    await vi.waitFor(() => expect(at('turn.start')).toHaveLength(1))
    expect(await w.mgr.archive.trash.archiveIfAtRest(id)).toMatchObject({ archived: false })
    give(says('a'))
    await sent
    expect(w.adapter.last!.sent).toEqual(['one\n\na'])
  })

  it("says who the input is from", async () => {
    const { id } = await start()
    await w.mgr.inputs.send(id, 'from a session', undefined, { sessionId: 'caller', name: 'Caller' })
    expect(at('turn.start').map((a) => a.given)).toMatchObject([{ source: 'mail' }])
  })
})
