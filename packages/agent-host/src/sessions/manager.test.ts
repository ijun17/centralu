import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { GridPanel, NormalizedEvent, SessionInfo, StoredMessage, ToolName, TrashedSession } from '@cc/protocol'
import { NormalizedEvent as NormalizedEventSchema, RpcMethods } from '@cc/protocol'
import type { AgentAdapter } from '../adapters/contract.js'
import { Store } from '../dev-services/store.js'
import { testHost, type TestHost } from '../test-host.js'
import { createRpcHandler } from '../rpc.js'
import { FakeAdapter, managerWorld } from './manager.test-helpers.js'
import { trustedProject } from './trusted-project.test-helpers.js'

let store: Store
let adapter: FakeAdapter
let codexAdapter: FakeAdapter
let mgr: TestHost
let events: NormalizedEvent[]
let rpc: ReturnType<typeof createRpcHandler>

beforeEach(() => {
  ;({ store, adapter, codexAdapter, mgr, events, rpc } = managerWorld())
})

const addProject = () => trustedProject(rpc, tmpdir())

describe('registry defaults', () => {
  it('serves projects with no adapters and rejects session creation only when requested', async () => {
    const adapters = new Map<ToolName, AgentAdapter>()
    const emptyManager = testHost(store, adapters, (e) => events.push(e))
    const emptyRpc = createRpcHandler(emptyManager, adapters)
    const project = (await trustedProject(emptyRpc, tmpdir())) as { id: string; path: string }

    store.projects.setProjectDefaultTool(project.id, 'claude')
    expect(await emptyRpc('projects.list', {})).toEqual([expect.objectContaining({ id: project.id, defaultTool: null })])
    expect(await emptyRpc('agents.detect', {})).toEqual([])
    await expect(emptyRpc('assistant.get', {})).rejects.toMatchObject({
      code: 'tool_not_installed', message: expect.stringContaining('No agent adapter is available'),
    })
    await expect(emptyManager.starts.createSession({ projectId: project.id, cwd: project.path, tool: null, permissionPreset: 'ask' })).rejects.toMatchObject({
      code: 'tool_not_installed', message: expect.stringContaining('Install and configure an agent CLI'),
    })
    expect(emptyManager.table.listSessions()).toEqual([])
  })

  it('runs with a third adapter without changing the sessions module', async () => {
    const third = new FakeAdapter()
    third.tool = 'fixture-agent'
    third.descriptor = { ...third.descriptor, name: third.tool, label: 'Fixture agent' }
    const adapters = new Map<ToolName, AgentAdapter>([[third.tool, third]])
    const thirdManager = testHost(store, adapters, (e) => events.push(e))
    const thirdRpc = createRpcHandler(thirdManager, adapters)
    const project = (await trustedProject(thirdRpc, tmpdir())) as { id: string; path: string }

    expect(((await thirdRpc('projects.list', {})) as { id: string; defaultTool: string }[]).find((p) => p.id === project.id)?.defaultTool).toBe('fixture-agent')
    await thirdManager.assistantSlot.assistant()
    expect(third.lastOpts?.sessionId).toBeTruthy()
  })
})

describe('session lifecycle', () => {
  it('corrects working/waiting_approval with no process at startup back to idle', async () => {
    const p = await addProject()
    const live = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as { id: string }
    await rpc('agents.send', { sessionId: live.id, text: 'hi' })
    expect((store.sessions.listSessions().find((s) => s.id === live.id)!).state).toBe('working')

    const restarted = testHost(store, new Map<ToolName, AgentAdapter>([['claude', adapter]]), (e) => events.push(e))
    const after = (await createRpcHandler(restarted, new Map<ToolName, AgentAdapter>([['claude', adapter]]))('sessions.list', {})) as {
      id: string
      state: string
    }[]

    expect(after.find((s) => s.id === live.id)!.state).toBe('idle')
    expect(store.sessions.listSessions().find((s) => s.id === live.id)!.state).toBe('idle')
  })

  it('context usage survives the host being turned off and on (#48)', async () => {
    const p = await addProject()
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as { id: string }
    adapter.handleOf(s.id)!.emitContext(168_000, 200_000)

    const adapters = new Map<ToolName, AgentAdapter>([['claude', adapter], ['codex', codexAdapter]])
    const restarted = testHost(store, adapters, () => {})
    const after = (await createRpcHandler(restarted, adapters)('sessions.list', {})) as SessionInfo[]

    expect(after.find((x) => x.id === s.id)!.context).toEqual({ used: 168_000, window: 200_000, exactness: 'exact' })
    const quiet = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'codex' })) as { id: string }
    expect(store.sessions.listSessions().find((x) => x.id === quiet.id)!.context).toBeNull()
  })

  it('when /clear changes the conversation id, the next event carries it through to the DB', async () => {
    const p = await addProject()
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as { id: string }
    expect(store.sessions.listSessions().find((x) => x.id === s.id)!.externalId).toBe('ext-1')

    const h = adapter.handleOf(s.id)!
    h.externalId = 'ext-after-clear'
    h.finishTurn()

    expect(store.sessions.listSessions().find((x) => x.id === s.id)!.externalId).toBe('ext-after-clear')
  })

  it('create → send → event propagation', async () => {
    const p = await addProject()
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as { id: string }
    await rpc('agents.send', { sessionId: s.id, text: 'hi' })
    expect(adapter.last!.sent).toEqual(['hi'])
    expect(events.some((e) => e.type === 'message_delta' && e.text === 'echo:hi')).toBe(true)
  })

  it('the first message becomes the session name', async () => {
    const p = await addProject()
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as { id: string }
    await rpc('agents.send', { sessionId: s.id, text: 'refactor the auth module' })
    const list = (await rpc('sessions.list', {})) as { id: string; name: string }[]
    expect(list[0]!.name).toBe('refactor the auth module')
    expect(events.some((e) => e.type === 'session_title')).toBe(true)
  })

  it('automatic updates stop after a manual rename', async () => {
    const p = await addProject()
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as { id: string }
    await rpc('sessions.rename', { sessionId: s.id, name: 'My session' })
    await rpc('agents.send', { sessionId: s.id, text: 'a different prompt' })
    const list = (await rpc('sessions.list', {})) as { name: string }[]
    expect(list[0]!.name).toBe('My session')
  })

  it('renaming a nonexistent session comes back as a failure', async () => {
    await expect(rpc('sessions.rename', { sessionId: 'nope', name: 'My session' })).rejects.toThrow(/not found/i)
  })

  it('rejects an empty name — it would become a row in the list that points at nothing', async () => {
    const p = await addProject()
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as { id: string }
    await expect(rpc('sessions.rename', { sessionId: s.id, name: '   ' })).rejects.toThrow(/empty/i)
    const list = (await rpc('sessions.list', {})) as { name: string }[]
    expect(list[0]!.name).toBe('New session')
  })

  it("a name the person set is reported with auto:false — the receiving side's basis for blocking automatic renaming", async () => {
    const p = await addProject()
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as { id: string }
    await rpc('sessions.rename', { sessionId: s.id, name: 'Guard MCP' })
    const titles = events.filter((e) => e.type === 'session_title') as { title: string; auto: boolean }[]
    expect(titles.at(-1)).toMatchObject({ title: 'Guard MCP', auto: false })
  })

  it('operating on a nonexistent session gives session_not_found', async () => {
    await expect(rpc('agents.send', { sessionId: 'nope', text: 'x' })).rejects.toMatchObject({ code: 'session_not_found' })
  })

  it('detects concurrent sessions (the basis for the warning in the create-session dialog)', async () => {
    const p = await addProject()
    await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })
    await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })
    expect(mgr.table.listSessions().filter((s) => s.projectId === p.id)).toHaveLength(2)
  })
})

describe('RPC in general', () => {
  it('returns capabilities and detect', async () => {
    expect(await rpc('agents.capabilities', { tool: 'claude' })).toMatchObject({ approvals: true })
    const found = (await rpc('agents.detect', {})) as { name: string; label: string }[]
    expect(found.map((x) => x.name)).toContain('claude')
    expect(found.find((x) => x.name === 'claude')?.label).toBe('Claude Code')
  })

  it('an unknown method is an error', async () => {
    await expect(rpc('nope.nope', {})).rejects.toThrow(/Unknown method/)
  })

  it('invalid parameters are caught by validation', async () => {
    await expect(rpc('agents.send', { sessionId: 123 })).rejects.toThrow()
  })
})

describe('deleting a session', () => {
  it('a deleted session is out of every list, search and agent tool, and comes back from the session archive as it was', async () => {
    const p = await addProject()
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: tmpdir(), tool: 'claude' })) as SessionInfo
    await rpc('agents.send', { sessionId: s.id, text: 'the codename is BLUEBIRD' })
    await rpc('grid.set', { panels: [{ kind: 'session', sessionId: s.id }] })
    const orch = await mgr.assistantSlot.assistant()
    const said = (rows: unknown) => (rows as StoredMessage[]).map(({ seq, role, kind, payload }) => ({ seq, role, kind, payload }))
    const before = said(await rpc('messages.load', { sessionId: s.id, limit: 100 }))
    expect(before.length).toBeGreaterThan(0)
    const reach = async () => ({
      sessions: ((await rpc('sessions.list', {})) as SessionInfo[]).some((x) => x.id === s.id),
      grid: ((await rpc('grid.get', { tagged: true })) as GridPanel[]).some((x) => x.kind === 'session' && x.sessionId === s.id),
      search: ((await rpc('messages.search', { query: 'BLUEBIRD' })) as unknown[]).length > 0,
      listTool: (await mgr.assistantSlot.runCentraluTool(orch.id, 'sessions', { action: 'find' })).text.includes(`(${s.id.slice(0, 8)})`),
      recall: /In past conversations, \d+ matches in \d+:\n- .*\(/.test((await mgr.assistantSlot.runCentraluTool(orch.id, 'sessions', { action: 'find', args: { words: 'BLUEBIRD' } })).text),
      read: ((r) => (r.isError ? 'refused' : r.text.includes(`(${s.id.slice(0, 8)}), archived:`) ? 'archived' : 'live'))(await mgr.assistantSlot.runCentraluTool(orch.id, 'sessions', { action: 'read', args: { sessionId: s.id } })),
    })
    expect(await reach()).toEqual({ sessions: true, grid: true, search: true, listTool: true, recall: true, read: 'live' })

    await rpc('agents.deleteSession', { sessionId: s.id })
    expect(await reach()).toEqual({ sessions: false, grid: false, search: false, listTool: false, recall: false, read: 'archived' })

    const trash = (await rpc('trash.list', {})) as { sessions: TrashedSession[]; bytes: number }
    expect(trash.sessions.map((x) => [x.id, x.project?.id, x.project?.exists, x.messages])).toEqual([[s.id, p.id, true, before.length]])
    expect(trash.bytes).toBeGreaterThan(0)
    expect(said(await rpc('trash.read', { sessionId: s.id }))).toEqual(before)

    await rpc('trash.purge', { sessionId: s.id })
    expect(await rpc('messages.load', { sessionId: s.id, limit: 100 })).toEqual([])
    expect(((await rpc('trash.list', {})) as { sessions: unknown[] }).sessions).toEqual([])
    await expect(rpc('trash.read', { sessionId: s.id })).rejects.toThrow(/Not in the session archive/)
  })

  it('a delete request ends at the boundary when the session id is not a path segment (#94)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'cc-del94-'))
    vi.stubEnv('CC_DATA_DIR', join(root, 'data'))
    const victim = join(root, 'Documents')
    mkdirSync(victim, { recursive: true })
    writeFileSync(join(victim, 'taxes.txt'), 'important')
    try {
      await expect(rpc('agents.deleteSession', { sessionId: '../../Documents' })).rejects.toThrow()
      expect(readdirSync(victim)).toEqual(['taxes.txt'])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('restarting an agent', () => {
  it('swaps only the process and keeps the conversation record', async () => {
    const p = await addProject()
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: tmpdir(), tool: 'claude' })) as { id: string }
    await rpc('agents.send', { sessionId: s.id, text: 'First words' })
    const before = adapter.last!

    const r = (await rpc('agents.restartSession', { sessionId: s.id })) as { resumed: boolean }
    expect(r.resumed).toBe(true)
    expect(before.disposed).toBe(true)
    expect(adapter.last).not.toBe(before)
    expect(mgr.table.isLive(s.id)).toBe(true)

    const msgs = (await rpc('messages.load', { sessionId: s.id, limit: 100 })) as { payload: { text?: string } }[]
    expect(msgs.some((m) => m.payload.text === 'First words')).toBe(true)
  })
})

describe('automatic continuation', () => {
  it('sending a message revives the session and sends it, even with no process', async () => {
    const p = await addProject()
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: tmpdir(), tool: 'claude' })) as { id: string }
    await mgr.processes.sleepSession(s.id)
    expect(mgr.table.isLive(s.id)).toBe(false)

    await rpc('agents.send', { sessionId: s.id, text: 'keep going' })

    expect(mgr.table.isLive(s.id)).toBe(true)
    expect(adapter.last!.sent).toContain('keep going')
  })

  it('a start the tool refused as not signed in keeps that code, so the screen can offer the sign-in', async () => {
    const p = await addProject()
    adapter.failCreate = Object.assign(new Error('The tool is not signed in'), { code: 'not_logged_in' })
    await expect(rpc('agents.createSession', { projectId: p.id, cwd: tmpdir(), tool: 'claude' })).rejects.toMatchObject({ code: 'not_logged_in', message: expect.stringMatching(/not signed in/) })
    adapter.failCreate = Object.assign(new Error('something else'), { code: 'session_not_found' })
    await expect(rpc('agents.createSession', { projectId: p.id, cwd: tmpdir(), tool: 'claude' })).rejects.toMatchObject({ code: 'internal' })
  })

  it('when it truly cannot resume, it throws a reason instead of swallowing it silently', async () => {
    const p = await addProject()
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: tmpdir(), tool: 'claude' })) as { id: string }
    await mgr.processes.sleepSession(s.id)
    adapter.failCreate = 'Could not start the tool'

    await expect(rpc('agents.send', { sessionId: s.id, text: 'continue' })).rejects.toThrow(/Could not resume the conversation/)
    const msgs = (await rpc('messages.load', { sessionId: s.id, limit: 100 })) as { payload: { text?: string } }[]
    expect(msgs.some((m) => m.payload.text === 'continue')).toBe(false)
  })
})

describe('a settings change actually takes effect', () => {
  it('tells every subscriber the new model and permission preset, not only the caller (#659)', async () => {
    const p = await addProject()
    const s = (await rpc('agents.createSession', {
      projectId: p.id, cwd: tmpdir(), tool: 'claude', model: 'fable', permissionPreset: 'ask',
    })) as { id: string }
    events.length = 0

    await rpc('agents.updateSettings', { sessionId: s.id, model: 'opus', permissionPreset: 'auto' })

    const changed = events.filter((e) => e.type === 'settings_changed' && e.sessionId === s.id)
    expect(changed).toHaveLength(1)
    expect(changed[0]).toMatchObject({ model: 'opus', permissionPreset: 'auto', person: true })
    expect(changed[0]).not.toHaveProperty('by')
    expect(NormalizedEventSchema.safeParse(changed[0]).success).toBe(true)

    events.length = 0
    await rpc('agents.updateSettings', { sessionId: s.id, effort: 'high' })
    expect(events.filter((e) => e.type === 'settings_changed')).toMatchObject([{ model: 'opus', effort: 'high', permissionPreset: 'auto' }])
  })

  it("announces a change as the Assistant's when the call says so, with no person flag (#659)", async () => {
    const p = await addProject()
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: tmpdir(), tool: 'claude', model: 'fable' })) as { id: string }
    events.length = 0

    await rpc('agents.updateSettings', { sessionId: s.id, model: 'opus', by: 'assistant' })

    const changed = events.filter((e) => e.type === 'settings_changed')
    expect(changed).toMatchObject([{ model: 'opus', by: 'assistant' }])
    expect(changed[0]).not.toHaveProperty('person')
  })

  it("announces a change by: 'assistant' as the Assistant's, under the name this build sends (#2133)", async () => {
    const p = await addProject()
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: tmpdir(), tool: 'claude', model: 'fable' })) as { id: string }
    events.length = 0

    await rpc('agents.updateSettings', { sessionId: s.id, model: 'opus', by: 'assistant' })

    const changed = events.filter((e) => e.type === 'settings_changed')
    expect(changed).toMatchObject([{ model: 'opus', by: 'assistant' }])
    expect(changed[0]).not.toHaveProperty('person')
  })

  it('sends nothing for a session that does not exist (#659)', async () => {
    events.length = 0
    await expect(mgr.sessionSettings.updateSettings('nope', { model: 'opus' })).rejects.toMatchObject({ code: 'session_not_found' })
    expect(events.filter((e) => e.type === 'settings_changed')).toEqual([])
  })

  it('changing permissions swaps out the live agent', async () => {
    const p = await addProject()
    const s = (await rpc('agents.createSession', {
      projectId: p.id, cwd: tmpdir(), tool: 'claude', permissionPreset: 'ask',
    })) as { id: string }
    const before = adapter.last!

    await rpc('agents.updateSettings', { sessionId: s.id, permissionPreset: 'auto' })

    expect(before.disposed).toBe(true)
    expect(adapter.last).not.toBe(before)
    expect(mgr.table.listSessions().find((x) => x.id === s.id)!.permissionPreset).toBe('auto')
    expect(mgr.table.isLive(s.id)).toBe(true)
  })

  it('changing verbosity swaps the process, and the new one launches with that value (#54)', async () => {
    const p = await addProject()
    const s = (await rpc('agents.createSession', {
      projectId: p.id, cwd: tmpdir(), tool: 'claude', permissionPreset: 'ask',
    })) as { id: string }
    const before = adapter.last!

    await rpc('agents.updateSettings', { sessionId: s.id, verbosity: 'low' })

    expect(before.disposed).toBe(true)
    expect(adapter.last).not.toBe(before)
    expect(adapter.lastOpts?.verbosity).toBe('low')
    expect(mgr.table.listSessions().find((x) => x.id === s.id)!.verbosity).toBe('low')
    expect(mgr.table.isLive(s.id)).toBe(true)
  })

  it('every setting the call carries reaches the session', async () => {
    const p = await addProject()
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: tmpdir(), tool: 'claude', permissionPreset: 'ask' })) as { id: string }
    const change = { model: 'opus', effort: 'high', verbosity: 'low', serviceTier: 'priority', permissionPreset: 'auto' }
    const settings = Object.keys(RpcMethods['agents.updateSettings'].params.shape).filter((k) => !['sessionId', 'by', 'bySession'].includes(k))
    expect(Object.keys(change).sort()).toEqual(settings.sort())

    await rpc('agents.updateSettings', { sessionId: s.id, ...change })

    expect(mgr.table.listSessions().find((x) => x.id === s.id)).toMatchObject(change)
  })

  it('a swapped process is handed the goal the session had (knownGoal)', async () => {
    const p = await addProject()
    const s = (await rpc('agents.createSession', {
      projectId: p.id, cwd: tmpdir(), tool: 'claude', permissionPreset: 'ask',
    })) as { id: string }
    const goal = { objective: 'the file done.txt exists', status: 'active', iterations: 1 }
    adapter.last!.emitEvent({ type: 'goal', sessionId: s.id, goal })

    await rpc('agents.updateSettings', { sessionId: s.id, verbosity: 'low' })

    expect(adapter.lastOpts?.resumeExternalId).toBe('ext-1')
    expect(adapter.lastOpts?.knownGoal).toEqual(goal)
  })

  it('saving the same value again does not touch the process', async () => {
    const p = await addProject()
    const s = (await rpc('agents.createSession', {
      projectId: p.id, cwd: tmpdir(), tool: 'claude', permissionPreset: 'ask',
    })) as { id: string }
    const before = adapter.last!

    await rpc('agents.updateSettings', { sessionId: s.id, permissionPreset: 'ask' })

    expect(before.disposed).toBe(false)
    expect(adapter.last).toBe(before)
  })

  it('a sleeping session only has its metadata fixed (it launches with the new settings next time)', async () => {
    const p = await addProject()
    const s = (await rpc('agents.createSession', {
      projectId: p.id, cwd: tmpdir(), tool: 'claude', permissionPreset: 'ask',
    })) as { id: string }
    await mgr.processes.sleepSession(s.id)

    await rpc('agents.updateSettings', { sessionId: s.id, permissionPreset: 'auto' })
    expect(mgr.table.listSessions().find((x) => x.id === s.id)!.permissionPreset).toBe('auto')
    expect(mgr.table.isLive(s.id)).toBe(false)
  })
})

describe('settings drift is judged against the process, not the screen value', () => {
  it('when meta is already auto but the process is normal, reselecting the same value still swaps it', async () => {
    const p = await addProject()
    const s = (await rpc('agents.createSession', {
      projectId: p.id, cwd: tmpdir(), tool: 'claude', permissionPreset: 'ask',
    })) as { id: string }
    const before = adapter.last!

    mgr.table.writeSession(mgr.table.sessionOf(s.id), { permissionPreset: 'auto' })

    await rpc('agents.updateSettings', { sessionId: s.id, permissionPreset: 'auto' })

    expect(before.disposed).toBe(true)
    expect(adapter.last).not.toBe(before)
    expect(mgr.table.isLive(s.id)).toBe(true)
  })

  it('leaves it alone when the process and the screen value already match', async () => {
    const p = await addProject()
    const s = (await rpc('agents.createSession', {
      projectId: p.id, cwd: tmpdir(), tool: 'claude', permissionPreset: 'auto',
    })) as { id: string }
    const before = adapter.last!

    await rpc('agents.updateSettings', { sessionId: s.id, permissionPreset: 'auto' })

    expect(before.disposed).toBe(false)
    expect(adapter.last).toBe(before)
  })
})

describe('disposeAll runs to completion even if one fails', () => {
  it('skips the failing session and cleans up the rest', async () => {
    const p = await addProject()
    const s1 = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as { id: string }
    const h1 = adapter.handleOf(s1.id)!
    const s2 = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as { id: string }
    const h2 = adapter.handleOf(s2.id)!
    h1.dispose = async () => {
      throw new Error('This process refuses to die')
    }

    await expect(mgr.tenure.disposeAll()).resolves.toBeUndefined()
    expect(h2.disposed).toBe(true)
    expect(mgr.table.isLive(s1.id)).toBe(false)
    expect(mgr.table.isLive(s2.id)).toBe(false)
  })
})

describe('messaging a crashed session again revives it and sends', () => {
  it('when adapter_crashed arrives the handle is removed, and the next send goes to a new process', async () => {
    const p = await addProject()
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as { id: string }
    const dead = adapter.handleOf(s.id)!
    ;(dead as unknown as { emit: (e: NormalizedEvent) => void }).emit({
      type: 'error',
      sessionId: s.id,
      error: { code: 'adapter_crashed', message: 'process ended unexpectedly', retryable: true },
    })

    expect(mgr.table.isLive(s.id)).toBe(false)
    expect(dead.disposed).toBe(true)

    await rpc('agents.send', { sessionId: s.id, text: 'words after the crash' })
    const revived = adapter.handleOf(s.id)!
    expect(revived).not.toBe(dead)
    expect(revived.sent).toContain('words after the crash')
    expect(dead.sent).not.toContain('words after the crash')
  })

  it('conversation_locked from a live handle removes it too, so the session reads as dormant', async () => {
    const p = await addProject()
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as { id: string }
    const held = adapter.handleOf(s.id)!
    ;(held as unknown as { emit: (e: NormalizedEvent) => void }).emit({
      type: 'error',
      sessionId: s.id,
      error: { code: 'conversation_locked', message: 'This conversation is already open elsewhere', retryable: true },
    })

    expect(mgr.table.isLive(s.id)).toBe(false)
    expect(held.disposed).toBe(true)
  })
})

describe('while-alive facts are carried in the list', () => {
  const listed = async (id: string) =>
    ((await rpc('sessions.list', {})) as SessionInfo[]).find((x) => x.id === id)!

  it('an approval request is carried as pendingApproval, and cleared once resolved', async () => {
    const p = await addProject()
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as { id: string }
    void mgr.cards.hostCards.askHost(s.id, { kind: 'other', raw: 'May I?' }, undefined, { requestId: 'req-1' })
    let m = await listed(s.id)
    expect(m.state).toBe('idle')
    expect(m.pendingApproval).toEqual({
      requestId: 'req-1',
      detail: { kind: 'other', raw: 'May I?' },
    })

    mgr.inputs.respondApproval(s.id, 'req-1', 'allow')
    m = await listed(s.id)
    expect(m.pendingApproval).toBeNull()
  })

  it('activity, limit, usage, and context are carried too, and the limit clears on recovery', async () => {
    const p = await addProject()
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as { id: string }
    const h = adapter.handleOf(s.id)!
    const emit = (e: NormalizedEvent) => (h as unknown as { emit: (e: NormalizedEvent) => void }).emit(e)

    emit({ type: 'usage_update', sessionId: s.id, tokens: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheCreationTokens: 0 } })
    emit({ type: 'context_update', sessionId: s.id, used: 100, window: 1000, exactness: 'exact' })
    emit({ type: 'limit_reached', sessionId: s.id, resumeAt: '2026-08-19T12:00:00Z' })
    let m = await listed(s.id)
    expect(m.usage).toEqual({ inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheCreationTokens: 0 })
    expect(m.context).toEqual({ used: 100, window: 1000, exactness: 'exact' })
    expect(m.limit?.resumeAt).toBe('2026-08-19T12:00:00Z')

    h.emitEvent({ type: 'state_change', sessionId: s.id, state: 'working' })
    m = await listed(s.id)
    expect(m.limit).toBeNull()
  })

  it('keeps the approvals and questions an error did not withdraw: a background agent may wait for them (#3340)', async () => {
    const p = await addProject()
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as { id: string }
    const h = adapter.handleOf(s.id)!
    const emit = (e: NormalizedEvent) => (h as unknown as { emit: (e: NormalizedEvent) => void }).emit(e)

    void mgr.cards.hostCards.askHost(s.id, { kind: 'other', raw: 'May I?' }, undefined, { requestId: 'req-open' })
    emit({ type: 'question_request', sessionId: s.id, requestId: 'q-open', questions: [] })
    emit({ type: 'error', sessionId: s.id, error: { code: 'internal', message: 'boom', retryable: false } })

    const m = await listed(s.id)
    expect(m.state).toBe('error')
    expect(m.pendingApproval).toMatchObject({ requestId: 'req-open' })
    expect(m.pendingQuestions).toMatchObject([{ requestId: 'q-open' }])
  })
})

describe("deleting the tool's own original too (deleteExternal)", () => {
  class ExternallyDeletableAdapter extends FakeAdapter {
    deletedExternals: { externalId: string; cwd: string }[] = []
    failExternalDelete = false
    async deleteExternalConversation(externalId: string, cwd: string) {
      if (this.failExternalDelete) throw new Error('tool refused to delete')
      this.deletedExternals.push({ externalId, cwd })
    }
  }

  async function setupWith(a: FakeAdapter) {
    const adapters = new Map<ToolName, AgentAdapter>([['claude', a]])
    const m = testHost(store, adapters, (e) => events.push(e))
    const r = createRpcHandler(m, adapters)
    const p = (await trustedProject(r, tmpdir())) as { id: string; path: string }
    const s = (await r('agents.createSession', {
      projectId: p.id,
      cwd: p.path,
      tool: 'claude',
      permissionPreset: 'ask',
    })) as SessionInfo
    return { m, r, s }
  }

  it('the conversation file waits in the session archive and is deleted with the session, with its externalId and cwd', async () => {
    const a = new ExternallyDeletableAdapter()
    const { m, r, s } = await setupWith(a)
    await r('agents.deleteSession', { sessionId: s.id, deleteExternal: true })
    expect(a.deletedExternals).toEqual([])
    expect(m.table.listSessions().some((x) => x.id === s.id)).toBe(false)
    await r('trash.purge', { sessionId: s.id })
    expect(a.deletedExternals).toEqual([{ externalId: 'ext-1', cwd: tmpdir() }])
  })

  it('leaves the original untouched with no flag — the default is to keep it', async () => {
    const a = new ExternallyDeletableAdapter()
    const { r, s } = await setupWith(a)
    await r('agents.deleteSession', { sessionId: s.id })
    await r('trash.purge', { sessionId: s.id })
    expect(a.deletedExternals).toEqual([])
  })

  it('a conversation file the tool refuses to delete keeps the session in the session archive — "deleted" is never said over a live original', async () => {
    const a = new ExternallyDeletableAdapter()
    a.failExternalDelete = true
    const { m, r, s } = await setupWith(a)
    await r('agents.deleteSession', { sessionId: s.id, deleteExternal: true })
    await expect(m.archive.purgeSession(s.id)).rejects.toThrow(/refused/)
    expect(((await r('trash.list', {})) as { sessions: { id: string }[] }).sessions.map((x) => x.id)).toEqual([s.id])
    expect(store.messages.loadMessages(s.id, 10)).toBeDefined()
  })

  it('archives it, its file kept, when the adapter has no delete for it: the dialog never offered it (decision 43)', async () => {
    const { m, s } = await setupWith(new FakeAdapter())
    await m.archive.trash.trashSession(s.id, false, true)
    expect(m.table.listSessions().some((x) => x.id === s.id)).toBe(false)
    expect(store.trash.trashedSession(s.id)?.record.removeExternal).toBe(false)
  })

  it('is listed as going with the archived copy only while a tool here can delete it (decision 43)', async () => {
    const a = new ExternallyDeletableAdapter()
    const { m, r, s } = await setupWith(a)
    await m.archive.trash.trashSession(s.id, false, true)
    const listed = async () => ((await r('trash.list', {})) as { sessions: { id: string; conversationFile: string }[] }).sessions.find((x) => x.id === s.id)?.conversationFile
    expect(await listed()).toBe('remove')
    Object.assign(a, { deleteExternalConversation: undefined })
    expect(await listed()).toBe('keep')
  })

  it('a conversation pulled back from Past conversations meanwhile is not deleted with the archived copy', async () => {
    const a = new ExternallyDeletableAdapter()
    const { m, r, s } = await setupWith(a)
    await r('agents.deleteSession', { sessionId: s.id, deleteExternal: true })
    await r('agents.createSession', {
      projectId: s.projectId, cwd: tmpdir(), tool: 'claude', resumeExternalId: 'ext-1', permissionPreset: 'ask',
    })
    await m.archive.purgeSession(s.id)
    expect(a.deletedExternals).toEqual([])
  })
})
