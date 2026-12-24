import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HookPoint } from '@cc/protocol'
import { namedFolder, removeTree, tempRoot } from '../temp-dir.test-helpers.js'
import type { HookAnswer, HookGiven } from './hooks.js'
import { addressOf, wireHostMail } from './host-mail.test-helpers.js'
import { managerWorld } from './manager.test-helpers.js'
import { testHost } from '../test-host.js'
import { trustedProject } from './trusted-project.test-helpers.js'

const root = tempRoot('cc-miniapp-hooks-')
afterAll(() => removeTree(root))

const says = (text: string): HookAnswer => ({ parts: [{ miniapp: 'p1/memory', name: 'Memory', text }], refused: null, missed: [], late: [] })
const offText = (name: string) => `${name} is off.`
const OFF = '[Centralu] Notice: Memory is off.'

let w: ReturnType<typeof managerWorld>
let project: { id: string }
let off: string[]
let asked: { point: HookPoint; session: object; given: HookGiven[HookPoint] }[]
let answer: (point: HookPoint, given: HookGiven[HookPoint]) => Promise<HookAnswer> | null

beforeEach(async () => {
  w = managerWorld()
  project = await trustedProject(w.rpc, root)
  asked = []
  off = []
  answer = (point) => Promise.resolve(says(`note at ${point}`))
  w.mgr.late.hooks.set({
    fire: (point, session, given) => {
      asked.push({ point, session, given })
      return answer(point, given)
    },
    askAgain: async () => null,
    isOn: (_point, miniapp, of) => of === project.id && !off.includes(miniapp),
  })
})

const start = (more: object = {}) => w.mgr.starts.createSession({ projectId: project.id, cwd: root, tool: 'claude', permissionPreset: 'ask', ...more })
const at = (point: HookPoint) => asked.filter((a) => a.point === point)
const kept = (id: string) => w.store.settings.appSetting(`miniapp_start_text:${id}`)
const sleep = (id: string) => w.mgr.processes.sleepSession(id)
const startText = () => w.adapter.lastOpts!.systemPromptAppend ?? ''

describe('what a mini app adds at a start', () => {
  it('ends the start text of every process of the session, and is asked for once', async () => {
    const { id } = await start()
    expect(at('session.start')).toEqual([
      { point: 'session.start', session: { id, project: project.id, kind: 'worker', tool: 'claude' }, given: { by: 'person', askedBy: null, worktree: false, machine: null } },
    ])
    expect(startText().endsWith('note at session.start')).toBe(true)
    await sleep(id)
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

  it.each([
    ['while it was asked', { answers: true }],
    ['after it was asked at the door', { startTexts: says('from the door').parts }],
  ])('is left out when the mini app was taken off the project %s', async (_when, { answers, ...more }: { answers?: boolean; startTexts?: HookAnswer['parts'] }) => {
    answer = async () => {
      off.push('p1/memory')
      return says('note at session.start')
    }
    if (!answers) off.push('p1/memory')
    const { id } = await start(more)
    expect([kept(id), at('session.start').length]).toEqual([null, answers ? 1 : 0])
    expect(startText()).not.toMatch(/note at|from the door/)
  })

  it("is what the other computer's mini apps gave, for a start asked for there", async () => {
    off.push('p1/memory')
    await start({ fromHub: { callerPreset: 'ask', startTexts: says('from there').parts } })
    expect(startText().endsWith('from there')).toBe(true)
    expect(asked).toEqual([])
  })

  it('is asked for here, as for an agent, when the computer that asks for the start says nothing of it, and a no holds', async () => {
    const { id } = await start({ fromHub: { callerPreset: 'ask' } })
    expect(at('session.start').map((a) => a.given)).toMatchObject([{ by: 'agent', askedBy: null }])
    expect(kept(id)).not.toBeNull()
    answer = async () => ({ parts: [], refused: 'the mini app "Queue" said: full', missed: [], late: [] })
    await expect(start({ fromHub: { callerPreset: 'ask' } })).rejects.toThrow('Could not start claude session: the mini app "Queue" said: full')
    expect(w.mgr.table.listSessions()).toHaveLength(1)
  })

  const startWithNoteOf = async (folder: string) => {
    const own = await trustedProject(w.rpc, namedFolder(root, folder))
    answer = async () => ({ ...says(''), parts: [{ miniapp: `${own.id}/memory`, name: 'Memory', text: 'note of own' }] })
    const { id } = await start()
    expect(startText()).toContain('note of own')
    await sleep(id)
    return { id, trust: (trusted: boolean) => w.store.projects.setProjectTrusted(own.id, trusted) }
  }
  const nextHost = () => {
    w.adapter.lastOpts = null
    return testHost(w.store, new Map([['claude', w.adapter]]), () => {})
  }

  it.each([
    ['is given', true],
    ['is not given, nor once it is trusted again', false],
  ])('%s after a host restart that finds its project trusted: %s', async (_what, trusted) => {
    const { id, trust } = await startWithNoteOf(`own-${trusted}`)
    trust(trusted)
    const next = nextHost()
    await next.processes.resumeSession(id)
    expect(startText().includes('note of own')).toBe(trusted)
    await next.processes.sleepSession(id)
    trust(true)
    w.adapter.lastOpts = null
    await next.processes.resumeSession(id)
    expect(startText().includes('note of own')).toBe(trusted)
  })

  it('is taken back by a host that starts while its project is not trusted, and the session is told, also when it is trusted again before the session runs', async () => {
    const { id, trust } = await startWithNoteOf('own-back')
    trust(false)
    const next = nextHost()
    next.apps.startTexts.followTrust(offText)
    trust(true)
    await next.processes.resumeSession(id)
    expect(startText()).not.toContain('note of own')
    expect(next.apps.startTexts.takeOff(id)).toEqual(['Memory is off.'])
  })

  it('is not kept for a start that failed', async () => {
    w.adapter.failCreate = 'no'
    await expect(start()).rejects.toThrow()
    expect(w.store.settings.settingKeys('miniapp_start_text:')).toEqual([])
  })

  it('leaves the start text alone when nobody has anything to add', async () => {
    answer = () => null
    const { id } = await start()
    const bare = startText()
    expect(kept(id)).toBeNull()
    w.mgr.late.hooks.set({ fire: () => null, askAgain: async () => null, isOn: () => true })
    await start()
    expect(startText()).toBe(bare)
  })
})

describe('the first message of a session that was handed off', () => {
  const opening = 'Go on with "old". Its note follows.'
  const heir = (more: object = {}) => start({ initialPrompt: opening, handoff: { from: 'old', note: 'the note', fromSessionId: null }, ...more })

  it('is asked about like any input, and the text goes with it', async () => {
    const { id } = await heir()
    expect(at('turn.start')).toEqual([{ point: 'turn.start', session: { id, project: project.id, kind: 'worker', tool: 'claude' }, given: { source: 'centralu', text: opening } }])
    expect(w.adapter.last!.sent).toEqual([`${opening}\n\nnote at turn.start`])
  })

  it('goes alone when nobody has anything to add', async () => {
    answer = () => null
    await heir()
    expect(w.adapter.last!.sent).toEqual([opening])
  })

  it('stays ahead of a message the person sends while it is asked about', async () => {
    let give: (a: HookAnswer) => void = () => {}
    answer = (point, given) => ('text' in given && given.text === opening ? new Promise((r) => (give = r)) : point === 'turn.start' ? Promise.resolve(says('b')) : null)
    const starting = heir()
    await vi.waitFor(() => expect(at('turn.start')).toHaveLength(1))
    const id = w.mgr.table.listSessions()[0]!.id
    const next = w.rpc('agents.send', { sessionId: id, text: 'two' })
    await vi.waitFor(() => expect(at('turn.start')).toHaveLength(2))
    give(says('a'))
    await Promise.all([starting, next])
    expect(w.adapter.last!.sent).toEqual([`${opening}\n\na`, 'two\n\nb'])
  })

  it('is not sent after a Stop while it is asked about: the session stays, and says so', async () => {
    answer = (point) => (point === 'turn.start' ? new Promise(() => {}) : null)
    const starting = heir()
    await vi.waitFor(() => expect(at('turn.start')).toHaveLength(1))
    const id = w.mgr.table.listSessions()[0]!.id
    await w.rpc('agents.interrupt', { sessionId: id })
    expect((await starting).id).toBe(id)
    expect(w.adapter.last!.sent).toEqual([])
    expect(w.events).toContainEqual(expect.objectContaining({ type: 'notice', sessionId: id, text: expect.stringContaining('The first message was not sent') }))
  })

  describe('while it is asked about', () => {
    let give: (a: HookAnswer) => void
    let starting: ReturnType<typeof heir>
    let id: string
    const texts = () => w.store.messages.loadMessages(id, 20).filter((r) => r.role === 'user').map((r) => (r.payload as { text: string }).text)
    beforeEach(async () => {
      answer = (point) => (point === 'turn.start' ? new Promise((r) => (give = r)) : null)
      const create = w.adapter.createSession.bind(w.adapter)
      vi.spyOn(w.adapter, 'createSession').mockImplementationOnce(async (...a) => Object.assign(await create(...a), { externalId: null }))
      starting = heir()
      await vi.waitFor(() => expect(at('turn.start')).toHaveLength(1))
      id = w.mgr.table.listSessions()[0]!.id
    })
    const next = async () => {
      answer = () => null
      const later = testHost(w.store, w.adapters, () => {})
      await later.events.deliverNow(id, 'again', undefined, undefined, false)
      expect(w.adapter.last!.sent).toEqual(['again'])
      expect(w.adapter.lastOpts!.resumeExternalId).toBeUndefined()
    }

    it('it is not stored yet, so a host killed then leaves none that looks sent, and the session goes on', async () => {
      expect(texts()).toEqual([])
      await next()
      give(says(''))
      await starting
    })

    it('it is stored and sent together once that is answered', async () => {
      give(says('a'))
      await starting
      expect([texts(), w.adapter.last!.sent]).toEqual([[opening], [`${opening}\n\na`]])
    })

    it('a host that ends does not send it, says so, and the session goes on in the next host', async () => {
      const process = w.adapter.last!
      const ending = w.mgr.tenure.disposeAll()
      give(says('a'))
      await expect(starting).rejects.toMatchObject({ data: { reason: 'quitting' } })
      await ending
      expect([process.sent, texts()]).toEqual([[], [opening]])
      expect(w.events).toContainEqual(expect.objectContaining({ type: 'notice', sessionId: id, text: expect.stringContaining('The first message was not sent') }))
      await next()
    })
  })

  it('made by the Assistant is a start an agent asks for: it is named, and a no holds', async () => {
    const handedOffBy = () => ({ by: 'Assistant', tool: 'claude' as const, successorId: 'x' })
    await heir({ handedOffBy, initialFrom: { sessionId: 'the-assistant', name: 'Assistant' } })
    expect(at('session.start').map((a) => a.given)).toMatchObject([{ by: 'agent', askedBy: 'the-assistant' }])
    await heir()
    expect(at('session.start').map((a) => a.given)[1]).toMatchObject({ by: 'person', askedBy: null })
    answer = async () => ({ parts: [], refused: 'the mini app "Queue" said: full', missed: [], late: [] })
    await expect(heir({ handedOffBy, initialFrom: { sessionId: 'the-assistant', name: 'Assistant' } })).rejects.toThrow('the mini app "Queue" said: full')
  })
})

describe('what a mini app adds after a compaction nobody set a step for', () => {
  const COMPACTED = '[Centralu] Notice: The conversation was compacted.\n\nnote at compact'

  it("is asked for after the person's /compact and after one the tool does itself, and is given quietly", async () => {
    const { id } = await start()
    const handle = w.adapter.last!
    for (const trigger of ['manual', 'auto'] as const) handle.emitEvent({ type: 'compaction', sessionId: id, failed: false, trigger })
    await vi.waitFor(() => expect(handle.nudges).toEqual([COMPACTED, COMPACTED]))
    expect(at('compact').map((a) => a.given)).toEqual([{ phase: 'done', percent: null }, { phase: 'done', percent: null }])
    expect(handle.sent).toEqual([])
  })

  it('is not asked for after one that failed', async () => {
    const { id } = await start()
    w.adapter.last!.emitEvent({ type: 'compaction', sessionId: id, failed: true })
    expect(at('compact')).toEqual([])
  })

  it('goes in front of the next input in a tool that takes no quiet text', async () => {
    const { id } = await start()
    const handle = w.adapter.last!
    Object.assign(handle, { nudge: undefined })
    handle.emitEvent({ type: 'compaction', sessionId: id, failed: false })
    await vi.waitFor(() => expect(w.store.settings.appSetting(`compact_notes:${id}`)).not.toBeNull())
    answer = () => null
    await w.rpc('agents.send', { sessionId: id, text: 'one' })
    await w.rpc('agents.send', { sessionId: id, text: 'two' })
    expect(handle.sent).toEqual([`${COMPACTED}\n\none`, 'two'])
  })
})

describe('a mini app taken off a project', () => {
  it('loses its start text in the sessions of that project alone, and each is told once', async () => {
    const { id } = await start()
    const handle = w.adapter.last!
    w.mgr.apps.startTexts.withdraw('p1/memory', ['another project'], offText)
    w.mgr.apps.startTexts.withdraw('p1/other', [project.id], offText)
    expect([kept(id) !== null, handle.nudges]).toEqual([true, []])
    w.mgr.apps.startTexts.withdraw('p1/memory', [project.id], offText)
    w.mgr.apps.startTexts.withdraw('p1/memory', [project.id], offText)
    expect([kept(id), handle.nudges]).toEqual([null, [OFF]])
    await sleep(id)
    answer = () => null
    await w.rpc('agents.send', { sessionId: id, text: 'wake up' })
    expect(startText()).not.toContain('note at')
    expect(w.adapter.last!.sent.at(-1)).toBe('wake up')
  })

  it.each([['asleep', true], ['in a tool that takes no nudge', false]])('tells a session %s in front of its next input, once', async (_how, asleep) => {
    const { id } = await start()
    if (asleep) await sleep(id)
    else w.adapter.last!.takesNudges = false
    answer = () => null
    w.mgr.apps.startTexts.withdraw('p1/memory', [project.id], offText)
    await w.rpc('agents.send', { sessionId: id, text: 'one' })
    await w.rpc('agents.send', { sessionId: id, text: 'two' })
    expect(w.adapter.last!.sent.slice(-2)).toEqual([`${OFF}\n\none`, 'two'])
    expect(kept(id)).toBeNull()
  })
})

describe('what a mini app adds to a turn', () => {
  it("goes beside the person's words in a tool that takes quiet input, and they keep their stamp", async () => {
    const { id } = await start()
    Object.assign(w.adapter, { quietInput: true })
    await w.rpc('agents.send', { sessionId: id, text: 'hello' })
    expect(w.adapter.last!.sent).toEqual(['hello'])
    expect(w.adapter.last!.aheads).toEqual(['note at turn.start'])
    expect(w.adapter.last!.origins).toEqual([{ kind: 'human' }])
  })

  it("goes in the same message as a notice in front of the person's words, which then are not stamped human", async () => {
    const { id } = await start()
    Object.assign(w.adapter, { quietInput: true })
    w.adapter.last!.takesNudges = false
    w.mgr.apps.startTexts.withdraw('p1/memory', [project.id], offText)
    await w.rpc('agents.send', { sessionId: id, text: 'hello' })
    expect(w.adapter.last!.sent).toEqual([`${OFF}\n\nhello\n\nnote at turn.start`])
    expect(w.adapter.last!.origins).toEqual([undefined])
  })

  it("comes after the person's words in a tool that does not, and they are not stamped human", async () => {
    const { id } = await start()
    await w.rpc('agents.send', { sessionId: id, text: 'hello' })
    answer = () => Promise.resolve({ parts: [], refused: null, missed: [], late: [] })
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

  describe('for mail', () => {
    let id: string
    let gives: ((a: HookAnswer) => void)[]
    let mail: (body: string) => void
    beforeEach(async () => {
      Object.assign(w.adapter.capabilities, { midTurnInput: true })
      ;({ id } = await start())
      gives = []
      answer = () => new Promise((r) => void gives.push(r))
      const { mailbox } = wireHostMail(w.mgr, w.store)
      mail = (body) => void mailbox.notice(addressOf(id), { body, facts: {} })
    })
    const askedFor = (n: number) => vi.waitFor(() => expect(at('turn.start')).toHaveLength(n))

    it('is asked for once when the turn it was to join ends while it is asked for', async () => {
      mail('one')
      await askedFor(1)
      mail('two')
      gives[0]!(says('a'))
      await askedFor(2)
      w.adapter.last!.finishTurn()
      gives[1]!(says('b'))
      await vi.waitFor(() => expect(w.adapter.last!.sent).toEqual(['one\n\na', 'two\n\nb']))
      expect(at('turn.start')).toHaveLength(2)
    })

    it('is asked for once when a message that was asked for first starts a turn it can join', async () => {
      const typed = w.rpc('agents.send', { sessionId: id, text: 'hello' })
      mail('one')
      await askedFor(2)
      gives[0]!(says('a'))
      gives[1]!(says('b'))
      await typed
      await vi.waitFor(() => expect(w.adapter.last!.sent).toEqual(['hello\n\na', 'one\n\nb']))
      expect(at('turn.start')).toHaveLength(2)
    })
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
