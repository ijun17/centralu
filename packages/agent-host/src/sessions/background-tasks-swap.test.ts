import { tmpdir } from 'node:os'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AdapterCapabilities, BackgroundTask, NormalizedEvent, ToolName } from '@cc/protocol'
import { BackgroundEvents } from '../adapters/background-events.js'
import type { AgentAdapter, CreateSessionOpts, EventSink, ExternalSessionSummary, SessionHandle } from '../adapters/contract.js'
import { Store } from '../dev-services/store.js'
import { createRpcHandler } from '../rpc.js'
import { testHost } from '../test-host.js'
import { trustedProject } from './trusted-project.test-helpers.js'

class Handle implements SessionHandle {
  externalId: string | null = 'ext-1'
  disposed = false
  lastWords: NormalizedEvent[] = []
  constructor(
    readonly sessionId: string,
    readonly opts: CreateSessionOpts,
    readonly emit: EventSink,
  ) {
    if (opts.resumeExternalId) this.externalId = opts.resumeExternalId
  }
  send() {}
  respondApproval() {
    return true
  }
  interrupt() {}
  async dispose() {
    for (const e of this.lastWords) this.emit(e)
    this.disposed = true
  }
}

class Adapter implements AgentAdapter {
  readonly tool: ToolName = 'claude'
  descriptor = { name: 'claude', label: 'Claude Code', mark: 'C', install: 'x', login: 'x' }
  readonly capabilities: AdapterCapabilities = {
    approvals: true, contextUsage: 'exact', resume: true, autoTitle: true, attachments: [], verbosities: [], exclusiveWriter: false, backgroundTasks: true, sleep: true,
  }
  created: Handle[] = []
  fingerprint = 'v1'
  failCreate: Error | null = null
  async detect() {
    return { tool: this.tool, installed: true, loggedIn: true, detail: 'fake' }
  }
  async listExternalSessions(): Promise<ExternalSessionSummary[]> {
    return [{ externalId: 'ext-1', title: 'x', updatedAt: Date.now() }]
  }
  launchSettingsFingerprint() {
    return this.fingerprint
  }
  async createSession(opts: CreateSessionOpts, emit: EventSink) {
    if (this.failCreate) throw this.failCreate
    const h = new Handle(opts.sessionId, opts, emit)
    this.created.push(h)
    return h
  }
  get last() {
    return this.created.at(-1)!
  }
}

const shell: BackgroundTask = { id: 'dev', kind: 'shell', description: 'npm run dev', parentCallId: 'toolu_1', stopsWithTurn: false, stoppable: true, status: 'running' }
const notices = (id: string) =>
  events.flatMap((e) => (e.type === 'notice' && e.sessionId === id && e.label === 'restart' ? [e.text] : []))

let store: Store
let events: NormalizedEvent[]

beforeEach(() => {
  store = new Store()
  events = []
})

function host() {
  const claude = new Adapter()
  const adapters = new Map<ToolName, AgentAdapter>([['claude', claude]])
  const mgr = testHost(store, adapters, (e) => events.push(e), undefined, { worktreeRoot: tmpdir() })
  const session = (id: string) => mgr.table.listSessions().find((s) => s.id === id)!
  return { mgr, claude, session, rpc: createRpcHandler(mgr, adapters) }
}

async function sessionWithShell(a: ReturnType<typeof host>, withShell = true) {
  const p = (await trustedProject(a.rpc, tmpdir())) as { id: string }
  const s = (await a.rpc('agents.createSession', { projectId: p.id, cwd: tmpdir(), tool: 'claude', permissionPreset: 'ask' })) as { id: string }
  if (withShell) a.claude.last.emit({ type: 'background_tasks', sessionId: s.id, live: [shell] })
  return { id: s.id, old: a.claude.last }
}

describe('a restart held back by background work (#648)', () => {
  it('a deleted session takes its record with it', async () => {
    const a = host()
    const p = (await trustedProject(a.rpc, tmpdir())) as { id: string }
    const s = (await a.rpc('agents.createSession', { projectId: p.id, cwd: tmpdir(), tool: 'claude', permissionPreset: 'ask' })) as { id: string }
    a.claude.last.emit({ type: 'background_tasks', sessionId: s.id, live: [shell] })
    expect(store.settings.appSetting(`background_tasks:${s.id}`)).not.toBeNull()
    await a.mgr.archive.trash.trashSession(s.id)
    expect(store.settings.appSetting(`background_tasks:${s.id}`)).toBeNull()
  })

  it.each([
    ['tool definitions', 'instructions', (id: string) => store.settings.setAppSetting(`tool_prefix:${id}`, 'old-prefix')],
    ['launch settings', 'launch_settings', (_id: string, b: ReturnType<typeof host>) => void (b.claude.fingerprint = 'v2')],
  ] as const)('a %s refresh is a safety change: an idle session restarts at once, shell or not, and says what stopped', async (_what, cause, change) => {
    const b = host()
    const { id, old } = await sessionWithShell(b)
    change(id, b)
    const restart = vi.spyOn(b.mgr.processes, 'restartSession')

    await b.mgr.launches.refreshToolDefinitions()
    expect(old.disposed).toBe(true)
    expect(restart).toHaveBeenCalledWith(id, cause)
    expect(b.session(id).live).toBe(true)
    expect(notices(id)).toEqual([expect.stringContaining('npm run dev')])
  })

  it("leaves out a task's own stopped line when the restart's line named it, and keeps one it did not name (#2360)", async () => {
    const b = host()
    const { id, old } = await sessionWithShell(b)
    const watcher: BackgroundTask = { ...shell, id: 'watch', description: 'vitest --watch', parentCallId: 'toolu_2' }
    old.lastWords = new BackgroundEvents(id).event([], [shell, watcher].map((t) => ({ ...t, status: 'stopped' as const, summary: 'Ended with the session process' })))
    store.settings.setAppSetting(`tool_prefix:${id}`, 'old-prefix')

    await b.mgr.launches.refreshToolDefinitions()
    expect(old.disposed).toBe(true)
    expect(notices(id)).toEqual([expect.stringContaining('npm run dev')])
    const endings = events.flatMap((e) => (e.type === 'notice' && e.sessionId === id && e.label === 'background task' ? [e.text] : []))
    expect(endings).toEqual(['Background shell "vitest --watch" stopped: Ended with the session process'])
    expect(events).toContainEqual(expect.objectContaining({ type: 'background_tasks', sessionId: id, ended: [expect.objectContaining({ id: 'dev' }), expect.objectContaining({ id: 'watch' })] }))
  })

  it.each([
    ['a permission change', { permissionPreset: 'auto' as const }],
    ['a definitions change', 'definitions' as const],
    ['a launch-settings change', 'launch' as const],
  ])('%s made mid-turn applies at the end of the turn, while a shell runs', async (_what, settings) => {
    const b = host()
    const { id, old } = await sessionWithShell(b)
    old.emit({ type: 'state_change', sessionId: id, state: 'working' })
    const restart = vi.spyOn(b.mgr.processes, 'restartSession')
    if (typeof settings === 'object') expect((await b.mgr.sessionSettings.updateSettings(id, settings)).applied).toBe('after_turn')
    else {
      if (settings === 'definitions') store.settings.setAppSetting(`tool_prefix:${id}`, 'old-prefix')
      else b.claude.fingerprint = 'v2'
      await b.mgr.launches.refreshToolDefinitions()
    }
    expect(old.disposed).toBe(false)
    if (settings === 'launch') expect(restart).not.toHaveBeenCalled()

    old.emit({ type: 'turn_complete', sessionId: id })
    await vi.waitFor(() => expect(old.disposed).toBe(true))
    expect(b.claude.last).not.toBe(old)
    if (typeof settings === 'object') expect(b.claude.last.opts.permissionPreset).toBe('auto')
    if (settings === 'launch') expect(restart).toHaveBeenCalledWith(id, 'launch_settings')
    expect(notices(id)).toEqual([expect.stringContaining('npm run dev')])
  })

  it('a change that is not about safety (a model) waits for the shell, at most an hour', async () => {
    const b = host()
    const { id, old } = await sessionWithShell(b)
    old.emit({ type: 'state_change', sessionId: id, state: 'working' })
    expect((await b.mgr.sessionSettings.updateSettings(id, { model: 'opus' })).applied).toBe('after_turn')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      old.emit({ type: 'turn_complete', sessionId: id })
      await vi.advanceTimersByTimeAsync(0)
      expect(old.disposed).toBe(false)
      await vi.advanceTimersByTimeAsync(59 * 60_000)
      expect(old.disposed).toBe(false)
      await vi.advanceTimersByTimeAsync(60_000)
    } finally {
      vi.useRealTimers()
    }
    await vi.waitFor(() => expect(old.disposed).toBe(true))
    log.mockRestore()
    expect(b.claude.last.opts.model).toBe('opus')
    expect(notices(id)).toEqual([expect.stringContaining('npm run dev')])
  })

  it('the hour counts from when the wait began: a bound that runs out mid-turn applies at that turn\'s end', async () => {
    const b = host()
    const { id, old } = await sessionWithShell(b)
    old.emit({ type: 'state_change', sessionId: id, state: 'working' })
    await b.mgr.sessionSettings.updateSettings(id, { model: 'opus' })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      old.emit({ type: 'turn_complete', sessionId: id })
      await vi.advanceTimersByTimeAsync(50 * 60_000)
      old.emit({ type: 'state_change', sessionId: id, state: 'working' })
      await vi.advanceTimersByTimeAsync(20 * 60_000)
      expect(old.disposed).toBe(false)
      old.emit({ type: 'turn_complete', sessionId: id })
      await vi.advanceTimersByTimeAsync(0)
    } finally {
      vi.useRealTimers()
    }
    await vi.waitFor(() => expect(old.disposed).toBe(true))
    log.mockRestore()
    expect(b.claude.last.opts.model).toBe('opus')
  })

  it('a restart ends the wait: a later wait gets its own full hour', async () => {
    const b = host()
    const { id, old } = await sessionWithShell(b)
    old.emit({ type: 'state_change', sessionId: id, state: 'working' })
    await b.mgr.sessionSettings.updateSettings(id, { model: 'opus' })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      old.emit({ type: 'turn_complete', sessionId: id })
      await vi.advanceTimersByTimeAsync(30 * 60_000)
      await b.mgr.processes.restartSession(id)
      const next = b.claude.last
      expect(next).not.toBe(old)
      next.emit({ type: 'background_tasks', sessionId: id, live: [shell], snapshot: true })
      next.emit({ type: 'state_change', sessionId: id, state: 'working' })
      await b.mgr.sessionSettings.updateSettings(id, { model: 'sonnet' })
      await vi.advanceTimersByTimeAsync(10 * 60_000)
      next.emit({ type: 'turn_complete', sessionId: id })
      await vi.advanceTimersByTimeAsync(30 * 60_000)
      expect(next.disposed).toBe(false)
      expect(b.claude.last).toBe(next)
      await vi.advanceTimersByTimeAsync(30 * 60_000)
    } finally {
      vi.useRealTimers()
    }
    await vi.waitFor(() => expect(b.claude.last.opts.model).toBe('sonnet'))
    log.mockRestore()
  })

  it('a model change held for a shell applies as soon as the shell ends', async () => {
    const b = host()
    const { id, old } = await sessionWithShell(b)
    old.emit({ type: 'state_change', sessionId: id, state: 'working' })
    await b.mgr.sessionSettings.updateSettings(id, { model: 'opus' })
    old.emit({ type: 'turn_complete', sessionId: id })
    await new Promise((r) => setTimeout(r, 10))
    expect(old.disposed).toBe(false)

    old.emit({ type: 'background_tasks', sessionId: id, live: [], ended: [{ ...shell, status: 'completed' }] })
    await vi.waitFor(() => expect(old.disposed).toBe(true))
    expect(notices(id)).toEqual([])
  })
})

describe('a process dropped without a replacement (#648)', () => {
  it('a restart the host started that does not bring a process up tells every window the session is not live', async () => {
    const b = host()
    const { id, old } = await sessionWithShell(b, false)
    expect(b.session(id).live).toBe(true)
    events.length = 0

    b.claude.failCreate = new Error('claude did not start')
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const r = await b.mgr.processes.restartSession(id, 'instructions')
    log.mockRestore()
    expect(r.resumed).toBe(false)
    expect(old.disposed).toBe(true)
    expect(b.session(id).live).toBe(false)
    expect(events).toContainEqual({ type: 'session_live', sessionId: id, live: false, reason: 'restart_failed' })

    b.claude.failCreate = null
    expect((await b.mgr.processes.resumeSession(id)).resumed).toBe(true)
    expect(events.at(-2)).toEqual({ type: 'session_live', sessionId: id, live: true })
  })

  it('a restart that finds no process to drop says nothing: the windows already show it asleep', async () => {
    const a = host()
    const { id } = await sessionWithShell(a, false)
    await a.mgr.tenure.disposeAll()
    const b = host()
    events.length = 0
    b.claude.failCreate = new Error('claude did not start')
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect((await b.mgr.processes.restartSession(id)).resumed).toBe(false)
    log.mockRestore()
    expect(events.filter((e) => e.type === 'session_live')).toEqual([])
  })

  it('a process that dies tells every window too', async () => {
    const a = host()
    const p = (await trustedProject(a.rpc, tmpdir())) as { id: string }
    const s = (await a.rpc('agents.createSession', { projectId: p.id, cwd: tmpdir(), tool: 'claude', permissionPreset: 'ask' })) as { id: string }
    events.length = 0
    a.claude.last.emit({ type: 'error', sessionId: s.id, error: { code: 'adapter_crashed', message: 'claude process ended unexpectedly', retryable: true } })
    expect(a.session(s.id).live).toBe(false)
    expect(events.map((e) => e.type)).toEqual(['session_live', 'error'])
    expect(events[0]).toEqual({ type: 'session_live', sessionId: s.id, live: false, reason: 'crashed' })
  })
})
