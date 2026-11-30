import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NormalizedEvent, ToolName } from '@cc/protocol'
import type { AgentAdapter } from '../adapters/contract.js'
import { handoffNotePath, writeHandoffNote } from '../dev-services/handoff-notes.js'
import { ASK_WAIT_MS } from './ask-project.js'
import { Store } from '../dev-services/store.js'
import { crossWorld, sendWork } from './cross-project.test-helpers.js'
import { MemoryGate } from './memory-gate.js'
import { SessionManager } from './manager.js'
import { Adapter } from './fake-claude.test-helpers.js'
import { addressOf, mailReader, wireHostMail } from './host-mail.test-helpers.js'
import { memoryUpdateFolder } from '../lifecycle/update-resume.test-helpers.js'
import type { UpdateResumeFolder } from '../lifecycle/update-resume.js'
import { eventually } from '../../../../tooling/test-timing.js'
import { shortId } from '../tools/session-ref.js'

/**
 * A handoff moves the original session's children to the session that took over (#693): the answers of the tasks the
 * original gave them (its open tasks become the successor's, docs/plans/mailbox.md §10.6.3), the agent_session handle,
 * their delegated turns and its start_agent cards still standing. A settled child moves too, whether the original stays or goes (#1475, #738). The move is one store transaction, so a crash leaves
 * every link with one owner, and the host that starts next reads that owner.
 */

let store: Store
let root: string
let events: NormalizedEvent[]
const hosts: SessionManager[] = []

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
  const mgr = new SessionManager(store, adapters, (e) => events.push(e), undefined, { worktreeRoot: join(root, 'worktrees'), ...(updateResume ? { updateResume } : {}) })
  mgr.prLookup = async () => null
  hosts.push(mgr)
  // The host's mail, as main.ts wires it: the answers of the children's tasks are its reports
  wireHostMail(mgr, store)
  return { mgr, claude }
}

/** A parent in a trusted project that may start agents without a card */
async function parentOf(h: ReturnType<typeof host>, preset: 'normal' | 'safe' = 'normal') {
  const project = await h.mgr.projectCreation.addProject(root)
  h.mgr.setProjectTrusted(project.id, true)
  if (preset === 'normal') store.permissions.setProjectConsent(project.id, project.id, 'agents')
  const parent = (await h.mgr.createSession({ projectId: project.id, cwd: root, tool: 'claude', permissionPreset: preset })).id
  h.mgr.rename(parent, 'Planner')
  return { project: project.id, parent }
}

/** A child started without waiting: working, and the parent is told when it ends */
async function startChild(h: ReturnType<typeof host>, parent: string, task: string) {
  const started = await h.mgr.startAgent(parent, { task, wait: false })
  if (!started.ok) throw new Error(started.error)
  expect(started).toMatchObject({ state: 'working', reported: true })
  return started.sessionId
}

/**
 * The handoff as the window does it (`store.handoff`): the original's note is on disk, the new session is created with
 * the note and the original's id, saying whether the original goes next (#738), and then the original is deleted (the
 * default). `says`: false is a frame that does not say so (an older window).
 */
async function handOff(h: ReturnType<typeof host>, project: string, parent: string, deleteOld = true, says = deleteOld) {
  await writeHandoffNote(project, parent, 'NOTE BODY: where things stand')
  // The new session inherits the original's settings, its permission preset among them
  const preset = h.mgr.listSessions().find((s) => s.id === parent)!.permissionPreset
  const heir = (await h.mgr.createSession({
    projectId: project, cwd: root, tool: 'claude', permissionPreset: preset,
    initialPrompt: 'You are taking over. Read the note.',
    handoff: { from: 'Planner', note: 'NOTE BODY: where things stand', fromSessionId: parent, ...(says ? { removesOriginal: true } : {}) },
  })).id
  if (deleteOld) await h.mgr.trash.trashSession(parent)
  return heir
}

/** Centralu's reports to a session on the tasks it gave `child` */
const reports = (sessionId: string, child: string) => {
  const read = mailReader(store)
  return read.between('centralu', addressOf(sessionId), 'report').filter((r) => r.replyTo !== null && read.row(r.replyTo, addressOf(child)) !== undefined)
}
/** Whether a call waits on `child`'s delegation now */
const waitedOn = (h: ReturnType<typeof host>, child: string) =>
  [...(h.mgr as unknown as { children: { delegations: ReadonlyMap<string, { sessionId: string; waiters?: number }> } }).children.delegations.values()].some(
    (d) => d.sessionId === child && (d.waiters ?? 0) > 0,
  )
/** The sessions with a task to `child` still open (delivered, not settled, not released): whose answer its last response is */
const owedTo = (child: string) =>
  mailReader(store)
    .to(addressOf(child))
    .filter((x) => x.message.kind === 'task' && x.row.settled === null && x.row.releasedAt === null)
    .map((x) => x.message.sender)
const marker = (sessionId: string) => store.messages.loadMessages(sessionId, 20).map((m) => m.payload as { type?: string; note?: string }).find((p) => p.type === 'handoff')
const owner = (id: string) => store.sessions.listSessions().find((s) => s.id === id)?.askedBy

describe('a handoff moves the live children to the new session (#693)', () => {
  it("delivers a working child's report to the new session, not the original", async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    const child = await startChild(h, parent, 'long work')
    const heir = await handOff(h, project, parent, false)

    expect(owner(child)).toBe(heir)
    expect(owedTo(child)).toEqual([addressOf(heir)])
    expect(events).toContainEqual(expect.objectContaining({ type: 'session_owner', sessionId: child, askedBy: heir }))
    // The child is told by Centralu who its parent is now, quietly, so it takes the heir's work as its parent's (#2474)
    const told = mailReader(store).to(addressOf(child)).filter((x) => x.message.kind === 'notice' && x.message.body.includes('your parent now'))
    expect(told).toHaveLength(1)
    expect(told[0]!.message).toMatchObject({ sender: 'centralu', facts: { quiet: true } })
    expect(told[0]!.message.body).toContain(`handed over to `)
    expect(told[0]!.message.body).toContain(heir)
    expect(told[0]!.message.body).toContain(parent)

    h.claude.handles.get(child)!.answer('done here')
    await eventually(() => reports(heir, child).length === 1)
    expect(reports(parent, child)).toEqual([])
    expect(owedTo(child)).toEqual([])
  })

  it("keeps the record's table of parts pointing at the right lines once the moved-children block is above it (#1481)", async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    await startChild(h, parent, 'long work')
    const record = await h.mgr.handoffNotes.exportHandoffRecord(parent, 'claude')
    await h.mgr.createSession({
      projectId: project, cwd: root, tool: 'claude', permissionPreset: 'normal', initialPrompt: 'You are taking over. Read the note.',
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

  it('lets the new session status and delete the child, and the original neither', async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    const child = await startChild(h, parent, 'long work')
    const heir = await handOff(h, project, parent, false)

    expect(await h.mgr.agentSession(heir, { sessionId: child, action: 'status' })).toMatchObject({ ok: true, state: 'working', sessionId: child })
    expect(await h.mgr.agentSession(parent, { sessionId: child, action: 'status' })).toMatchObject({ ok: false, error: expect.stringContaining(`took over from this one, "You are taking over. Read the note." [${heir}]`) })
    expect(await h.mgr.agentSession(parent, { sessionId: child, action: 'delete' })).toMatchObject({ ok: false })
    expect(h.mgr.listSessions().some((s) => s.id === child)).toBe(true)
    // The delegation moved with it: the new session may delete the child it now owns while it works
    expect(await h.mgr.agentSession(heir, { sessionId: child, action: 'delete' })).toMatchObject({ ok: true, state: 'deleted' })
    expect(h.mgr.listSessions().some((s) => s.id === child)).toBe(false)
  })

  it('moves a settled child with the working ones when the original stays, and lists both in the note (#1475)', async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    const settled = await startChild(h, parent, 'quick check')
    h.mgr.rename(settled, 'Quick check')
    h.claude.handles.get(settled)!.answer('checked')
    await eventually(() => reports(parent, settled).length === 1)
    const live = await startChild(h, parent, 'long work')
    h.mgr.rename(live, 'Port the parser')
    const heir = await handOff(h, project, parent, false)

    expect(owner(settled)).toBe(heir)
    expect(owner(live)).toBe(heir)
    const note = readFileSync(handoffNotePath(project, parent), 'utf8')
    expect(note).toContain('Work handed over with this note')
    expect(note).toContain(`"Port the parser" — working — handle: ${live}. Its report comes to you. You can stop or archive it, as a session you started: sessions(action="stop", args={id: "${shortId(live)}"}).`)
    // A finished child has no line of its own: the count, and sessions find lists it with its id
    expect(note).not.toContain(settled)
    expect(note).toContain('- 1 finished session — finished; waiting for more work. sessions(action="find") lists it with its names, ids and states. It answers to you as a session you started')
    // The note the person wrote follows, whole; the marker keeps the same text
    expect(note.endsWith('NOTE BODY: where things stand')).toBe(true)
    expect(marker(heir)?.note).toBe(note)
    expect(owedTo(live)).toEqual([addressOf(heir)])
    // The original is told, and asking about the child says where it went
    expect(events).toContainEqual(expect.objectContaining({ type: 'notice', sessionId: parent, text: expect.stringContaining('1 finished session also moved to') }))
    expect(events.find((e) => e.type === 'notice' && e.sessionId === parent)).toMatchObject({ text: expect.not.stringContaining('Quick check') })
    expect(await h.mgr.agentSession(parent, { sessionId: settled, action: 'status' })).toMatchObject({ ok: false, error: expect.stringContaining('took over from this one') })
  })

  it('lets the new session archive the finished children of an original that stays, and still refuses a session the original did not start (#1475)', async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    const finished: string[] = []
    for (const name of ['First job', 'Second job']) {
      const child = await startChild(h, parent, name)
      h.claude.handles.get(child)!.answer('done')
      await eventually(() => reports(parent, child).length === 1)
      finished.push(child)
    }
    const working = await startChild(h, parent, 'long work')
    const stranger = (await h.mgr.createSession({ projectId: project, cwd: root, tool: 'claude', permissionPreset: 'normal' })).id
    const heir = await handOff(h, project, parent, false)

    const archive = (id: string) => h.mgr.runCentraluTool(heir, 'sessions', { action: 'archive', args: { id: shortId(id) } })
    for (const id of finished) expect(await archive(id)).toMatchObject({ text: expect.stringContaining(`Archived "`) })
    expect(h.mgr.listSessions().some((s) => finished.includes(s.id))).toBe(false)
    expect(h.mgr.listSessions().some((s) => s.id === working)).toBe(true)
    expect(await archive(stranger)).toMatchObject({ isError: true, text: expect.stringContaining('You can archive only sessions you started.') })
    expect(h.mgr.listSessions().some((s) => s.id === stranger)).toBe(true)
  })

  it('names a child blocked on a question as waiting on one in the note (#428)', async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    const child = await startChild(h, parent, 'pick a name')
    h.mgr.rename(child, 'Name the thing')
    h.claude.handles.get(child)!.emitEvent({ type: 'question_request', sessionId: child, requestId: 'q1', questions: [{ question: 'Which?', header: 'Pick', multiSelect: false, options: [{ label: 'A', description: '' }] }] })
    await handOff(h, project, parent, false)
    expect(readFileSync(handoffNotePath(project, parent), 'utf8')).toContain(`"Name the thing" — waiting on a question — handle: ${child}`)
  })

  it('moves a child whose own background work runs (#721): the note says so, and its last response answers the new session', async () => {
    const h = host()
    ;(h.claude.capabilities as { backgroundTasks: boolean }).backgroundTasks = true
    const { project, parent } = await parentOf(h)
    const child = await startChild(h, parent, 'long work')
    h.mgr.rename(child, 'Port the parser')
    const verify = { id: 'bg-verify', kind: 'shell' as const, description: 'pnpm verify', status: 'running' as const }
    const ch = h.claude.handles.get(child)!
    ch.emitEvent({ type: 'background_tasks', sessionId: child, live: [verify] })
    ch.answer('waiting for verify')
    await eventually(() => h.mgr.sessionInfo(child)?.state !== 'working')
    // Not at rest while its own work runs: no last response answers the task yet
    expect(reports(parent, child)).toEqual([])
    // The record's list of the sessions it started reads it as an agent does (`agentLook`): paused, not finished
    expect((await h.mgr.handoffNotes.exportHandoffRecord(parent, 'claude')).text).toContain(`- "Port the parser" — paused — id: ${child}`)
    const heir = await handOff(h, project, parent)

    expect(owner(child)).toBe(heir)
    const note = readFileSync(handoffNotePath(project, parent), 'utf8')
    expect(note).toContain(`"Port the parser" — paused on its own background work; its report comes when that work ends — handle: ${child}`)
    ch.emitEvent({ type: 'background_tasks', sessionId: child, live: [], ended: [{ ...verify, status: 'completed' }] })
    ch.emitEvent({ type: 'state_change', sessionId: child, state: 'working' })
    ch.answer('verify passed')
    await eventually(() => reports(heir, child).length === 1)
    expect(owedTo(child)).toEqual([])
  })

  it('moves a settled child even when nothing else is going (#1475), and says so in the note', async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    const settled = await startChild(h, parent, 'quick check')
    h.claude.handles.get(settled)!.answer('checked')
    await eventually(() => reports(parent, settled).length === 1)
    const heir = await handOff(h, project, parent, false)
    expect(owner(settled)).toBe(heir)
    expect(readFileSync(handoffNotePath(project, parent), 'utf8')).toContain('- 1 finished session — finished; waiting for more work.')
    expect(events.filter((e) => e.type === 'notice' && e.sessionId === parent)).toEqual([expect.objectContaining({ text: expect.stringMatching(/^1 finished session moved to /) })])
    expect(marker(heir)?.note).toContain('- 1 finished session')
    expect(events.filter((e) => e.type === 'session_owner')).toEqual([expect.objectContaining({ sessionId: settled, askedBy: heir })])
  })

  it("moves a start_agent card still standing: it stands in the new session, and its approval starts the new session's child", async () => {
    const h = host()
    const { project, parent } = await parentOf(h, 'safe')
    const call = h.mgr.startAgent(parent, { task: 'needs a yes', wait: false })
    const cardIn = (id: string) => h.mgr.listSessions().find((s) => s.id === id)?.pendingApproval
    await eventually(() => cardIn(parent)?.detail.kind === 'agent_start')
    const requestId = cardIn(parent)!.requestId
    const heir = await handOff(h, project, parent)

    expect(store.children.listAgentStartRequests()).toEqual([expect.objectContaining({ requestId, callerSessionId: heir, request: expect.objectContaining({ callerId: heir }) })])
    // Closed in the original (deleted here, as a handoff does by default) and never raised there again
    expect(events.filter((e) => e.type === 'approval_request' && e.sessionId === parent)).toHaveLength(1)
    // The new session's first turn (reading the note) hides the card; it stands again when that turn ends (#673)
    h.claude.handles.get(heir)!.answer('I have read the note')
    await eventually(() => cardIn(heir)?.requestId === requestId)
    expect(readFileSync(handoffNotePath(project, parent), 'utf8')).toContain(`handle: ${requestId}`)
    h.mgr.inputs.respondApproval(heir, requestId, 'allow')
    await call
    await eventually(() => h.mgr.listSessions().some((s) => s.askedBy === heir))
    const child = h.mgr.listSessions().find((s) => s.askedBy === heir)!.id
    expect(store.children.listAgentStartRequests()).toEqual([])
    expect(await h.mgr.agentSession(heir, { sessionId: child, action: 'status' })).toMatchObject({ ok: true, sessionId: child })
  })

  it.each([
    ['with a working child', true, 'It follows these from now on: "Port the parser" (working); 1 finished session.'],
    ['with only a finished one', false, 'It follows 1 finished session from now on.'],
  ])("tells the original of an Assistant's handoff in one line %s, after the Assistant's words (#2360)", async (_what, withWorking, follows) => {
    const h = host()
    const { project, parent } = await parentOf(h)
    const settled = await startChild(h, parent, 'quick check')
    h.claude.handles.get(settled)!.answer('checked')
    await eventually(() => reports(parent, settled).length === 1)
    if (withWorking) h.mgr.rename(await startChild(h, parent, 'long work'), 'Port the parser')
    await writeHandoffNote(project, parent, 'NOTE BODY: where things stand')
    const heir = (await h.mgr.createSession({
      projectId: project, cwd: root, tool: 'claude', permissionPreset: 'normal', initialPrompt: 'You are taking over. Read the note.',
      handoff: { from: 'Planner', note: 'NOTE BODY: where things stand', fromSessionId: parent },
      handedOffBy: (id) => ({ opens: `The Assistant handed this session off to [${id}].`, closes: 'This session stays.' }),
    })).id
    const lines = events.flatMap((e) => (e.type === 'notice' && e.sessionId === parent && e.label === 'handoff' ? [e.text] : []))
    expect(lines).toEqual([`The Assistant handed this session off to [${heir}]. ${follows} This session no longer does. This session stays.`])
  })

  it('tells an original that stays what went where, in its conversation', async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    const child = await startChild(h, parent, 'long work')
    h.mgr.rename(child, 'Port the parser')
    const heir = await handOff(h, project, parent, false)
    const notice = store.messages.loadMessages(parent, 20).map((m) => m.payload as { type?: string; text?: string }).find((p) => p.type === 'notice' && p.text?.includes('Handed over'))
    expect(notice?.text).toContain(`[${heir}]`)
    expect(notice?.text).toContain('"Port the parser" (working)')
  })

  it("ends the original's wait on a moved child: the answer goes to the new session alone", async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    const child = await startChild(h, parent, 'long work')
    // The original waits on the child in a call
    const waiting = h.mgr.agentSession(parent, { sessionId: child, action: 'wait' })
    await eventually(() => waitedOn(h, child))
    const heir = await handOff(h, project, parent, false)
    expect(await waiting).toMatchObject({ ok: false, error: expect.stringContaining(`[${heir}]`) })
    // The task the wait was for is the new session's to hear the answer of
    expect(owedTo(child)).toEqual([addressOf(heir)])
    h.claude.handles.get(child)!.answer('the answer')
    await eventually(() => reports(heir, child).length === 1)
    expect(reports(parent, child)).toEqual([])
    expect(await h.mgr.agentSession(heir, { sessionId: child, action: 'status' })).toMatchObject({ ok: true, answer: 'the answer' })
  })

  it("ends the original's wait on a start request it handed over", async () => {
    const h = host()
    const { project, parent } = await parentOf(h, 'safe')
    void h.mgr.startAgent(parent, { task: 'needs a yes', wait: false })
    await eventually(() => h.mgr.listSessions().find((s) => s.id === parent)?.pendingApproval?.detail.kind === 'agent_start')
    const requestId = h.mgr.listSessions().find((s) => s.id === parent)!.pendingApproval!.requestId
    const waiting = h.mgr.agentSession(parent, { sessionId: requestId, action: 'wait' })
    const heir = await handOff(h, project, parent, false)
    expect(await waiting).toMatchObject({ ok: false, error: expect.stringContaining(`[${heir}]`) })
    expect(await h.mgr.agentSession(heir, { sessionId: requestId, action: 'status' })).toMatchObject({ ok: true, state: 'pending' })
  })

  it('says in the note what the new session can do with a session it did not start', async () => {
    const h = host()
    const project = await h.mgr.projectCreation.addProject(root)
    h.mgr.setProjectTrusted(project.id, true)
    store.permissions.setProjectConsent(project.id, project.id, 'agents')
    /*
     * A session under it that it did not start: a row an older build's worktree manager left (#561 part 3). Before #1948 an auto session also
     * reached one by agent_session send; mail to a session it did not start is mail now (docs/plans/mailbox.md §10.6.6)
     */
    const parent = (await h.mgr.createSession({ projectId: project.id, cwd: root, tool: 'claude', permissionPreset: 'auto' })).id
    const other = (await h.mgr.createSession({ projectId: project.id, cwd: root, tool: 'claude', permissionPreset: 'normal' })).id
    h.mgr.sessionInfo(other)!.parentSessionId = parent
    h.mgr.rename(other, 'Docs')
    await h.mgr.inputs.send(other, 'tidy the docs')
    await eventually(() => h.mgr.listSessions().find((s) => s.id === other)?.state === 'working')
    const heir = await handOff(h, project.id, parent, false)
    const note = readFileSync(handoffNotePath(project.id, parent), 'utf8')
    expect(note).toContain(`"Docs" — working — handle: ${other}. Nothing about it comes to you unless you ask. You did not start it, so you cannot stop or archive it.`)
    expect(store.sessions.listSessions().find((s) => s.id === other)).toMatchObject({ askedBy: null, parentSessionId: heir })
    // It was not started by the original, so it is not told that the heir is its parent now (#2474)
    expect(mailReader(store).to(addressOf(other)).filter((x) => x.message.body.includes('your parent now'))).toEqual([])
  })

  it('moves a start queued for memory (#686): it starts as the new session\'s child when memory recovers', async () => {
    const h = host()
    const GB = 1024 ** 3
    let free = 1 * GB
    h.mgr.useMemoryGate(new MemoryGate({ read: async () => free, recheckMs: 20, maxWaitMs: 10_000 }))
    const { project, parent } = await parentOf(h)
    const queued = await h.mgr.startAgent(parent, { task: 'heavy work', wait: false })
    expect(queued).toMatchObject({ ok: true, state: 'pending', lowMemory: expect.anything() })
    const requestId = (queued as { sessionId: string }).sessionId
    const heir = await handOff(h, project, parent, false)

    expect(store.children.listAgentStartRequests()).toEqual([expect.objectContaining({ requestId, callerSessionId: heir, request: expect.objectContaining({ callerId: heir, allowed: true }) })])
    const note = readFileSync(handoffNotePath(project, parent), 'utf8')
    expect(note).toContain(`allowed, queued until memory frees up, to start Claude Code: “heavy work” — handle: ${requestId}. It starts on its own when memory allows`)
    expect(note).not.toContain('The card stands in your session')
    expect(await h.mgr.agentSession(parent, { sessionId: requestId, action: 'status' })).toMatchObject({ ok: false, error: expect.stringContaining(`[${heir}]`) })
    expect(await h.mgr.agentSession(heir, { sessionId: requestId, action: 'status' })).toMatchObject({ ok: true, state: 'pending' })

    free = 8 * GB
    await eventually(() => h.mgr.listSessions().some((s) => s.askedBy === heir))
    const child = h.mgr.listSessions().find((s) => s.askedBy === heir)!.id
    expect(h.mgr.listSessions().some((s) => s.askedBy === parent)).toBe(false)
    await eventually(() => owedTo(child).length > 0)
    expect(owedTo(child)).toEqual([addressOf(heir)])
  })

  it('leaves everything with the original when the store fails mid-move, and a restart reads that one owner', async () => {
    const f = memoryUpdateFolder()
    const h = host(f)
    const { project, parent } = await parentOf(h)
    const child = await startChild(h, parent, 'long work')
    // A crash between the move's steps: the sessions, report and turn rows are written, the start requests' are not
    const db = (store as unknown as { db: { prepare(sql: string): unknown } }).db
    const prepare = db.prepare.bind(db)
    vi.spyOn(db, 'prepare').mockImplementation((sql: string) => {
      if (sql.includes('UPDATE agent_start_requests SET caller_session_id')) throw new Error('crash between steps')
      return prepare(sql)
    })
    const heir = await handOff(h, project, parent, false)
    vi.restoreAllMocks()

    expect(owner(child)).toBe(parent)
    expect(owedTo(child)).toEqual([addressOf(parent)])
    // The host's memory agrees with the store: the original still owns it, the new session does not
    expect(await h.mgr.agentSession(parent, { sessionId: child, action: 'status' })).toMatchObject({ ok: true, state: 'working' })
    expect(await h.mgr.agentSession(heir, { sessionId: child, action: 'status' })).toMatchObject({ ok: false })
    expect(readFileSync(handoffNotePath(project, parent), 'utf8')).toBe('NOTE BODY: where things stand')

    // An update stops the host while the child works: the next host continues its turn
    h.mgr.tenure.stopForUpdate()
    await h.mgr.tenure.disposeAll()
    const next = host(f)
    expect(next.mgr.listSessions().find((s) => s.id === child)!.askedBy).toBe(parent)
    await eventually(() => !!next.claude.handles.get(child)?.sent.length)
    next.claude.handles.get(child)!.answer('finished under the next host')
    await eventually(() => reports(parent, child).length === 1)
    expect(reports(heir, child)).toEqual([])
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
    expect(next.mgr.listSessions().find((s) => s.id === child)!.askedBy).toBe(heir)
    expect(await next.mgr.agentSession(heir, { sessionId: child, action: 'status' })).toMatchObject({ ok: true, sessionId: child })
    next.claude.handles.get(child)!.answer('finished under the next host')
    await eventually(() => reports(heir, child).length === 1)
  })
})

describe("a handoff moves the original's ask_project delegations (#693)", () => {
  it('lets the new session wait on the answer the original never read', async () => {
    const w = await crossWorld()
    try {
      const target = (await w.mgr.createSession({ projectId: w.target.id, cwd: w.target.path, tool: 'claude', permissionPreset: 'normal' })).id
      w.mgr.rename(target, 'Sprites')
      const caller = await w.callerSession()
      w.store.permissions.setProjectConsent(w.caller.id, w.target.id, 'delegate')
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const call = w.mgr.askProject(caller, { project: w.target.id, session: target, task: 'export the sprites' })
      // The bound passes: the call answers "working" and the original never comes back for the answer
      for (let i = 0; i < 50 && !w.adapters.get('claude')!.handles.get(target)?.sent.length; i++) await vi.advanceTimersByTimeAsync(0)
      await vi.advanceTimersByTimeAsync(10 * 60_000)
      expect(await call).toMatchObject({ ok: true, state: 'working' })
      vi.useRealTimers()

      await writeHandoffNote(w.caller.id, caller, 'NOTE')
      const heir = (await w.mgr.createSession({
        projectId: w.caller.id, cwd: w.caller.path, tool: 'claude', permissionPreset: 'normal',
        initialPrompt: 'Take over.', handoff: { from: 'Caller', note: 'NOTE', fromSessionId: caller },
      })).id
      const note = readFileSync(handoffNotePath(w.caller.id, caller), 'utf8')
      // Another project's session: the new session reads its answer, and has no stop or archive of it (#693)
      expect(note).toContain(`"Sprites" (project ${w.target.name}) — working — handle: ${target}. It is that project's session: sessions(action="read", args={id: "${shortId(target)}"}) shows its answer.`)
      expect(note).not.toContain('as on a session you started')
      // The other project's session is not the new session's child: its owner on the row stays as it was
      expect(w.store.sessions.listSessions().find((s) => s.id === target)?.askedBy ?? null).toBeNull()
      // The original, kept, is told where its delegation went rather than waiting on it
      expect(await w.mgr.askProject(caller, { project: w.target.id })).toMatchObject({ ok: false, error: expect.stringContaining(`[${heir}]`) })
      await w.mgr.trash.trashSession(caller)

      const waiting = w.mgr.askProject(heir, { project: w.target.id })
      w.adapters.get('claude')!.handles.get(target)!.answer('exported to out/')
      expect(await waiting).toMatchObject({ ok: true, state: 'done', answer: 'exported to out/' })
    } finally {
      vi.useRealTimers()
      await w.dispose()
    }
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
    h.mgr.rename(child, name)
    h.claude.handles.get(child)!.answer('notes written, PR opened')
    await eventually(() => reports(parent, child).length === 1)
    return child
  }

  /**
   * agent_session send as an Assistant makes it: the call waits up to its bound and answers "working", and the
   * child's report comes later, to the session the child now belongs to
   */
  async function sendPastBound(h: ReturnType<typeof host>, caller: string, child: string, text: string) {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const sent = sendWork(h.mgr, caller, child, text)
      for (let i = 0; i < 50 && !h.claude.handles.get(child)!.sent.some((t) => t.includes(text)); i++) await vi.advanceTimersByTimeAsync(0)
      await vi.advanceTimersByTimeAsync(ASK_WAIT_MS)
      expect(await sent).toMatchObject({ ok: true, state: 'working', reported: true })
    } finally {
      vi.useRealTimers()
    }
    expect(owedTo(child)).toEqual([addressOf(caller)])
  }

  it('gives a settled child to the new session, which can status, send and delete it without auto', async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    const child = await settledChild(h, parent)
    const heir = await handOff(h, project, parent)

    expect(h.mgr.listSessions().find((s) => s.id === heir)!.permissionPreset).toBe('normal')
    expect(owner(child)).toBe(heir)
    expect(h.mgr.listSessions().find((s) => s.id === child)!.askedBy).toBe(heir)
    expect(events).toContainEqual(expect.objectContaining({ type: 'session_owner', sessionId: child, askedBy: heir }))
    expect(await h.mgr.agentSession(heir, { sessionId: child, action: 'status' })).toMatchObject({ ok: true, sessionId: child })

    // Its next report, after the new session gives it more work, reaches the new session
    await sendPastBound(h, heir, child, 'now the changelog')
    h.claude.handles.get(child)!.answer('changelog written')
    // The report of its first work moved with the original's mail; this one answers the new session's task
    await eventually(() => reports(heir, child).length === 2)
    expect(reports(heir, child).map((r) => r.facts.answer)).toEqual(['notes written, PR opened', 'changelog written'])
    expect(await h.mgr.agentSession(heir, { sessionId: child, action: 'status' })).toMatchObject({ ok: true, answer: 'changelog written' })

    expect(await h.mgr.agentSession(heir, { sessionId: child, action: 'delete' })).toMatchObject({ ok: true, state: 'deleted' })
    expect(h.mgr.listSessions().some((s) => s.id === child)).toBe(false)
  })

  it('names a moved child in the note as sessions find lists it', async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    const live = await startChild(h, parent, 'long work')
    // A resumed conversation's own name is its compaction summary's first line, which no list shows
    h.mgr.rename(live, 'This session is being continued from a previous conversation that ran out of context.')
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
    h.mgr.rename(live, 'Port the parser')
    const heir = await handOff(h, project, parent)

    const note = readFileSync(handoffNotePath(project, parent), 'utf8')
    expect(note).not.toContain('"Release notes"')
    expect(note).toContain('- 1 finished session — finished; waiting for more work. sessions(action="find") lists it')
    expect(note).toContain(`"Port the parser" — working — handle: ${live}. Its report comes to you.`)
    // The list gives what the folded line does not: its name, its id and its state
    expect((await h.mgr.runCentraluTool(heir, 'sessions', { action: 'find' })).text).toContain(`- "Release notes" (${shortId(settled)}) · `)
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
    const started = await h.mgr.startAgent(parent, { task: 'write the notes', worktree: true, wait: false })
    if (!started.ok) throw new Error(started.error)
    const child = started.sessionId
    expect(store.sessions.listSessions().find((s) => s.id === child)!.parentSessionId).toBe(parent)
    h.claude.handles.get(child)!.answer('done')
    await eventually(() => reports(parent, child).length === 1)
    const heir = await handOff(h, project, parent)

    expect(store.sessions.listSessions().find((s) => s.id === child)).toMatchObject({ askedBy: heir, parentSessionId: heir })
    expect(events).toContainEqual({ type: 'session_owner', sessionId: child, askedBy: heir, parentSessionId: heir })
  })

  it('survives a host restart: the next host reads the new session as the settled child\'s owner', async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    const child = await settledChild(h, parent)
    const heir = await handOff(h, project, parent)
    await h.mgr.tenure.disposeAll()

    const next = host()
    expect(next.mgr.listSessions().find((s) => s.id === child)!.askedBy).toBe(heir)
    expect(await next.mgr.agentSession(heir, { sessionId: child, action: 'status' })).toMatchObject({ ok: true, sessionId: child })
  })

  it('after a host restart the kept original is still told that a handoff gave the child away (#1475)', async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    const child = await settledChild(h, parent)
    const heir = await handOff(h, project, parent, false)
    const own = await startChild(h, heir, 'its own work')
    await h.mgr.tenure.disposeAll()

    // The record of what moved is memory only; the successor's marker and the child's owner are stored
    const next = host()
    expect(await next.mgr.agentSession(parent, { sessionId: child, action: 'status' })).toMatchObject({
      ok: false,
      error: expect.stringContaining(`to the session that took over from this one, "You are taking over. Read the note." [${heir}]`),
    })
    // A child the successor started itself was not given away
    expect(await next.mgr.agentSession(parent, { sessionId: own, action: 'status' })).toMatchObject({ ok: false, error: expect.not.stringContaining('A handoff gave') })
  })

  it('after a restart an earlier session in the lineage is not told that a handoff gave it a child it never owned (#1475)', async () => {
    const h = host()
    const { project, parent: first } = await parentOf(h)
    // first hands off to second and stays; second starts a child and hands off to third
    const second = await handOff(h, project, first, false)
    const child = await settledChild(h, second)
    const third = await handOff(h, project, second, false)
    expect(owner(child)).toBe(third)
    await h.mgr.tenure.disposeAll()

    const next = host()
    // second owned it when the handoff moved it, so second is told where it went; first never owned it
    expect(await next.mgr.agentSession(second, { sessionId: child, action: 'status' })).toMatchObject({
      ok: false,
      error: expect.stringContaining(`to the session that took over from this one, "You are taking over. Read the note." [${third}]`),
    })
    expect(await next.mgr.agentSession(first, { sessionId: child, action: 'status' })).toMatchObject({ ok: false, error: expect.not.stringContaining('A handoff gave') })
  })

  it('leaves a settled child with the original when the store fails mid-move', async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    const child = await settledChild(h, parent)
    const db = (store as unknown as { db: { prepare(sql: string): unknown } }).db
    const prepare = db.prepare.bind(db)
    vi.spyOn(db, 'prepare').mockImplementation((sql: string) => {
      if (sql.includes('UPDATE agent_start_requests SET caller_session_id')) throw new Error('crash between steps')
      return prepare(sql)
    })
    await handOff(h, project, parent, false, true)
    vi.restoreAllMocks()
    expect(owner(child)).toBe(parent)
    expect(readFileSync(handoffNotePath(project, parent), 'utf8')).toBe('NOTE BODY: where things stand')
  })

  it('gives what an original that stayed started since to the new session when the original is deleted later', async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    const before = await settledChild(h, parent, 'Earlier notes')
    const heir = await handOff(h, project, parent, false)
    const child = await settledChild(h, parent)
    // One finished before the handoff went with it; this one is the original's own until it is deleted
    expect(owner(before)).toBe(heir)
    expect(owner(child)).toBe(parent)

    await h.mgr.trash.trashSession(parent)
    expect(owner(child)).toBe(heir)
    expect(events).toContainEqual(expect.objectContaining({ type: 'session_owner', sessionId: child, askedBy: heir }))
    // The new session is told in its conversation; its note was read long ago
    const notice = store.messages.loadMessages(heir, 20).map((m) => m.payload as { type?: string; text?: string }).find((p) => p.type === 'notice' && p.text?.includes('was archived'))
    expect(notice?.text).toContain(`[${parent}]`)
    expect(notice?.text).toContain('"Release notes" (finished; waiting for more work)')

    await sendPastBound(h, heir, child, 'one more')
    h.claude.handles.get(child)!.answer('one more done')
    await eventually(() => reports(heir, child).length === 2)
    expect(reports(heir, child).map((r) => r.facts.answer)).toEqual(['notes written, PR opened', 'one more done'])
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
    const second = (await h.mgr.createSession({
      projectId: project, cwd: root, tool: 'claude', permissionPreset: 'normal', initialPrompt: 'Take over.',
      handoff: { from: 'Planner', note: 'SECOND NOTE', fromSessionId: first, removesOriginal: true },
    })).id
    await h.mgr.trash.trashSession(first)
    expect(owner(child)).toBe(parent)

    await h.mgr.trash.trashSession(parent)
    expect(owner(child)).toBe(second)
  })

  it('gives a removed original\'s working child to the new session, its report included', async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    const heir = await handOff(h, project, parent, false)
    // Started after a handoff that kept the original
    const child = await startChild(h, parent, 'long work')
    await h.mgr.trash.trashSession(parent)

    expect(owner(child)).toBe(heir)
    expect(owedTo(child)).toEqual([addressOf(heir)])
    h.claude.handles.get(child)!.answer('done here')
    await eventually(() => reports(heir, child).length === 1)
    expect(await h.mgr.agentSession(heir, { sessionId: child, action: 'status' })).toMatchObject({ ok: true, answer: 'done here' })
  })

  it('withdraws a removed original\'s standing start card instead of raising it in the new session', async () => {
    const h = host()
    const { project, parent } = await parentOf(h, 'safe')
    const heir = await handOff(h, project, parent, false)
    // A start never waits: it answers at once that the card stands
    expect(await h.mgr.startAgent(parent, { task: 'needs a yes', wait: false })).toMatchObject({ ok: true, state: 'pending' })
    await eventually(() => h.mgr.listSessions().find((s) => s.id === parent)?.pendingApproval?.detail.kind === 'agent_start')
    expect(store.children.listAgentStartRequests()).toHaveLength(1)
    await h.mgr.trash.trashSession(parent)

    expect(store.children.listAgentStartRequests()).toEqual([])
    expect(h.mgr.listSessions().find((s) => s.id === heir)?.pendingApproval ?? null).toBeNull()
    expect(events.filter((e) => e.type === 'approval_request' && e.sessionId === heir)).toEqual([])
  })

  it('answers a call the removed original was still waiting in, and the answer of its task is the new session’s', async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    const heir = await handOff(h, project, parent, false)
    const child = await startChild(h, parent, 'long work')
    const waiting = h.mgr.agentSession(parent, { sessionId: child, action: 'wait' })
    await eventually(() => waitedOn(h, child))
    await h.mgr.trash.trashSession(parent)

    expect(await waiting).toMatchObject({ ok: false, error: expect.stringContaining(`[${child}]`) })
    expect(owedTo(child)).toEqual([addressOf(heir)])
  })

  it('does not choose a successor that is being deleted at the same time', async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    const heir = await handOff(h, project, parent, false)
    const child = await settledChild(h, parent)
    const both = Promise.all([h.mgr.trash.trashSession(heir), h.mgr.trash.trashSession(parent)])
    await both
    expect(owner(child)).toBe(parent)
  })

  it('tries an older successor when the newest is gone with no successor of its own', async () => {
    const h = host()
    const { project, parent } = await parentOf(h)
    // Older: handed over in turn, then deleted; its successor is still here
    const older = await handOff(h, project, parent, false)
    await writeHandoffNote(project, older, 'SECOND NOTE')
    const olderHeir = (await h.mgr.createSession({
      projectId: project, cwd: root, tool: 'claude', permissionPreset: 'normal', initialPrompt: 'Take over.',
      handoff: { from: 'Planner', note: 'SECOND NOTE', fromSessionId: older },
    })).id
    await h.mgr.trash.trashSession(older)
    // Newer: deleted with no successor of its own
    await new Promise((r) => setTimeout(r, 5))
    const newer = await handOff(h, project, parent, false)
    await h.mgr.trash.trashSession(newer)

    const child = await settledChild(h, parent)
    await h.mgr.trash.trashSession(parent)
    expect(owner(child)).toBe(olderHeir)
  })

  it('leaves the children of a removed session that never handed over where they are', async () => {
    const h = host()
    const { parent } = await parentOf(h)
    const child = await settledChild(h, parent)
    await h.mgr.trash.trashSession(parent)
    expect(owner(child)).toBe(parent)
    expect(events.filter((e) => e.type === 'session_owner')).toEqual([])
  })
})
