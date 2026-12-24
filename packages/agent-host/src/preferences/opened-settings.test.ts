import { tmpdir } from 'node:os'
import { beforeEach, describe, expect, it } from 'vitest'
import type { NormalizedEvent, ToolName } from '@cc/protocol'
import type { AgentAdapter, CreateSessionOpts, EventSink, SessionHandle } from '../adapters/contract.js'
import { createRpcHandler } from '../rpc.js'
import { Store } from '../dev-services/store.js'
import { FakeAdapter } from '../sessions/manager.test-helpers.js'
import { trustedProject } from '../sessions/trusted-project.test-helpers.js'
import { testHost, type TestHost } from '../test-host.js'
import { adoptOpenedSettings } from './opened-settings.js'

const handleOf = (opened: { model: string | null; effort: string | null } | null) => ({ takeOpenedSettings: () => opened })

describe('adoptOpenedSettings', () => {
  it('leaves a model and an effort on the default alone unless the conversation was taken over from elsewhere', () => {
    const started = { model: null as string | null, effort: null as string | null }
    expect(adoptOpenedSettings(handleOf({ model: 'gpt-5.6-luna', effort: 'medium' }), started, { ...started }, false)).toEqual({})

    const imported = { model: null as string | null, effort: null as string | null }
    expect(adoptOpenedSettings(handleOf({ model: 'gpt-5.5', effort: 'medium' }), imported, { ...imported }, true)).toEqual({ model: 'gpt-5.5', effort: 'medium' })
  })

  it('takes what the conversation runs into the record and into what the process runs', () => {
    const record = { model: 'gpt-5.6-terra', effort: null as string | null }
    const launched = { ...record }
    expect(adoptOpenedSettings(handleOf({ model: 'gpt-5.5', effort: 'medium' }), record, launched, true)).toEqual({ model: 'gpt-5.5', effort: 'medium' })
    expect(launched).toEqual({ model: 'gpt-5.5', effort: 'medium' })
  })

  it("keeps a value the person chose while the process came up, and counts what runs as launched so the restart applies theirs", () => {
    const launched = { model: 'gpt-5.6-terra', effort: 'high' as string | null }
    const record = { model: 'gpt-5.4', effort: 'high' as string | null }
    expect(adoptOpenedSettings(handleOf({ model: 'gpt-5.5', effort: 'high' }), record, launched, false)).toEqual({})
    expect(launched.model).toBe('gpt-5.5')
  })

  it('does nothing for a conversation that runs what it was asked, or a tool that does not say', () => {
    const record = { model: 'a', effort: null as string | null }
    expect(adoptOpenedSettings(handleOf(null), record, { ...record }, true)).toEqual({})
    expect(adoptOpenedSettings({}, record, { ...record }, true)).toEqual({})
    expect(adoptOpenedSettings(handleOf({ model: 'a', effort: null }), record, { ...record }, true)).toEqual({})
  })
})

class OpeningAdapter extends FakeAdapter {
  opened: { model: string | null; effort: string | null } | null = { model: 'gpt-5.5', effort: 'medium' }
  override async createSession(opts: CreateSessionOpts, emit: EventSink) {
    const handle = await super.createSession(opts, emit)
    ;(handle as SessionHandle).takeOpenedSettings = () => {
      const o = this.opened
      this.opened = null
      return o
    }
    return handle
  }
}

describe('a session whose conversation runs another model than the record', () => {
  let adapter: OpeningAdapter
  let mgr: TestHost
  let events: NormalizedEvent[]
  let rpc: ReturnType<typeof createRpcHandler>
  beforeEach(() => {
    adapter = new OpeningAdapter()
    events = []
    const adapters = new Map<ToolName, AgentAdapter>([['claude', adapter]])
    mgr = testHost(new Store(), adapters, (e) => events.push(e))
    rpc = createRpcHandler(mgr, adapters)
  })
  const runsAsRecorded = (id: string) => {
    const row = mgr.table.listSessions().find((x) => x.id === id)
    expect(row).toBeDefined()
    expect(mgr.processes.running.get(id)).toMatchObject({ model: row?.model, effort: row?.effort })
  }
  const addProject = () => trustedProject(rpc, tmpdir())

  it('an imported one is recorded with the model that runs, saved and announced', async () => {
    const p = await addProject()
    const s = (await rpc('agents.createSession', {
      projectId: p.id, cwd: tmpdir(), tool: 'claude', model: 'gpt-5.6-terra', resumeExternalId: 'ext-1', importHistory: true,
    })) as { id: string; model: string | null; effort: string | null }
    expect(s).toMatchObject({ model: 'gpt-5.5', effort: 'medium' })
    const listed = mgr.table.listSessions().find((x) => x.id === s.id)
    expect(listed).toMatchObject({ model: 'gpt-5.5', effort: 'medium' })
    runsAsRecorded(s.id)
  })

  it('an imported one set to the default stays on it through a restart and a wake', async () => {
    const p = await addProject()
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: tmpdir(), tool: 'claude', resumeExternalId: 'ext-1', importHistory: true })) as { id: string }
    const model = () => mgr.table.listSessions().find((x) => x.id === s.id)?.model
    expect(model()).toBe('gpt-5.5')
    const opensAgain = () => (adapter.opened = { model: 'gpt-5.5', effort: 'medium' })

    opensAgain()
    await rpc('agents.updateSettings', { sessionId: s.id, model: null, effort: null })
    expect([model(), adapter.opened]).toEqual([null, null])
    expect(await mgr.processes.sleepSession(s.id)).toBe(true)
    opensAgain()
    await mgr.processes.resumeSession(s.id)

    expect([model(), adapter.opened]).toEqual([null, null])
  })

  it('a session started here on the default stays on it: the answer is a concrete value from Codex, not a choice', async () => {
    const p = await addProject()
    adapter.opened = null
    Object.assign(adapter.capabilities, { backgroundTasks: true })
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: tmpdir(), tool: 'claude' })) as { id: string }
    expect(await mgr.processes.sleepSession(s.id)).toBe(true)
    adapter.opened = { model: 'gpt-5.6-luna', effort: 'medium' }
    events.length = 0

    await mgr.processes.resumeSession(s.id)

    expect(mgr.table.listSessions().find((x) => x.id === s.id)).toMatchObject({ model: null, effort: null })
    expect(events.filter((e) => e.type === 'settings_changed')).toEqual([])
  })

  it('a woken one is recorded with it too, and the restart check compares with what runs', async () => {
    const p = await addProject()
    adapter.opened = null
    Object.assign(adapter.capabilities, { backgroundTasks: true })
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: tmpdir(), tool: 'claude', model: 'gpt-5.6-terra' })) as { id: string }
    expect(await mgr.processes.sleepSession(s.id)).toBe(true)
    adapter.opened = { model: 'gpt-5.5', effort: null }
    events.length = 0
    const running = mgr.processes.running
    const registered: (string | null)[] = []
    const set = running.set.bind(running)
    running.set = (id, launched) => (registered.push(launched.model), set(id, launched))

    await mgr.processes.resumeSession(s.id)

    expect(registered).toEqual(['gpt-5.5'])

    expect(mgr.table.listSessions().find((x) => x.id === s.id)?.model).toBe('gpt-5.5')
    expect(events).toContainEqual(expect.objectContaining({ type: 'settings_changed', sessionId: s.id, model: 'gpt-5.5', by: 'tool' }))
    runsAsRecorded(s.id)
  })
})
