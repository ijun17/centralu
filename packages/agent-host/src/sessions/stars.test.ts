import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NormalizedEvent, ProjectInfo, SessionInfo, ToolName } from '@cc/protocol'
import type { AgentAdapter } from '../adapters/contract.js'
import { Store } from '../dev-services/store.js'
import { namedFolder, removeTree, tempRoot } from '../temp-dir.test-helpers.js'
import { createRpcHandler } from '../rpc.js'
import { shortId } from '../kernel/session-ref.js'
import { rpcError } from '../kernel/rpc-error.js'
import { HostSessionManager } from '../host-session-manager.js'
import { CrossAdapter } from './cross-project.test-helpers.js'

/**
 * The person's star (#2633, docs/agent-host/tool-profiles.md "Stars"): a session the person makes in their window has it, the
 * Assistant never does; the window and the Assistant set it; and no one archives a starred session until it is taken off.
 * Through the real RPC handler on a real store.
 */

let root: string
let store: Store
let mgr: HostSessionManager
let rpc: (method: string, params: unknown, fromWindow?: boolean) => Promise<unknown>
let dir: string
let project: ProjectInfo
const events: NormalizedEvent[] = []

beforeEach(async () => {
  root = tempRoot('cc-stars-')
  store = new Store()
  const agents = new Map<ToolName, CrossAdapter>([['claude', new CrossAdapter('claude')]]) as unknown as Map<ToolName, AgentAdapter>
  events.length = 0
  mgr = new HostSessionManager(store, agents, (e) => events.push(e))
  const handler = createRpcHandler(mgr, agents)
  rpc = (method, params, fromWindow = false) => handler(method, params, fromWindow ? { client: 1, rights: 'full' as const, window: true as const } : undefined)
  mgr.useWindowRpc((method, params) => handler(method, params))
  dir = namedFolder(root, 'proj')
  project = (await rpc('projects.add', { path: dir })) as ProjectInfo
  await rpc('projects.setTrusted', { projectId: project.id, trusted: true })
})
afterEach(async () => {
  await mgr.tenure.disposeAll()
  store.close()
  await removeTree(root)
})

const create = async (fromWindow: boolean) => (await rpc('agents.createSession', { projectId: project.id, cwd: dir, tool: 'claude' }, fromWindow)) as SessionInfo
const starredOf = (id: string) => store.sessions.listSessions().find((s) => s.id === id)?.starred
const centralu = async (action: string, args: Record<string, unknown>) => mgr.assistantSlot.runCentraluTool((await mgr.assistantSlot.assistant()).id, 'centralu', { action, args })

describe('the star', () => {
  it('is on a session the person makes in their window, and on no other', async () => {
    expect(starredOf((await create(true)).id)).toBe(true)
    expect(starredOf((await create(false)).id)).toBe(false)
    expect(starredOf((await mgr.assistantSlot.assistant()).id)).toBe(false)
  })

  it('is set and taken off by the window, stored, and told to every window once', async () => {
    const s = await create(false)
    await rpc('sessions.setStarred', { sessionId: s.id, starred: true })
    await rpc('sessions.setStarred', { sessionId: s.id, starred: true })
    expect(starredOf(s.id)).toBe(true)
    expect(events.filter((e) => e.type === 'session_starred')).toEqual([{ type: 'session_starred', sessionId: s.id, starred: true }])
    await rpc('sessions.setStarred', { sessionId: s.id, starred: false })
    expect(starredOf(s.id)).toBe(false)
    await expect(rpc('sessions.setStarred', { sessionId: (await mgr.assistantSlot.assistant()).id, starred: true })).rejects.toMatchObject({
      message: 'The Assistant is never starred', code: 'refused', data: { reason: 'assistant' },
    })
  })

  // Another computer's Assistant reached through a link (a hub's star on it) is refused there by the fact, worded here (design §10)
  it("answers a star on an Assistant by its fact, in the tools' words", async () => {
    const flow = mgr.archive.housekeepingFlow
    flow.useRpc((method, params) => rpc(method, params, true))
    const worker = await create(false)
    expect(await flow.run(worker.id, { action: 'star_session', sessionId: (await mgr.assistantSlot.assistant()).id, starred: true })).toEqual({
      ok: false, error: 'The Assistant is never starred; nothing changed.',
    })
  })

  it("is set by the Assistant's star and unstar, and the same twice is answered as already so", async () => {
    const s = await create(false)
    expect((await centralu('star', { sessionId: shortId(s.id) })).text).toMatch(/^Starred "New session" \([0-9a-f]{8}\): it stays on top/)
    expect(starredOf(s.id)).toBe(true)
    const again = await centralu('star', { sessionId: shortId(s.id) })
    expect(again.isError).toBeFalsy()
    expect(again.text).toMatch(/is already starred; nothing changed\.$/)
    expect((await centralu('unstar', { sessionId: shortId(s.id) })).text).toMatch(/^Unstarred .+: it can be archived now\.$/)
    expect(starredOf(s.id)).toBe(false)
  })
})

describe('a starred session is not archived until its star is off', () => {
  it("refuses the window's archive and delete, then lets them through once unstarred", async () => {
    const s = await create(true)
    await expect(rpc('agents.deleteSession', { sessionId: s.id })).rejects.toThrow('This session is starred. Unstar it to archive it.')
    await expect(rpc('agents.archiveIfAtRest', { sessionId: s.id })).rejects.toThrow('This session is starred')
    expect(store.trash.isTrashed(s.id)).toBe(false)
    await rpc('sessions.setStarred', { sessionId: s.id, starred: false })
    await rpc('agents.deleteSession', { sessionId: s.id })
    expect(store.trash.isTrashed(s.id)).toBe(true)
  })
  it("refuses the Assistant's sessions archive in W24's words, before anything moves", async () => {
    const s = await create(true)
    const r = await mgr.assistantSlot.runCentraluTool((await mgr.assistantSlot.assistant()).id, 'sessions', { action: 'archive', args: { sessionId: shortId(s.id) } })
    expect(r).toMatchObject({ isError: true, text: expect.stringContaining(`is starred. To archive it, unstar it first: centralu(action="unstar", args={sessionId: "${shortId(s.id)}"}).`) })
    expect(store.trash.isTrashed(s.id)).toBe(false)
  })

  /*
   * The window's handoff (`agents.handoff`, R4) takes the star off and archives the original on the host, in its one call: no
   * window step sits between them, so a window closed halfway, which nobody answers, leaves no unstarred original behind
   */
  it("is taken off by the window's handoff and the original archived in the same call, which no one has to wait on", async () => {
    const s = await create(true)
    void rpc('agents.handoff', { sessionId: s.id, tool: 'claude', deleteOld: true }, true)
    await vi.waitFor(() => expect(store.trash.isTrashed(s.id)).toBe(true))
    const heir = events.find((e) => e.type === 'session_handed_off')
    expect(heir).toMatchObject({ sessionId: s.id })
    expect(starredOf(heir!.type === 'session_handed_off' ? heir!.to : '')).toBe(true)
    const order = events.filter((e) => e.type === 'session_handed_off' || e.type === 'session_starred' || e.type === 'session_deleted')
    expect(order.map((e) => e.type)).toEqual(['session_handed_off', 'session_starred', 'session_deleted'])
  })

  it('goes with its project when the project is removed: that is not an archive (provisional, owner question Q1)', async () => {
    const s = await create(true)
    await mgr.projects.deletion.deleteProject(project.id)
    expect(mgr.table.sessionInfo(s.id)).toBeUndefined()
  })
})

// The same one archive (`TrashFlow.archive`) refused for a reason of the archive's own: the fact, worded by the tools (design §10)
describe('an archive refused while the session is busy in the archive', () => {
  it("answers the agent in the tools' words, never the archive's sentence, and moves nothing", async () => {
    const s = await create(false)
    vi.spyOn(mgr.archive.trash, 'trashSession').mockRejectedValueOnce(rpcError('That session is already being deleted', 'refused', { data: { reason: 'busy' } }))
    const r = await mgr.assistantSlot.runCentraluTool((await mgr.assistantSlot.assistant()).id, 'sessions', { action: 'archive', args: { sessionId: shortId(s.id) } })
    expect(r).toMatchObject({ isError: true, text: expect.stringMatching(/was not archived: it is being deleted right now\. Try again once that is done\.$/) })
    expect(r).not.toMatchObject({ text: expect.stringContaining('That session is already being deleted') })
    expect(store.trash.isTrashed(s.id)).toBe(false)
  })
})
