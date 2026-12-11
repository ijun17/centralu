import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NormalizedEvent, ToolName } from '@cc/protocol'
import type { AgentAdapter } from '../../adapters/contract.js'
import { handoffNotePath, writeHandoffNote } from './handoff-note-files.js'
import { Store } from '../../dev-services/store.js'
import { testHost, type TestHost } from '../../test-host.js'
import { Adapter } from '../fake-claude.test-helpers.js'
import { addressOf, wireHostMail } from '../host-mail.test-helpers.js'
import type { UpdateResumeFolder } from '../../updates/updates.test-helpers.js'
import { eventually } from '../../../../../tooling/test-timing.js'
import { shortId } from '../../kernel/session-ref.js'
import { memoryUpdateFolder } from '../../updates/updates.test-helpers.js'

/**
 * A handoff moves the original session's children to the session that took over (#693): the answers of the tasks the
 * original gave them (its open tasks become the successor's, docs/plans/mailbox.md §10.6.3), the agent_session handle,
 * their delegated turns and its start_agent cards still standing. A settled child moves too, whether the original stays or goes (#1475, #738). The move is one store transaction, so a crash leaves
 * every link with one owner, and the host that starts next reads that owner.
 */

let store: Store
let root: string
let events: NormalizedEvent[]
const hosts: TestHost[] = []

beforeEach(() => {
  store = new Store()
  root = realpathSync(mkdtempSync(join(tmpdir(), 'cc-handoff-children-')))
  events = []
})
afterEach(async () => {
  vi.restoreAllMocks()
  for (const mgr of hosts.splice(0)) await mgr.tenure.disposeAll()
  store.close()
  rmSync(root, { recursive: true, force: true })
})

/** `updateResume`: the data folder's lists of the turns an update cut (#1618), for a turn that goes on across a restart */
function host(updateResume?: UpdateResumeFolder) {
  const claude = new Adapter()
  const adapters = new Map<ToolName, AgentAdapter>([['claude', claude]])
  const mgr = testHost(store, adapters, (e) => events.push(e), undefined, { worktreeRoot: join(root, 'worktrees'), ...(updateResume ? { updateResume } : {}) })
  mgr.merges.prLookup = async () => null
  hosts.push(mgr)
  // The host's mail, as main.ts wires it: a child's task is mail
  wireHostMail(mgr, store)
  return { mgr, claude }
}

/** A parent in a trusted project that may start agents without a card */
async function parentOf(h: ReturnType<typeof host>, preset: 'ask' | 'auto' = 'ask') {
  const project = await h.mgr.projects.creation.addProject(root)
  h.mgr.projects.registry.setProjectTrusted(project.id, true)
  const parent = (await h.mgr.starts.createSession({ projectId: project.id, cwd: root, tool: 'claude', permissionPreset: preset })).id
  h.mgr.sessionSettings.rename(parent, 'Planner')
  return { project: project.id, parent }
}

/** A child started without waiting: working, and the parent is told when it ends */
async function startChild(h: ReturnType<typeof host>, parent: string, task: string) {
  const started = await h.mgr.children.start(parent, { task })
  if (!started.ok) throw new Error(started.error)
  expect(started).toMatchObject({ state: 'working' })
  await taken(h, started.sessionId)
  return started.sessionId
}

/** The child took its task, which the delivery gives it as mail */
async function taken(h: ReturnType<typeof host>, child: string) {
  await eventually(() => (h.claude.handles.get(child)?.sent.length ?? 0) > 0)
}

/**
 * The handoff as the window does it (`store.handoff`): the original's note is on disk, the new session is created with
 * the note and the original's id, saying whether the original goes next (#738), and then the original is deleted (the
 * default). `says`: false is a frame that does not say so (an older window).
 */
async function handOff(h: ReturnType<typeof host>, project: string, parent: string, deleteOld = true, says = deleteOld) {
  await writeHandoffNote(project, parent, 'NOTE BODY: where things stand')
  // The new session inherits the original's settings, its permission preset among them
  const preset = h.mgr.table.listSessions().find((s) => s.id === parent)!.permissionPreset
  const heir = (await h.mgr.starts.createSession({
    projectId: project, cwd: root, tool: 'claude', permissionPreset: preset,
    initialPrompt: 'You are taking over. Read the note.',
    handoff: { from: 'Planner', note: 'NOTE BODY: where things stand', fromSessionId: parent, ...(says ? { removesOriginal: true } : {}) },
  })).id
  if (deleteOld) await h.mgr.archive.trash.trashSession(parent)
  return heir
}

/** The child's turn ended and it is at rest */
const atRest = (child: string) => ['idle', 'waiting_input'].includes(hosts.at(-1)?.table.sessionInfo(child)?.state ?? '')
/** Who `child` still owes a reply: the senders of the open mail to it that needs one. Its reply to that mail, its result, goes to them */
const owedTo = (child: string) =>
  store.mailbox
    .messages.feedOf(addressOf(child), { limit: 500 })
    .filter((m) => m.needsReply && store.mailbox.messages.recipient(m.id, addressOf(child))?.settled === null)
    .map((m) => m.sender)
const marker = (sessionId: string) => store.messages.loadMessages(sessionId, 20).map((m) => m.payload as { type?: string; note?: string }).find((p) => p.type === 'handoff')
const owner = (id: string) => store.sessions.listSessions().find((s) => s.id === id)?.askedBy

describe('a handoff moves the live children to the new session (#693)', () => {
  it('stands the heir where its original stood: under its parent, at its level (#2633)', async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    const child = await startChild(h, parent, 'long work')
    const row = (id: string) => store.sessions.listSessions().find((s) => s.id === id)
    const heir = await handOff(h, project, child, false)
    expect(row(child)).toMatchObject({ askedBy: parent, level: 2 })
    expect(row(heir)).toMatchObject({ askedBy: parent, level: 2 })
    // A session at the top of its project hands off to one at the top
    const top = await handOff(h, project, parent, false)
    expect(row(top)).toMatchObject({ level: 1 })
    expect(row(top)?.askedBy ?? null).toBeNull()
  })

  it("gives the heir its original's star, and an unstarred original's heir none (owner 12-05 Q3)", async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    const starred = (id: string) => store.sessions.listSessions().find((s) => s.id === id)?.starred === true
    expect(starred(await handOff(h, project, parent, false))).toBe(false)
    h.mgr.archive.star(parent, true)
    expect(starred(await handOff(h, project, parent, false))).toBe(true)
  })

  it("keeps the record's table of parts pointing at the right lines once the moved-children block is above it (#1481)", async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    await startChild(h, parent, 'long work')
    const record = await h.mgr.handoffs.handoffNotes.exportHandoffRecord(parent, 'claude')
    await h.mgr.starts.createSession({
      projectId: project, cwd: root, tool: 'claude', permissionPreset: 'ask', initialPrompt: 'You are taking over. Read the note.',
      handoff: { from: 'Planner', note: record.text, fromSessionId: parent },
    })

    const lines = readFileSync(record.path, 'utf8').split('\n')
    expect(lines[0]).toBe('## Work handed over with this note (added by Centralu)')
    const row = (label: string) => {
      const m = /\| (\d+)–(\d+) \|$/.exec(lines.find((l) => l.startsWith(`| ${label}`)) ?? '')
      return { from: Number(m?.[1]), to: Number(m?.[2]) }
    }
    expect(lines[row('Contents').from - 1]).toMatch(/^## Contents /)
    expect(lines[row('Instructions to you').from - 1]).toMatch(/^Your predecessor session /)
    expect(row('Contents').to).toBe(row('Instructions to you').from - 1)
  })

  it('lets the new session archive the finished children of an original that stays, and still refuses a session the original did not start (#1475)', async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    const finished: string[] = []
    for (const name of ['First job', 'Second job']) {
      const child = await startChild(h, parent, name)
      h.claude.handles.get(child)!.answer('done')
      await eventually(() => atRest(child))
      finished.push(child)
    }
    const working = await startChild(h, parent, 'long work')
    const stranger = (await h.mgr.starts.createSession({ projectId: project, cwd: root, tool: 'claude', permissionPreset: 'ask' })).id
    const heir = await handOff(h, project, parent, false)

    const archive = (id: string) => h.mgr.assistantSlot.runCentraluTool(heir, 'sessions', { action: 'archive', args: { sessionId: shortId(id) } })
    for (const id of finished) expect(await archive(id)).toMatchObject({ text: expect.stringContaining(`Archived "`) })
    expect(h.mgr.table.listSessions().some((s) => finished.includes(s.id))).toBe(false)
    expect(h.mgr.table.listSessions().some((s) => s.id === working)).toBe(true)
    expect(await archive(stranger)).toMatchObject({ isError: true, text: expect.stringContaining('You can archive only sessions you started.') })
    expect(h.mgr.table.listSessions().some((s) => s.id === stranger)).toBe(true)
  })

  it('names a child blocked on a question as waiting on one in the note (#428)', async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    const child = await startChild(h, parent, 'pick a name')
    h.mgr.sessionSettings.rename(child, 'Name the thing')
    h.claude.handles.get(child)!.emitEvent({ type: 'question_request', sessionId: child, requestId: 'q1', questions: [{ question: 'Which?', header: 'Pick', multiSelect: false, options: [{ label: 'A', description: '' }] }] })
    await handOff(h, project, parent, false)
    expect(readFileSync(handoffNotePath(project, parent), 'utf8')).toContain(`"Name the thing" — waiting on a question — handle: ${child}`)
  })

  it('moves a settled child even when nothing else is going (#1475), and says so in the note', async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    const settled = await startChild(h, parent, 'quick check')
    h.claude.handles.get(settled)!.answer('checked')
    await eventually(() => atRest(settled))
    const heir = await handOff(h, project, parent, false)
    expect(owner(settled)).toBe(heir)
    expect(readFileSync(handoffNotePath(project, parent), 'utf8')).toContain('- 1 finished session — finished.')
    expect(events.filter((e) => e.type === 'notice' && e.sessionId === parent)).toEqual([expect.objectContaining({ text: expect.stringMatching(/^1 finished session moved to /) })])
    expect(marker(heir)?.note).toContain('- 1 finished session')
    expect(events.filter((e) => e.type === 'session_owner')).toEqual([expect.objectContaining({ sessionId: settled, askedBy: heir })])
  })

  it.each([
    ['with a working child', true, 'It follows these from now on: "Port the parser" (working); 1 finished session.'],
    ['with only a finished one', false, 'It follows 1 finished session from now on.'],
  ])("tells the original of an Assistant's handoff in one line %s, after the Assistant's words (#2360)", async (_what, withWorking, follows) => {
    const h = host()
    const { project, parent } = await parentOf(h)
    const settled = await startChild(h, parent, 'quick check')
    h.claude.handles.get(settled)!.answer('checked')
    await eventually(() => atRest(settled))
    if (withWorking) h.mgr.sessionSettings.rename(await startChild(h, parent, 'long work'), 'Port the parser')
    await writeHandoffNote(project, parent, 'NOTE BODY: where things stand')
    const heir = (await h.mgr.starts.createSession({
      projectId: project, cwd: root, tool: 'claude', permissionPreset: 'ask', initialPrompt: 'You are taking over. Read the note.',
      handoff: { from: 'Planner', note: 'NOTE BODY: where things stand', fromSessionId: parent },
      handedOffBy: (successorId) => ({ by: 'Orc', tool: 'claude', successorId, mode: 'record' }),
    })).id
    const lines = events.flatMap((e) => (e.type === 'notice' && e.sessionId === parent && e.label === 'handoff' ? [e.text] : []))
    expect(lines).toEqual([`The Assistant “Orc” handed this session off to a fresh claude session [${heir}], which starts from a note built from the record. ${follows} This session no longer does. This session stays; remove it when you no longer need it.`])
  })

  it('tells an original that stays what went where, in its conversation', async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    const child = await startChild(h, parent, 'long work')
    h.mgr.sessionSettings.rename(child, 'Port the parser')
    const heir = await handOff(h, project, parent, false)
    const notice = store.messages.loadMessages(parent, 20).map((m) => m.payload as { type?: string; text?: string }).find((p) => p.type === 'notice' && p.text?.includes('Handed over'))
    expect(notice?.text).toContain(`[${heir}]`)
    expect(notice?.text).toContain('"Port the parser" (working)')
  })

  it('says in the note what the new session can do with a session it did not start', async () => {
    const h = host()
    const project = await h.mgr.projects.creation.addProject(root)
    h.mgr.projects.registry.setProjectTrusted(project.id, true)
    /*
     * A session under it that it did not start: a row an older build's worktree manager left (#561 part 3). Before #1948 an auto session also
     * reached one by agent_session send; mail to a session it did not start is mail now (docs/plans/mailbox.md §10.6.6)
     */
    const parent = (await h.mgr.starts.createSession({ projectId: project.id, cwd: root, tool: 'claude', permissionPreset: 'auto' })).id
    const other = (await h.mgr.starts.createSession({ projectId: project.id, cwd: root, tool: 'claude', permissionPreset: 'ask' })).id
    h.mgr.table.writeSession(h.mgr.table.sessionInfo(other)!, { parentSessionId: parent })
    h.mgr.sessionSettings.rename(other, 'Docs')
    await h.mgr.inputs.send(other, 'tidy the docs')
    await eventually(() => h.mgr.table.listSessions().find((s) => s.id === other)?.state === 'working')
    const heir = await handOff(h, project.id, parent, false)
    const note = readFileSync(handoffNotePath(project.id, parent), 'utf8')
    expect(note).toContain(`"Docs" — working — handle: ${other}. You did not start it, so you cannot stop or archive it.`)
    expect(store.sessions.listSessions().find((s) => s.id === other)).toMatchObject({ askedBy: null, parentSessionId: heir })
  })

  it('lets the new session archive the child, and the original not', async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    const child = await startChild(h, parent, 'long work')
    const heir = await handOff(h, project, parent, false)

    expect(await h.mgr.assistantSlot.runCentraluTool(parent, 'sessions', { action: 'archive', args: { sessionId: child } })).toMatchObject({ isError: true })
    expect(h.mgr.table.listSessions().some((s) => s.id === child)).toBe(true)
    // The delegation moved with it: the new session may delete the child it now owns while it works
    expect(await h.mgr.assistantSlot.runCentraluTool(heir, 'sessions', { action: 'archive', args: { sessionId: child } })).not.toHaveProperty('isError')
    expect(h.mgr.table.listSessions().some((s) => s.id === child)).toBe(false)
  })

  it('moves a settled child with the working ones when the original stays, and lists both in the note (#1475)', async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    const settled = await startChild(h, parent, 'quick check')
    h.mgr.sessionSettings.rename(settled, 'Quick check')
    h.claude.handles.get(settled)!.answer('checked')
    await eventually(() => atRest(settled))
    const live = await startChild(h, parent, 'long work')
    h.mgr.sessionSettings.rename(live, 'Port the parser')
    const heir = await handOff(h, project, parent, false)

    expect(owner(settled)).toBe(heir)
    expect(owner(live)).toBe(heir)
    const note = readFileSync(handoffNotePath(project, parent), 'utf8')
    expect(note).toContain('Work handed over with this note')
    expect(note).toContain(`"Port the parser" — working — handle: ${live}. You can stop or archive it, as a session you started: sessions(action="stop", args={sessionId: "${shortId(live)}"}).`)
    // A finished child has no line of its own: the count, and sessions find lists it with its id
    expect(note).not.toContain(settled)
    expect(note).toContain('- 1 finished session — finished. sessions(action="find") lists it with its names, ids and states. It answers to you as a session you started')
    // The note the person wrote follows, whole; the marker keeps the same text
    expect(note.endsWith('NOTE BODY: where things stand')).toBe(true)
    expect(marker(heir)?.note).toBe(note)
    expect(owedTo(live)).toEqual([addressOf(heir)])
    // The original is told, and asking about the child says where it went
    expect(events).toContainEqual(expect.objectContaining({ type: 'notice', sessionId: parent, text: expect.stringContaining('1 finished session also moved to') }))
    expect(events.find((e) => e.type === 'notice' && e.sessionId === parent)).toMatchObject({ text: expect.not.stringContaining('Quick check') })
  })

  it('survives a host restart: the next host reports the working child to the new session', async () => {
    const f = memoryUpdateFolder()
    const h = host(f)
    const { project, parent } = await parentOf(h)
    const child = await startChild(h, parent, 'long work')
    const heir = await handOff(h, project, parent)
    // An update stops the host while the child works: the next host continues its turn
    h.mgr.tenure.stopForUpdate()
    await h.mgr.tenure.disposeAll()

    const next = host(f)
    await eventually(() => !!next.claude.handles.get(child)?.sent.length)
    expect(next.mgr.table.listSessions().find((s) => s.id === child)!.askedBy).toBe(heir)
    next.claude.handles.get(child)!.answer('finished under the next host')
    await eventually(() => atRest(child))
  })
})

/**
 * A settled child is often still in use: finished, reported, and waiting for its Assistant's next instruction. Left
 * with an original that goes, it belonged to nobody (#738), so when the original goes every child moves.
 */
describe('a handoff whose original goes takes the settled children too (#738)', () => {
  /** A child that finished its work and reported it: nothing is owed */
  async function settledChild(h: ReturnType<typeof host>, parent: string, name = 'Release notes') {
    const child = await startChild(h, parent, 'write the notes')
    h.mgr.sessionSettings.rename(child, name)
    h.claude.handles.get(child)!.answer('notes written, PR opened')
    await eventually(() => atRest(child))
    return child
  }

  it('names a moved child in the note as sessions find lists it', async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    const live = await startChild(h, parent, 'long work')
    // Its task came as mail, which leaves no user row: the person's words to it are what a list names it by
    store.messages.appendMessages([{ sessionId: live, seq: store.messages.nextSeq(live), role: 'user', kind: 'text', payload: { text: 'long work' }, ts: Date.now() }])
    // A resumed conversation's own name is its compaction summary's first line, which no list shows
    h.mgr.sessionSettings.rename(live, 'This session is being continued from a previous conversation that ran out of context.')
    await handOff(h, project, parent)
    const note = readFileSync(handoffNotePath(project, parent), 'utf8')
    expect(note).not.toContain('This session is being continued')
    expect(note).toContain(`(resumed session)" — working — handle: ${live}.`)
  })

  it('lists each child with something going in the note and counts the finished ones, which sessions find lists', async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    const settled = await settledChild(h, parent)
    const live = await startChild(h, parent, 'long work')
    h.mgr.sessionSettings.rename(live, 'Port the parser')
    const heir = await handOff(h, project, parent)

    const note = readFileSync(handoffNotePath(project, parent), 'utf8')
    expect(note).not.toContain('"Release notes"')
    expect(note).toContain('- 1 finished session — finished. sessions(action="find") lists it')
    expect(note).toContain(`"Port the parser" — working — handle: ${live}. You can stop or archive it`)
    // The list gives what the folded line does not: its name, its id and its state
    expect((await h.mgr.assistantSlot.runCentraluTool(heir, 'sessions', { action: 'find' })).text).toContain(`"Release notes" (${shortId(settled)}) · `)
    expect(note.endsWith('NOTE BODY: where things stand')).toBe(true)
    expect(marker(heir)?.note).toBe(note)
    expect(owner(live)).toBe(heir)
  })

  it('moves the parent link of a worktree child too', async () => {
    const h = host()
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'ignore' })
    git('init', '-q', '-b', 'main')
    git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init')
    const { project, parent } = await parentOf(h)
    const started = await h.mgr.children.start(parent, { task: 'write the notes', worktree: true })
    if (!started.ok) throw new Error(started.error)
    const child = started.sessionId
    await taken(h, child)
    expect(store.sessions.listSessions().find((s) => s.id === child)!.parentSessionId).toBe(parent)
    h.claude.handles.get(child)!.answer('done')
    await eventually(() => atRest(child))
    const heir = await handOff(h, project, parent)

    expect(store.sessions.listSessions().find((s) => s.id === child)).toMatchObject({ askedBy: heir, parentSessionId: heir })
    expect(events).toContainEqual({ type: 'session_owner', sessionId: child, askedBy: heir, parentSessionId: heir })
  })

  it('leaves a settled child with the original when the store fails mid-move', async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    const child = await settledChild(h, parent)
    const db = (store as unknown as { db: { prepare(sql: string): unknown } }).db
    const prepare = db.prepare.bind(db)
    // The owner row is written, then the move crashes before its transaction commits
    vi.spyOn(db, 'prepare').mockImplementation((sql: string) => {
      const stmt = prepare(sql) as { run(...a: unknown[]): unknown }
      if (!sql.includes('asked_by_session_id = CASE WHEN')) return stmt
      return { run: (...a: unknown[]) => { stmt.run(...a); throw new Error('crash between steps') } }
    })
    await handOff(h, project, parent, false, true)
    vi.restoreAllMocks()
    expect(owner(child)).toBe(parent)
    expect(readFileSync(handoffNotePath(project, parent), 'utf8')).toBe('NOTE BODY: where things stand')
  })

  it('gives the settled children to the new session when a window that does not say so deletes the original', async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    const child = await settledChild(h, parent)
    const heir = await handOff(h, project, parent, true, false)
    expect(owner(child)).toBe(heir)
  })

  it("passes a removed original's children on past a successor that is gone too", async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    const first = await handOff(h, project, parent, false)
    const child = await settledChild(h, parent)
    // The first successor hands over in turn and goes; the original stayed all along
    await writeHandoffNote(project, first, 'SECOND NOTE')
    const second = (await h.mgr.starts.createSession({
      projectId: project, cwd: root, tool: 'claude', permissionPreset: 'ask', initialPrompt: 'Take over.',
      handoff: { from: 'Planner', note: 'SECOND NOTE', fromSessionId: first, removesOriginal: true },
    })).id
    await h.mgr.archive.trash.trashSession(first)
    expect(owner(child)).toBe(parent)

    await h.mgr.archive.trash.trashSession(parent)
    expect(owner(child)).toBe(second)
  })

  it("gives a removed original's working child to the new session, which its reply reaches", async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    const heir = await handOff(h, project, parent, false)
    // Started after a handoff that kept the original
    const child = await startChild(h, parent, 'long work')
    await h.mgr.archive.trash.trashSession(parent)

    expect(owner(child)).toBe(heir)
    expect(owedTo(child)).toEqual([addressOf(heir)])
    const [task] = store.mailbox.messages.feedOf(addressOf(child), { limit: 10 }).filter((m) => m.needsReply)
    await h.mgr.assistantSlot.runCentraluTool(child, 'mail', { action: 'reply', args: { mailId: task!.id, kind: 'answer', text: 'done here' } })
    expect(store.mailbox.messages.feedOf(addressOf(heir), { limit: 10 }).filter((m) => m.replyTo === task!.id).map((m) => m.body)).toEqual(['done here'])
  })

  it('does not choose a successor that is being deleted at the same time', async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    const heir = await handOff(h, project, parent, false)
    const child = await settledChild(h, parent)
    const both = Promise.all([h.mgr.archive.trash.trashSession(heir), h.mgr.archive.trash.trashSession(parent)])
    await both
    expect(owner(child)).toBe(parent)
  })

  it('tries an older successor when the newest is gone with no successor of its own', async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    // Older: handed over in turn, then deleted; its successor is still here
    const older = await handOff(h, project, parent, false)
    await writeHandoffNote(project, older, 'SECOND NOTE')
    const olderHeir = (await h.mgr.starts.createSession({
      projectId: project, cwd: root, tool: 'claude', permissionPreset: 'ask', initialPrompt: 'Take over.',
      handoff: { from: 'Planner', note: 'SECOND NOTE', fromSessionId: older },
    })).id
    await h.mgr.archive.trash.trashSession(older)
    // Newer: deleted with no successor of its own
    await new Promise((r) => setTimeout(r, 5))
    const newer = await handOff(h, project, parent, false)
    await h.mgr.archive.trash.trashSession(newer)

    const child = await settledChild(h, parent)
    await h.mgr.archive.trash.trashSession(parent)
    expect(owner(child)).toBe(olderHeir)
  })

  // #2778: the starter chain reads archived rows, so one left naming the original cut the heir off from what it started
  it("gives the heir the original's archived children too, and leaves another session's archived child", async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    const child = await settledChild(h, parent)
    const other = (await h.mgr.starts.createSession({ projectId: project, cwd: root, tool: 'claude', permissionPreset: 'ask' })).id
    const theirs = await settledChild(h, other, 'Their notes')
    await h.mgr.archive.trash.trashSession(child)
    await h.mgr.archive.trash.trashSession(theirs)
    const heir = await handOff(h, project, parent)
    expect(store.trash.trashedSession(child)?.session.askedBy).toBe(heir)
    expect(store.trash.trashedSession(theirs)?.session.askedBy).toBe(other)
  })

  it('leaves the children of a removed session that never handed over where they are', async () => {
    const h = host()
    const { parent } = await parentOf(h)
    const child = await settledChild(h, parent)
    await h.mgr.archive.trash.trashSession(parent)
    expect(owner(child)).toBe(parent)
    expect(events.filter((e) => e.type === 'session_owner')).toEqual([])
  })

  it('survives a host restart: the next host reads the new session as the settled child\'s owner', async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    const child = await settledChild(h, parent)
    const heir = await handOff(h, project, parent)
    await h.mgr.tenure.disposeAll()

    const next = host()
    expect(next.mgr.table.listSessions().find((s) => s.id === child)!.askedBy).toBe(heir)
  })
})

// #2786: dropping a long session's search index takes seconds, and the window's row waited for it
describe("a handoff's original leaves the windows before its index goes", () => {
  it('says the session is gone, then drops its index', async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    const drop = store.trash.dropTrashedIndex.bind(store.trash)
    const said: boolean[] = []
    vi.spyOn(store.trash, 'dropTrashedIndex').mockImplementation(async (id, chunk) => {
      said.push(events.some((e) => e.type === 'session_deleted' && e.sessionId === id))
      await drop(id, chunk)
    })
    await handOff(h, project, parent)
    expect(said).toEqual([true])
    expect(store.trash.isTrashed(parent)).toBe(true)
  })
})
