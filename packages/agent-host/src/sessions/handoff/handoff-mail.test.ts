import { mailInput } from '../../mail/mail.test-helpers.js'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NormalizedEvent, ToolName } from '@cc/protocol'
import type { AgentAdapter } from '../../adapters/contract.js'
import { handoffNotePath, writeHandoffNote } from './handoff-note-files.js'
import { Store } from '../../dev-services/store.js'
import { PERSON } from '../../kernel/address.js'
import { testHost, type TestHost } from '../../test-host.js'
import { Adapter } from '../fake-claude.test-helpers.js'
import { memoryUpdateFolder } from '../../updates/updates.test-helpers.js'
import type { UpdateResumeFolder } from '../../updates/updates.test-helpers.js'
import { addressOf, mailReader, wireHostMail } from '../host-mail.test-helpers.js'
import { SLOW, eventually } from '../../../../../tooling/test-timing.js'

let store: Store
let root: string
let events: NormalizedEvent[]
let read: ReturnType<typeof mailReader>
const hosts: TestHost[] = []

beforeEach(() => {
  store = new Store()
  root = realpathSync(mkdtempSync(join(tmpdir(), 'cc-handoff-mail-')))
  events = []
  read = mailReader(store)
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  for (const mgr of hosts.splice(0)) await mgr.tenure.disposeAll()
  store.close()
  rmSync(root, { recursive: true, force: true })
})

function host(updateResume?: UpdateResumeFolder) {
  const claude = new Adapter()
  const adapters = new Map<ToolName, AgentAdapter>([['claude', claude]])
  const mgr = testHost(store, adapters, (e) => events.push(e), undefined, { worktreeRoot: join(root, 'worktrees'), ...(updateResume ? { updateResume } : {}) })
  mgr.merges.prLookup = async () => null
  hosts.push(mgr)
  const m = wireHostMail(mgr, store)
  m.delivery.start()
  return { mgr, claude, m }
}
type Host = ReturnType<typeof host>

async function parentOf(h: Host) {
  const project = await h.mgr.projects.creation.addProject(root)
  await h.mgr.projects.registry.setProjectTrusted(project.id, true)
  const parent = (await h.mgr.starts.createSession({ projectId: project.id, cwd: root, tool: 'claude' })).id
  h.mgr.sessionSettings.rename(parent, 'Planner')
  return { project: project.id, parent }
}

async function session(h: Host, project: string) {
  return (await h.mgr.starts.createSession({ projectId: project, cwd: root, tool: 'claude' })).id
}

async function startChild(h: Host, parent: string, task: string) {
  const started = await h.mgr.children.start(parent, { task })
  if (!started.ok) throw new Error(started.error)
  return started.sessionId
}

async function handOff(h: Host, project: string, from: string, deleteOld = true, says = deleteOld) {
  await writeHandoffNote(project, from, 'NOTE BODY: where things stand')
  const heir = (await h.mgr.starts.createSession({
    projectId: project, cwd: root, tool: 'claude',
    initialPrompt: 'You are taking over. Read the note.',
    handoff: { from: 'Planner', note: 'NOTE BODY: where things stand', fromSessionId: from, ...(says ? { removesOriginal: true } : {}) },
  })).id
  if (deleteOld) await h.mgr.archive.trash.trashSession(from)
  return heir
}

const OPENING = '[Centralu] Notice: You are taking over. Read the note.'
const at = addressOf
const ask = (h: Host, from: string, to: string[], text: string) => h.m.mailbox.send(at(from), { to: at(to[0]!), text, needsReply: true })
const answer = (h: Host, from: string, to: string, text: string) => h.m.mailbox.reply(at(from), { mailId: to, kind: 'answer', text }).message
const give = (h: Host, from: string, to: string, text: string) => h.m.mailbox.send(from === PERSON ? PERSON : at(from), { to: at(to), text, needsReply: true })
const pendingFor = (recipient: string, messageId: string) => store.mailbox.delivery.pendingFor(at(recipient), Number.MAX_SAFE_INTEGER).some((p) => p.message.id === messageId)
const taskTo = (child: string, sender: string) => read.to(at(child)).filter((x) => x.message.needsReply && x.message.sender === at(sender)).map((x) => x.message)
const replies = async (h: Host, child: string, text: string) => {
  const [task] = read.to(at(child)).filter((x) => x.message.needsReply)
  return h.m.mailbox.reply(at(child), { mailId: task!.message.id, kind: 'answer', text }).to
}
const unreadLine = (firstLine: string, id: string) =>
  `- mail message "${firstLine}" — unread, now waiting for you — handle: ${id}. It was addressed to the previous session and is yours to read and answer now. Read it with the mail tool.`

describe("a handoff moves the original's mail to the session that took over (#1574)", () => {
  it("case 1, the original stays: the mail of the child that moved goes to the successor, the rest stays, and the child's reply goes to the successor", async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    const x = await session(h, project)
    const child = await startChild(h, parent, 'long work')
    expect(taskTo(child, parent)).toHaveLength(1)
    const fromChild = ask(h, child, [parent], 'Which branch?')
    const fromX = ask(h, x, [parent], 'X asks A')
    h.claude.turnsStopping = true
    const heir = await handOff(h, project, parent, false)

    expect(read.row(fromChild.id, at(heir))).toMatchObject({ settled: null, deliveredAt: null })
    expect(read.row(fromChild.id, at(parent))).toBeUndefined()
    expect(read.row(fromX.id, at(parent))).toMatchObject({ settled: null })
    expect(read.row(fromX.id, at(heir))).toBeUndefined()
    expect((await h.mgr.assistantSlot.runCentraluTool(heir, 'mail', mailInput({ action: 'read', thread: fromChild.id }))).isError).toBeFalsy()
    const note = readFileSync(handoffNotePath(project, parent), 'utf8')
    expect(note).toContain('The previous session started or asked for these, or held these mail messages. They are yours now as each line says')
    expect(note).toContain(unreadLine('Which branch?', fromChild.id))
    expect(note).not.toContain(fromX.id)

    expect(taskTo(child, heir)).toHaveLength(1)
    expect(await replies(h, child, 'done here')).toBe(at(heir))
  })

  it("case 2, the handoff removes the original: the child's reply goes to the successor, not the person", async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    const child = await startChild(h, parent, 'long work')
    const heir = await handOff(h, project, parent)
    expect(store.sessions.listSessions().find((s) => s.id === child)?.askedBy).toBe(heir)

    expect(await replies(h, child, 'done here')).toBe(at(heir))
    expect(read.to(PERSON)).toEqual([])
  })

  it('case 3, the unread answer to what it asked and work it was given by mail move; the giver is told nothing stopped', async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    const x = await session(h, project)
    const g = await session(h, project)
    const asked = ask(h, parent, [x], 'what?')
    const answered = answer(h, x, asked.id, 'the answer')
    const given = give(h, g, parent, 'G gives A work')

    h.claude.turnsStopping = true
    const heir = await handOff(h, project, parent)
    expect(read.row(answered.id, at(heir))).toMatchObject({ deliveredAt: null, readAt: null })
    expect(read.row(answered.id, at(parent))).toBeUndefined()
    expect(read.row(given.id, at(heir))).toMatchObject({ settled: null })
    expect(read.row(given.id, at(parent))).toBeUndefined()
    expect(read.to(at(g)).filter((x) => x.message.sender === 'centralu')).toEqual([])
    expect((await h.mgr.assistantSlot.runCentraluTool(heir, 'mail', mailInput({ action: 'read', thread: given.id }))).text).toContain('G gives A work')
    expect((await h.mgr.assistantSlot.runCentraluTool(heir, 'mail', mailInput({ action: 'inbox' }))).text).toContain(answered.id)
  })

  it('case 4, mail sent to the original that it never got waits for the successor, and reaches it', { timeout: 10_000 * SLOW }, async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    const g = await session(h, project)
    await h.mgr.inputs.send(parent, 'work on it')
    await eventually(() => h.mgr.table.sessionInfo(parent)?.state === 'working')
    h.claude.turnsStopping = true
    const note = h.m.mailbox.send(at(g), { to: at(parent), text: 'one more thing', needsReply: false })
    expect(read.row(note.id, at(parent))).toMatchObject({ deliveredAt: null })

    const heir = await handOff(h, project, parent)
    expect(read.row(note.id, at(heir))).toMatchObject({ deliveredAt: null })
    expect(h.claude.handles.get(heir)!.sent).toEqual([OPENING])
    expect(pendingFor(heir, note.id)).toBe(true)
    h.claude.handles.get(heir)!.answer('read the note')
    await eventually(async () => {
      await h.m.delivery.process(at(heir))
      return h.claude.handles.get(heir)!.sent.some((s) => s.includes(note.id))
    }, 10_000)
  })
})

describe("a successor's opening (#3023)", () => {
  const heirOf = (h: Host, parent: string) => h.mgr.table.listSessions().find((s) => s.name !== 'Planner' && s.id !== parent && h.claude.handles.has(s.id))!.id
  const withMail = async (h: Host) => {
    const { project, parent } = await parentOf(h)
    const sender = await session(h, project)
    h.mgr.sessionSettings.rename(sender, 'Planner')
    await h.mgr.inputs.send(parent, 'work on it')
    h.claude.turnsStopping = true
    const notes = ['one', 'two', 'three'].map((text) => h.m.mailbox.send(at(sender), { to: at(parent), text, needsReply: true }).id)
    return { project, parent, notes }
  }

  it('comes alone and before all the mail it takes over at once', async () => {
    const h = host()
    const { project, parent, notes } = await withMail(h)
    const heir = await handOff(h, project, parent)
    const sent = h.claude.handles.get(heir)!.sent
    await eventually(() => sent.length > 0)
    expect(sent).toEqual([OPENING])
    h.claude.handles.get(heir)!.answer('read the note')
    await eventually(async () => {
      await h.m.delivery.process(at(heir))
      return notes.every((id) => sent.slice(1).join().includes(id))
    }, 10_000)
  })

  it('is given by the next host when the host dies before the mail of the original moved', async () => {
    const h = host()
    const { project, parent, notes } = await withMail(h)
    vi.spyOn(h.m.delivery, 'process').mockResolvedValue()
    vi.spyOn(h.mgr.handoffs.handoffChildren, 'moveChildren').mockImplementation(() => {
      throw new Error('killed here')
    })
    await expect(handOff(h, project, parent)).rejects.toThrow('killed here')
    const heir = heirOf(h, parent)
    h.m.delivery.stop()
    const next = host()
    await eventually(() => next.claude.handles.get(heir)?.sent.length === 1)
    expect(next.claude.handles.get(heir)!.sent).toEqual([OPENING])
    expect(notes.map((id) => read.row(id, at(parent)))).not.toContain(undefined)
  })
})

describe('the handoff mail move in the situations around it (#1574)', () => {
  it("survives a host restart between the handoff and the child's question: the next host delivers it to the successor", async () => {
    const f = memoryUpdateFolder()
    const h = host(f)
    const { project, parent } = await parentOf(h)
    const child = await startChild(h, parent, 'long work')
    await h.mgr.inputs.send(parent, 'work on it')
    await eventually(() => h.mgr.table.sessionInfo(parent)?.state === 'working')
    h.claude.turnsStopping = true
    const fromChild = ask(h, child, [parent], 'Which branch?')
    const heir = await handOff(h, project, parent, false)
    expect(pendingFor(heir, fromChild.id)).toBe(true)
    h.mgr.tenure.stopForUpdate()
    await h.mgr.tenure.disposeAll()

    const next = host(f)
    await eventually(() => !!next.claude.handles.get(child)?.sent.length)
    expect(read.row(fromChild.id, at(heir))).toMatchObject({ settled: null })
    expect(pendingFor(parent, fromChild.id)).toBe(false)
    await eventually(() => next.claude.handles.get(heir)?.sent.some((text) => text.includes(fromChild.id)))
    expect(await replies(next, child, 'finished under the next host')).toBe(at(heir))
  })

  it('follows two handoffs in a row, and an original removed last gives its mail to the newest heir alive', async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    const g = await session(h, project)
    const child = await startChild(h, parent, 'long work')
    const fromChild = ask(h, child, [parent], 'Which branch?')
    const given = give(h, g, parent, 'G gives A work')
    const first = await handOff(h, project, parent, false)
    expect(read.row(given.id, at(parent))).toMatchObject({ settled: null })
    expect(read.row(fromChild.id, at(first))).toBeDefined()
    const second = await handOff(h, project, first)
    expect(read.row(fromChild.id, at(second))).toBeDefined()
    expect(read.row(fromChild.id, at(first))).toBeUndefined()

    await h.mgr.archive.trash.trashSession(parent)
    expect(read.row(given.id, at(second))).toMatchObject({ settled: null })
    expect(read.row(given.id, at(parent))).toBeUndefined()
    expect(read.to(PERSON)).toEqual([])
    expect(events.some((e) => e.type === 'notice' && e.sessionId === second && e.text.includes('mail message "G gives A work" (unread, now waiting for you)'))).toBe(true)
  })

  it('moves the work the person gave the original', async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    const fromPerson = give(h, PERSON, parent, 'person gives A work')
    const heir = await handOff(h, project, parent)
    expect(read.message(fromPerson.id)?.sender).toBe(PERSON)
    expect(read.row(fromPerson.id, at(heir))).toMatchObject({ settled: null })
    expect(read.row(fromPerson.id, at(parent))).toBeUndefined()
  })

  it('moves nothing, the mail nor the children, when the mail step fails inside the move', async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    const child = await startChild(h, parent, 'long work')
    const fromChild = ask(h, child, [parent], 'Which branch?')
    vi.spyOn(h.m.mailbox.handoffs, 'handOver').mockImplementation(() => {
      throw new Error('crash in the mail step')
    })
    const heir = await handOff(h, project, parent, false)
    vi.restoreAllMocks()
    expect(read.row(fromChild.id, at(parent))).toMatchObject({ settled: null })
    expect(read.row(fromChild.id, at(heir))).toBeUndefined()
    expect(store.sessions.listSessions().find((s) => s.id === child)?.askedBy).toBe(parent)
    expect(taskTo(child, parent)).toHaveLength(1)
    expect(taskTo(child, heir)).toEqual([])
  })

  it('keeps the moved mail on the heir when the archive fails after the move, the original standing', async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    const g = await session(h, project)
    const given = give(h, g, parent, 'G gives A work')
    const heir = await handOff(h, project, parent, false)
    vi.spyOn(store.trash, 'moveToTrash').mockImplementation(() => {
      throw new Error('crash before the archive')
    })
    await expect(h.mgr.archive.trash.trashSession(parent)).rejects.toThrow('crash before the archive')
    vi.restoreAllMocks()
    expect(read.row(given.id, at(heir))).toMatchObject({ settled: null })
    expect(store.sessions.listSessions().some((s) => s.id === parent)).toBe(true)
  })

  it('says in the archive preview that the mail goes to the heir', async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    const g = await session(h, project)
    give(h, g, parent, 'G gives A work')
    const heir = await handOff(h, project, parent, false)
    h.mgr.sessionSettings.rename(heir, 'Successor')
    const asks = (await h.mgr.archive.trash.archiveIfAtRest(parent)) as { archived: false; asks: string[] }
    expect(asks.asks).toContain('It holds a message waiting for it ("G gives A work"); it goes to "Successor", which took over from it.')
  })
})

describe('mail the move cannot simply re-point (#1580 review)', () => {
  it('F2: does not give the heir a row for its own answer', async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    const heir = await handOff(h, project, parent, false)
    const asked = ask(h, parent, [heir], 'what?')
    const own = answer(h, heir, asked.id, 'this')
    await h.mgr.archive.trash.trashSession(parent)
    expect(read.row(own.id, at(heir))).toBeUndefined()
    expect(store.mailbox.delivery.pendingFor(at(heir), Number.MAX_SAFE_INTEGER).filter((p) => p.message.sender === at(heir))).toEqual([])
  })

  it("F4: the archive preview and the heir's notice say exactly what goes where", async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    const x = await session(h, project)
    const heir = await handOff(h, project, parent, false)
    h.mgr.sessionSettings.rename(heir, 'Successor')
    give(h, parent, heir, 'A gives B work')
    ask(h, x, [parent], 'X asks A')
    const asks = (await h.mgr.archive.trash.archiveIfAtRest(parent)) as { archived: false; asks: string[] }
    expect(asks.asks).toContain('It holds a message waiting for it ("X asks A"); it goes to "Successor", which took over from it.')
    expect(asks.asks.some((l) => l.includes('A gives B work'))).toBe(false)
    await h.mgr.archive.trash.trashSession(parent)
    const notice = events.find((e) => e.type === 'notice' && e.sessionId === heir && e.label === 'handoff')
    const text = notice && 'text' in notice ? notice.text : ''
    expect(text).toContain('mail message "X asks A" (waiting for an answer)')
    expect(text).not.toContain('A gives B work')
  })
})

describe('the re-check of the review fixes (#1580)', () => {
  it("leaves nothing waiting for an archived original of the heir's own question, which stays the heir's", async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    const heir = await handOff(h, project, parent, false)
    give(h, parent, heir, 'A gives B work')
    const question = ask(h, heir, [parent], 'which branch?')
    await eventually(() => expect(pendingFor(parent, question.id)).toBe(false))
    await h.mgr.archive.trash.trashSession(parent)
    expect(read.row(question.id, at(heir))).toBeUndefined()
    expect(pendingFor(parent, question.id)).toBe(false)
  })

  it('leaves mail on its way to a session at rest undelivered when it is archived, and tells the one who asked once (#3198)', async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    const x = await session(h, project)
    const question = ask(h, x, [parent], 'which branch?')
    await h.mgr.archive.trash.trashSession(parent)
    await eventually(() => expect(read.row(question.id, at(parent))?.lastError).toContain('Session not found'))
    expect(read.row(question.id, at(parent))).toMatchObject({ deliveredAt: null, settled: 'done' })
    expect(read.to(at(x)).map((m) => m.message.body)).toEqual([expect.stringMatching(/stopped \(it was archived\) without answering/)])
  })

  it("previews only the mail that goes to the heir, not the heir's own answer, and with the right article", async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    const x = await session(h, project)
    const heir = await handOff(h, project, parent, false)
    h.mgr.sessionSettings.rename(heir, 'Successor')
    const own = ask(h, parent, [heir], 'A asks B')
    answer(h, heir, own.id, 'B answers: this')
    const fromX = ask(h, parent, [x], 'A asks X')
    answer(h, x, fromX.id, 'X answers: that')
    const one = (await h.mgr.archive.trash.archiveIfAtRest(parent)) as { archived: false; asks: string[] }
    expect(one.asks).toContain('It holds a message waiting for it ("X answers: that"); it goes to "Successor", which took over from it.')
    expect(one.asks.some((l) => l.includes('B answers'))).toBe(false)
    const g = await session(h, project)
    give(h, g, parent, 'G gives A work')
    ask(h, g, [parent], 'G asks A')
    const more = (await h.mgr.archive.trash.archiveIfAtRest(parent)) as { archived: false; asks: string[] }
    expect(more.asks).toContain(
      'It holds 3 messages waiting for it ("X answers: that", "G gives A work", "G asks A"); they go to "Successor", which took over from it.',
    )
  })
})
