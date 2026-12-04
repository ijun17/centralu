import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NormalizedEvent, ToolName } from '@cc/protocol'
import type { AgentAdapter } from '../adapters/contract.js'
import { Store } from '../dev-services/store.js'
import { SessionManager } from './manager.js'
import { Adapter } from './fake-claude.test-helpers.js'
import { START_AGENT_SETUP_MS } from './start-agent-terms.js'
import { MemoryGate } from './memory-gate.js'
import { eventually } from '../../../../tooling/test-timing.js'
import { addressOf, wireHostMail } from './host-mail.test-helpers.js'
import type { ChildReports } from './child-reports.js'

/**
 * A start_agent card the person has not answered outlives the call and the host (#673): the leaving host keeps the
 * request in the store's `agent_start_requests`, the next one raises the card again, and an approval there starts the
 * child with the caller's task, which its reply or last response answers. A card hidden by the caller's own turn comes back when that turn ends.
 */

let store: Store
let root: string
let events: NormalizedEvent[]
const hosts: SessionManager[] = []

beforeEach(() => {
  store = new Store()
  root = realpathSync(mkdtempSync(join(tmpdir(), 'cc-agent-start-')))
  events = []
})
afterEach(async () => {
  vi.useRealTimers()
  for (const mgr of hosts.splice(0)) await mgr.tenure.disposeAll()
  store.close()
  rmSync(root, { recursive: true, force: true })
})

function host() {
  const claude = new Adapter()
  const adapters = new Map<ToolName, AgentAdapter>([['claude', claude]])
  const mgr = new SessionManager(store, adapters, (e) => events.push(e), undefined, { worktreeRoot: join(root, 'worktrees') })
  mgr.prLookup = async () => null
  hosts.push(mgr)
  return { mgr, claude }
}

const card = (mgr: SessionManager, id: string) => {
  const p = mgr.listSessions().find((s) => s.id === id)?.pendingApproval
  return p?.detail.kind === 'agent_start' ? p : undefined
}
const children = (mgr: SessionManager, id: string) => mgr.listSessions().filter((s) => s.askedBy === id)

/** A `safe` session (which still asks in a trusted project) whose start_agent card stands */
async function asking(h: ReturnType<typeof host>) {
  const project = await h.mgr.projectCreation.addProject(root)
  h.mgr.setProjectTrusted(project.id, true)
  const parent = (await h.mgr.createSession({ projectId: project.id, cwd: root, tool: 'claude', permissionPreset: 'safe' })).id
  const call = h.mgr.startAgent(parent, { task: 'long work', wait: false })
  await eventually(() => !!card(h.mgr, parent))
  return { parent, call, requestId: card(h.mgr, parent)!.requestId }
}

describe('a start_agent card nobody has answered yet (#673)', () => {
  it('is kept in the store while it stands, and gone once answered', async () => {
    const a = host()
    const { parent, call, requestId } = await asking(a)
    expect(store.children.listAgentStartRequests()).toEqual([expect.objectContaining({ requestId, callerSessionId: parent })])
    a.mgr.inputs.respondApproval(parent, requestId, 'allow')
    expect(await call).toMatchObject({ ok: true, state: 'working' })
    expect(store.children.listAgentStartRequests()).toEqual([])
  })

  it("outlives the host: the call answers 'pending', the next host raises the card, and its approval starts the child with the caller's task", async () => {
    const a = host()
    const { parent, call, requestId } = await asking(a)
    await a.mgr.tenure.disposeAll()
    // The host quitting is not the person's answer: the call says the request is still waiting, and nothing ended it
    expect(await call).toMatchObject({ ok: true, state: 'pending', sessionId: requestId })
    expect(store.children.listAgentStartRequests()).toEqual([expect.objectContaining({ requestId })])
    expect(store.messages.loadMessages(parent, 20).map((m) => JSON.stringify(m.payload)).filter((t) => t.includes('No agent was started'))).toEqual([])

    const b = host()
    wireHostMail(b.mgr, store)
    expect(card(b.mgr, parent)?.requestId).toBe(requestId)
    // The conversation already has the card: raised again for the windows, it is not recorded a second time
    const raised = events.filter((e) => e.type === 'approval_request' && e.sessionId === parent)
    expect(raised).toHaveLength(2)
    expect(raised.map((e) => (e as { seq?: number }).seq != null)).toEqual([true, false])
    expect(await b.mgr.agentSession(parent, { sessionId: requestId, action: 'status' })).toMatchObject({ ok: true, state: 'pending' })
    b.mgr.inputs.respondApproval(parent, requestId, 'allow')
    await eventually(() => children(b.mgr, parent).length === 1)
    const child = children(b.mgr, parent)[0]!.id
    // The task row is the record of the answer owed (docs/plans/mailbox.md §10.6.3)
    await eventually(() => !!store.mailbox.newestTask(addressOf(parent), addressOf(child)))
    expect(store.mailbox.newestTask(addressOf(parent), addressOf(child))).toMatchObject({ kind: 'task', origin: 'start_agent', body: expect.stringContaining('long work') })
    expect(store.children.listAgentStartRequests()).toEqual([])
    expect(b.claude.handles.get(child)!.sent[0]).toContain('long work')
  })

  it('a refusal under the next host is told to the caller as a message', async () => {
    const a = host()
    const { parent, requestId } = await asking(a)
    await a.mgr.tenure.disposeAll()
    const b = host()
    b.mgr.inputs.respondApproval(parent, requestId, 'deny')
    await eventually(() => !!b.claude.handles.get(parent)?.sent.some((t) => t.includes(`start_agent request ${requestId} did not start a session`)))
    expect(children(b.mgr, parent)).toEqual([])
    expect(store.children.listAgentStartRequests()).toEqual([])
  })

  // #2478: Centralu's word goes as mail to a seat that reads mail, and in the conversation only to one that cannot (turn-owned-by-no-one.md P10)
  it.each([
    ['reads mail', true],
    ['cannot read mail', false],
  ] as const)('a refusal under the next host, to a caller that %s, is told once, in its mail or in its conversation', async (_, reads) => {
    const a = host()
    const { parent, requestId } = await asking(a)
    await a.mgr.tenure.disposeAll()
    const b = host()
    wireHostMail(b.mgr, store)
    if (!reads) {
      const real = b.mgr.tools.toolProfileOf.bind(b.mgr.tools)
      vi.spyOn(b.mgr.tools, 'toolProfileOf').mockImplementation((id: string) => (id === parent ? 'scoped' : real(id)))
    }
    b.mgr.inputs.respondApproval(parent, requestId, 'deny')
    const said = `start_agent request ${requestId} did not start a session`
    const mailed = () => store.mailbox.feedOf(addressOf(parent), { limit: 50 }).filter((m) => m.sender === 'centralu' && m.kind === 'notice' && m.body.includes(said))
    // In the conversation as stored: a seat without the mail tool reads Centralu's message there (its model gets a pointer to it)
    const told = () => store.messages.loadMessages(parent, 50).filter((m) => JSON.stringify(m.payload).includes(said))
    await eventually(() => (reads ? mailed() : told()).length === 1)
    expect((reads ? told : mailed)()).toEqual([])
    // Its key names the request: told again, it is not written twice
    await (b.mgr as unknown as { reports: ChildReports }).reports.tellFromCentralu(parent, `[Centralu] Your start_agent request ${requestId} did not start a session.`, `agent-start-ended:${requestId}`, false)
    if (reads) expect(mailed()).toHaveLength(1)
  })

  it('is dropped by the next host when the session that asked is gone', async () => {
    const a = host()
    const { parent, requestId } = await asking(a)
    await a.mgr.tenure.disposeAll()
    // Another build trashed it meanwhile; the row this one left is all that remains
    store.children.putAgentStartRequest(requestId, 'no-such-session', { ...store.children.listAgentStartRequests()[0]!.request as object, callerId: 'no-such-session' })
    host()
    expect(store.children.listAgentStartRequests()).toEqual([])
    expect(card(hosts[1]!, parent)).toBeUndefined()
  })

  // docs/stored-shapes.md "The rules": an approval that cannot be read is a refusal, never a grant
  it.each([['false'], [1], [{}]])('a stored approval that is not `true` (%j) raises the card again and starts nothing', async (allowed) => {
    const a = host()
    const { parent, requestId } = await asking(a)
    await a.mgr.tenure.disposeAll()
    const kept = store.children.listAgentStartRequests()[0]!.request
    store.children.putAgentStartRequest(requestId, parent, { ...(kept as object), allowed, unchecked: 7, newer: 'kept' })
    const b = host()
    expect(card(b.mgr, parent)?.requestId).toBe(requestId)
    expect(children(b.mgr, parent)).toEqual([])
    // A note that does not read is left out alone; a field a newer build added stays in the store
    expect(store.children.listAgentStartRequests()[0]!.request).toEqual(expect.objectContaining({ requestId, newer: 'kept' }))
    expect(store.children.listAgentStartRequests()[0]!.request).not.toHaveProperty('allowed')
    expect(store.children.listAgentStartRequests()[0]!.request).not.toHaveProperty('unchecked')
  })

  // The card shows the start from `detail`; one of the fields the start acts on that does not read would start another
  it.each([
    [{ worktreeBranch: 5 }, undefined],
    [{ model: 7 }, true],
    [{ effort: [] }, undefined],
    [{ lsp: 'yes' }, true],
    [{ name: {} }, undefined],
  ])('a stored start field that does not read (%j, allowed %s) refuses the request: no card, nothing started', async (bad, allowed) => {
    const a = host()
    const { parent, requestId } = await asking(a)
    await a.mgr.tenure.disposeAll()
    const kept = store.children.listAgentStartRequests()[0]!.request
    store.children.putAgentStartRequest(requestId, parent, { ...(kept as object), ...bad, ...(allowed ? { allowed } : {}) })
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    const b = host()
    await new Promise((r) => setImmediate(r))
    expect(card(b.mgr, parent)).toBeUndefined()
    expect(children(b.mgr, parent)).toEqual([])
    expect(store.children.listAgentStartRequests()).toEqual([])
    // host.log names the row it deleted (docs/stored-shapes.md rule 4)
    expect(said).toHaveBeenCalledWith(expect.stringContaining(`start_agent request ${requestId} of session ${parent} does not read`))
    said.mockRestore()
    // The caller, answered "pending" before the restart, hears how it ended, and the person sees it in that session
    await eventually(() => !!b.claude.handles.get(parent)?.sent.some((t) => t.includes(`start_agent request ${requestId} did not start a session`) && t.includes('could not read this request back')))
    const told = events.filter((e) => e.type === 'notice' && e.sessionId === parent)
    expect(told).toEqual([expect.objectContaining({ text: expect.stringMatching(/^Centralu could not read the request to start .+ back after it restarted\. No agent was started\.$/) })])
  })

  it('a stored request whose card does not read either is deleted and named in host.log, with nothing to tell it by', async () => {
    const a = host()
    const { parent, requestId } = await asking(a)
    await a.mgr.tenure.disposeAll()
    const kept = store.children.listAgentStartRequests()[0]!.request
    store.children.putAgentStartRequest(requestId, parent, { ...(kept as object), worktreeBranch: 5, detail: { kind: 'agent_start' } })
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    const b = host()
    await new Promise((r) => setTimeout(r, 50))
    expect(said).toHaveBeenCalledWith(expect.stringContaining(`start_agent request ${requestId} of session ${parent} does not read`))
    said.mockRestore()
    expect(store.children.listAgentStartRequests()).toEqual([])
    expect(card(b.mgr, parent)).toBeUndefined()
    expect(events.filter((e) => e.type === 'notice' && e.sessionId === parent)).toEqual([])
  })

  it('hidden by the caller\'s own turn after the call answered "pending", comes back when that turn ends', async () => {
    const a = host()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const project = await a.mgr.projectCreation.addProject(root)
    a.mgr.setProjectTrusted(project.id, true)
    const parent = (await a.mgr.createSession({ projectId: project.id, cwd: root, tool: 'claude', permissionPreset: 'safe' })).id
    await a.mgr.inputs.send(parent, 'do the work, with a helper')
    const call = a.mgr.startAgent(parent, { task: 'long work', wait: false })
    for (let i = 0; i < 50 && !card(a.mgr, parent); i++) await vi.advanceTimersByTimeAsync(0)
    const requestId = card(a.mgr, parent)!.requestId
    await vi.advanceTimersByTimeAsync(START_AGENT_SETUP_MS)
    expect(await call).toMatchObject({ ok: true, state: 'pending' })
    vi.useRealTimers()
    // The turn goes on: its next event clears the slot
    const h = a.claude.handles.get(parent)!
    h.send('next step')
    expect(card(a.mgr, parent)).toBeUndefined()
    h.answer('carried on alone for now')
    await eventually(() => card(a.mgr, parent)?.requestId === requestId)
    expect(a.mgr.listSessions().find((s) => s.id === parent)!.state).toBe('waiting_approval')
    a.mgr.inputs.respondApproval(parent, requestId, 'allow')
    await eventually(() => children(a.mgr, parent).length === 1)
    // No call waits on that card: the session goes back to where its turn left it, not to a "working" nothing ends
    expect(a.mgr.listSessions().find((s) => s.id === parent)!.state).toBe('waiting_input')
    expect(events.filter((e) => e.type === 'state_change' && e.sessionId === parent).at(-1)).toMatchObject({ state: 'waiting_input' })
  })

  it('withdrawn while raised between turns, the session goes back to its rest too', async () => {
    const a = host()
    const { parent, requestId } = await asking(a)
    await a.mgr.tenure.disposeAll()
    const b = host()
    expect(b.mgr.listSessions().find((s) => s.id === parent)!.state).toBe('waiting_approval')
    expect(await b.mgr.agentSession(parent, { sessionId: requestId, action: 'stop' })).toMatchObject({ ok: true, state: 'stopped' })
    expect(card(b.mgr, parent)).toBeUndefined()
    expect(b.mgr.listSessions().find((s) => s.id === parent)!.state).toBe('idle')
  })
})

describe('a start allowed on the card that then fails (#2360)', () => {
  const failedLines = (parent: string) =>
    store.messages.loadMessages(parent, 50).flatMap((m) => {
      const p = m.payload as NormalizedEvent
      return p.type === 'notice' && p.label === 'agent request' ? [p.text] : []
    })
  const failNextStart = (claude: Adapter) => {
    claude.createSession = async () => {
      throw new Error('the CLI did not come up')
    }
  }

  it('while the call waits, its card says Failed with the reason: no line repeats it', async () => {
    const a = host()
    const { parent, call, requestId } = await asking(a)
    failNextStart(a.claude)
    a.mgr.inputs.respondApproval(parent, requestId, 'allow')
    expect(await call).toMatchObject({ ok: false, error: expect.stringContaining('the CLI did not come up') })
    expect(failedLines(parent)).toEqual([])
  })

  it('a call cancelled while the session was being made no longer shows how it ended: the line does', async () => {
    const a = host()
    const project = await a.mgr.projectCreation.addProject(root)
    await a.mgr.setProjectTrusted(project.id, true)
    const parent = (await a.mgr.createSession({ projectId: project.id, cwd: root, tool: 'claude', permissionPreset: 'safe' })).id
    const cancel = new AbortController()
    const call = a.mgr.startAgent(parent, { task: 'long work', wait: false }, cancel.signal)
    await eventually(() => !!card(a.mgr, parent))
    let fail!: (e: Error) => void
    a.claude.createSession = () => new Promise((_resolve, reject) => (fail = reject))
    a.mgr.inputs.respondApproval(parent, card(a.mgr, parent)!.requestId, 'allow')
    await eventually(() => fail !== undefined)
    cancel.abort()
    fail(new Error('the CLI did not come up'))
    await call
    await eventually(() => failedLines(parent).length > 0)
    expect(failedLines(parent)).toEqual([expect.stringContaining('was allowed, but no agent was started')])
  })

  it('once the call answered "pending", the line is what tells the person', async () => {
    const a = host()
    const { parent, requestId } = await asking(a)
    await a.mgr.tenure.disposeAll()
    const b = host()
    failNextStart(b.claude)
    b.mgr.inputs.respondApproval(parent, requestId, 'allow')
    await eventually(() => failedLines(parent).length > 0)
    expect(failedLines(parent)).toEqual([expect.stringMatching(/^The request to start Claude Code \(“long work”\) was allowed, but no agent was started: .*the CLI did not come up/)])
  })
})

describe('a start allowed but waiting for memory (#686)', () => {
  it('outlives the host without a second card, and the next host starts it when memory recovers', async () => {
    let free = 512 * 1024 ** 2
    const gate = () => new MemoryGate({ read: async () => free, recheckMs: 20 })
    const a = host()
    a.mgr.useMemoryGate(gate())
    const { parent, call, requestId } = await asking(a)
    a.mgr.inputs.respondApproval(parent, requestId, 'allow')
    // Allowed on the card, then queued: the same handle, now waiting for memory
    expect(await call).toMatchObject({ ok: true, state: 'pending', sessionId: requestId, lowMemory: { floor: '2.0 GB' } })
    expect(store.children.listAgentStartRequests()).toEqual([expect.objectContaining({ requestId, request: expect.objectContaining({ allowed: true }) })])
    await a.mgr.tenure.disposeAll()
    // Quitting ends the wait without starting anything, and keeps the request for the next host
    expect(children(a.mgr, parent)).toEqual([])
    expect(store.children.listAgentStartRequests()).toHaveLength(1)

    const b = host()
    wireHostMail(b.mgr, store)
    b.mgr.useMemoryGate(gate())
    await new Promise((r) => setTimeout(r, 100))
    // The person already answered: no card again, and nothing starts while memory is short
    expect(card(b.mgr, parent)).toBeUndefined()
    expect(children(b.mgr, parent)).toEqual([])
    expect(await b.mgr.agentSession(parent, { sessionId: requestId, action: 'status' })).toMatchObject({ state: 'pending', lowMemory: { available: '512 MB', floor: '2.0 GB' } })
    free = 4 * 1024 ** 3
    await eventually(() => children(b.mgr, parent).length === 1)
    const child = children(b.mgr, parent)[0]!.id
    // The task row is the record of the answer owed (docs/plans/mailbox.md §10.6.3)
    await eventually(() => !!store.mailbox.newestTask(addressOf(parent), addressOf(child)))
    expect(store.mailbox.newestTask(addressOf(parent), addressOf(child))).toMatchObject({ kind: 'task', origin: 'start_agent', body: expect.stringContaining('long work') })
    expect(store.children.listAgentStartRequests()).toEqual([])
    expect(b.claude.handles.get(child)!.sent[0]).toContain('long work')
  })
})
