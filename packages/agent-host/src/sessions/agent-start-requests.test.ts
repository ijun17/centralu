import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NormalizedEvent, ToolName } from '@cc/protocol'
import type { AgentAdapter } from '../adapters/contract.js'
import { Store } from '../dev-services/store.js'
import { HostSessionManager } from '../host-session-manager.js'
import { Adapter } from './fake-claude.test-helpers.js'
import { eventually } from '../../../../tooling/test-timing.js'
import { addressOf, wireHostMail } from './host-mail.test-helpers.js'

/**
 * A start card the person has not answered outlives the call (#673), not the host: a host restart raises no card again and tells the
 * caller nothing (design §5.7, owner 12-05 Q4). A card hidden by the caller's own turn comes back when that turn ends.
 */

let store: Store
let root: string
let events: NormalizedEvent[]
const hosts: HostSessionManager[] = []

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
  const mgr = new HostSessionManager(store, adapters, (e) => events.push(e), undefined, { worktreeRoot: join(root, 'worktrees') })
  mgr.prLookup = async () => null
  // The host's mail, as main.ts wires it: a start gives its task as mail
  wireHostMail(mgr, store)
  hosts.push(mgr)
  return { mgr, claude }
}

const card = (mgr: HostSessionManager, id: string) => {
  const p = mgr.listSessions().find((s) => s.id === id)?.pendingApproval
  return p?.detail.kind === 'agent_start' ? p : undefined
}
const children = (mgr: HostSessionManager, id: string) => mgr.listSessions().filter((s) => s.askedBy === id)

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
  it('answers "pending" at once and starts the child once allowed', async () => {
    const a = host()
    const { parent, call, requestId } = await asking(a)
    expect(await call).toMatchObject({ ok: true, state: 'pending', sessionId: requestId })
    a.mgr.inputs.respondApproval(parent, requestId, 'allow')
    await eventually(() => children(a.mgr, parent).length === 1)
  })

  it('does not outlive the host: the next host raises no card, starts nothing and tells the caller nothing (owner 12-05 Q4)', async () => {
    const a = host()
    const { parent, call, requestId } = await asking(a)
    await a.mgr.tenure.disposeAll()
    expect(await call).toMatchObject({ ok: true, state: 'pending', sessionId: requestId })
    const b = host()
    await new Promise((r) => setTimeout(r, 50))
    expect(card(b.mgr, parent)).toBeUndefined()
    expect(children(b.mgr, parent)).toEqual([])
    expect(store.mailbox.feedOf(addressOf(parent), { limit: 50 }).filter((m) => m.sender === 'centralu')).toEqual([])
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
    const b = host()
    const { parent, requestId } = await asking(b)
    failNextStart(b.claude)
    b.mgr.inputs.respondApproval(parent, requestId, 'allow')
    await eventually(() => failedLines(parent).length > 0)
    expect(failedLines(parent)).toEqual([expect.stringMatching(/^The request to start Claude Code \(“long work”\) was allowed, but no agent was started: .*the CLI did not come up/)])
  })
})
