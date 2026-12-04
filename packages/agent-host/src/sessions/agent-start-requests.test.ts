import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NormalizedEvent, ToolName } from '@cc/protocol'
import type { AgentAdapter } from '../adapters/contract.js'
import { Store } from '../dev-services/store.js'
import { SessionManager } from './manager.js'
import { Adapter } from './fake-claude.test-helpers.js'
import { eventually } from '../../../../tooling/test-timing.js'
import { addressOf, wireHostMail } from './host-mail.test-helpers.js'
import { MemoryGate } from './memory-gate.js'

/**
 * A start card the person has not answered outlives the call and the host (#673): the leaving host keeps the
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
  // The host's mail, as main.ts wires it: a start gives its task as mail
  wireHostMail(mgr, store)
  hosts.push(mgr)
  return { mgr, claude }
}

const card = (mgr: SessionManager, id: string) => {
  const p = mgr.listSessions().find((s) => s.id === id)?.pendingApproval
  return p?.detail.kind === 'agent_start' ? p : undefined
}
const children = (mgr: SessionManager, id: string) => mgr.listSessions().filter((s) => s.askedBy === id)

/** A `safe` session (which still asks in a trusted project) whose start card stands */
async function asking(h: ReturnType<typeof host>) {
  const project = await h.mgr.projectCreation.addProject(root)
  await h.mgr.setProjectTrusted(project.id, true)
  const parent = (await h.mgr.createSession({ projectId: project.id, cwd: root, tool: 'claude', permissionPreset: 'safe' })).id
  const call = h.mgr.startAgent(parent, { task: 'long work' })
  await eventually(() => !!card(h.mgr, parent))
  return { parent, call, requestId: card(h.mgr, parent)!.requestId }
}

describe('a start card nobody has answered yet (#673)', () => {
  it('is kept in the store while it stands, and gone once answered', async () => {
    const a = host()
    const { parent, call, requestId } = await asking(a)
    expect(store.children.listAgentStartRequests()).toEqual([expect.objectContaining({ requestId, callerSessionId: parent })])
    // The call answered once the card stood: the start never waits
    expect(await call).toMatchObject({ ok: true, state: 'pending', sessionId: requestId })
    a.mgr.inputs.respondApproval(parent, requestId, 'allow')
    await eventually(() => children(a.mgr, parent).length === 1)
    expect(store.children.listAgentStartRequests()).toEqual([])
  })

  it('a refusal under the next host is a notice in the caller\'s mail (design §12)', async () => {
    const a = host()
    const { parent, requestId } = await asking(a)
    await a.mgr.tenure.disposeAll()
    const b = host()
    b.mgr.inputs.respondApproval(parent, requestId, 'deny')
    const mailed = () => store.mailbox.feedOf(addressOf(parent), { limit: 50 }).filter((m) => m.sender === 'centralu' && m.kind === 'notice' && m.body.startsWith('[Centralu] Notice: The session you started on'))
    await eventually(() => mailed().length === 1)
    expect(mailed()[0]?.body).toMatch(/was not started: .* Needs no reply\.$/s)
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

  it("outlives the host: the call answers 'pending', the next host raises the card, and its approval starts the child with the caller's task", async () => {
    const a = host()
    const { parent, call, requestId } = await asking(a)
    await a.mgr.tenure.disposeAll()
    // The host quitting is not the person's answer: the call says the request is still waiting, and nothing ended it
    expect(await call).toMatchObject({ ok: true, state: 'pending', sessionId: requestId })
    expect(store.children.listAgentStartRequests()).toEqual([expect.objectContaining({ requestId })])
    expect(store.messages.loadMessages(parent, 20).map((m) => JSON.stringify(m.payload)).filter((t) => t.includes('No agent was started'))).toEqual([])

    const b = host()
    expect(card(b.mgr, parent)?.requestId).toBe(requestId)
    // The conversation already has the card: raised again for the windows, it is not recorded a second time
    const raised = events.filter((e) => e.type === 'approval_request' && e.sessionId === parent)
    expect(raised).toHaveLength(2)
    expect(raised.map((e) => (e as { seq?: number }).seq != null)).toEqual([true, false])
    b.mgr.inputs.respondApproval(parent, requestId, 'allow')
    await eventually(() => children(b.mgr, parent).length === 1)
    const child = children(b.mgr, parent)[0]!.id
    // The task is mail from the caller that needs the child's reply
    await eventually(() => store.mailbox.feedOf(addressOf(child), { limit: 10 }).length > 0)
    expect(store.mailbox.feedOf(addressOf(child), { limit: 10 })).toEqual([expect.objectContaining({ sender: addressOf(parent), needsReply: true, body: 'long work' })])
    expect(store.children.listAgentStartRequests()).toEqual([])
    expect(b.claude.handles.get(child)!.sent[0]).toContain('long work')
  })

  it('hidden by the caller\'s own turn after the call answered "pending", comes back when that turn ends', async () => {
    const a = host()
    const project = await a.mgr.projectCreation.addProject(root)
    await a.mgr.setProjectTrusted(project.id, true)
    const parent = (await a.mgr.createSession({ projectId: project.id, cwd: root, tool: 'claude', permissionPreset: 'safe' })).id
    await a.mgr.inputs.send(parent, 'do the work, with a helper')
    expect(await a.mgr.startAgent(parent, { task: 'long work' })).toMatchObject({ ok: true, state: 'pending' })
    await eventually(() => !!card(a.mgr, parent))
    const requestId = card(a.mgr, parent)!.requestId
    // The turn goes on: its next event clears the slot
    const h = a.claude.handles.get(parent)!
    h.send('next step')
    expect(card(a.mgr, parent)).toBeUndefined()
    h.answer('carried on alone for now')
    await eventually(() => card(a.mgr, parent)?.requestId === requestId)
    expect(a.mgr.listSessions().find((s) => s.id === parent)!.state).toBe('waiting_approval')
    a.mgr.inputs.respondApproval(parent, requestId, 'allow')
    await eventually(() => children(a.mgr, parent).length === 1)
    // No call waits on that card: the session's next turn is the start's notice (W20), which its mail gives it
    await eventually(() => (h.sent.at(-1) ?? '').includes('[Centralu] Notice: Started '))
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
    expect(await call).toMatchObject({ ok: true, state: 'pending', sessionId: requestId })
    a.mgr.inputs.respondApproval(parent, requestId, 'allow')
    // Allowed on the card, then queued: kept, marked allowed, waiting for memory
    await eventually(() => store.children.listAgentStartRequests().some((r) => (r.request as { allowed?: boolean }).allowed === true))
    expect(store.children.listAgentStartRequests()).toEqual([expect.objectContaining({ requestId, request: expect.objectContaining({ allowed: true }) })])
    await a.mgr.tenure.disposeAll()
    // Quitting ends the wait without starting anything, and keeps the request for the next host
    expect(children(a.mgr, parent)).toEqual([])
    expect(store.children.listAgentStartRequests()).toHaveLength(1)

    const b = host()
    b.mgr.useMemoryGate(gate())
    await new Promise((r) => setTimeout(r, 100))
    // The person already answered: no card again, and nothing starts while memory is short
    expect(card(b.mgr, parent)).toBeUndefined()
    expect(children(b.mgr, parent)).toEqual([])
    free = 4 * 1024 ** 3
    await eventually(() => children(b.mgr, parent).length === 1)
    const child = children(b.mgr, parent)[0]!.id
    // The task is mail from the caller that needs the child's reply, and the caller is told it started (design §12)
    await eventually(() => store.mailbox.feedOf(addressOf(child), { limit: 10 }).length > 0)
    expect(store.mailbox.feedOf(addressOf(child), { limit: 10 })).toEqual([expect.objectContaining({ sender: addressOf(parent), needsReply: true, body: 'long work' })])
    expect(store.children.listAgentStartRequests()).toEqual([])
    expect(b.claude.handles.get(child)!.sent[0]).toContain('long work')
    await eventually(() => store.mailbox.feedOf(addressOf(parent), { limit: 10 }).some((m) => m.sender === 'centralu' && m.body.startsWith('[Centralu] Notice: Started ')))
  })
})
