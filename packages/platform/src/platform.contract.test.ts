import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, posix, win32 } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocket } from 'ws'
import { HostServer } from '../../agent-host/src/transport/server.js'
import { testHost } from '../../agent-host/src/test-host.js'
import { Store } from '../../agent-host/src/dev-services/store.js'
import { METHOD_RIGHTS, createRpcHandler } from '../../agent-host/src/rpc.js'
import { isolatedUpdateService } from '../../agent-host/src/updates/updates.test-helpers.js'
import { AgentVersionService } from '../../agent-host/src/updates/agent-versions.js'
import { MailPerson } from '../../agent-host/src/mail/person.js'
import { hostMail, mailSessionsOf } from '../../agent-host/src/mail/host-mail.js'
import { MAIL_TEXTS } from '../../agent-host/src/tools/mail-texts.js'
import { ThemeFiles } from '../../agent-host/src/preferences/themes.js'
import { ViewHost } from '../../agent-host/src/miniapps/views/view-host.js'
import { OriginPorts } from '../../agent-host/src/miniapps/views/origin-ports.js'
import { Miniapps } from '../../agent-host/src/miniapps/runtime/runtime.js'
import { PROJECT_MINIAPPS, plantMiniapp } from '../../agent-host/src/miniapps/runtime/test-helpers.js'
import { runtimeViewSource } from '../../agent-host/src/miniapps/views/miniapp-view-source.js'
import { onMiniappListChanged } from '../../agent-host/src/miniapps/rpc/miniapp-list-events.js'
import { broadcastMiniappChanges } from '../../agent-host/src/miniapps/rpc/miniapp-change-events.js'
import { storeRunLedger } from '../../agent-host/src/miniapps/miniapp-run-ledger.js'
import type { AgentAdapter, CreateSessionOpts, EventSink, SessionHandle } from '../../agent-host/src/adapters/contract.js'
import type { ApprovalDecision, NormalizedEvent, ToolName } from '@cc/protocol'
import { APP_VERSION, DEFAULT_NOTIFY_POLICY, DEFAULT_UI_PREFERENCES as UI_DEFAULTS, REGISTRY_UNREACHABLE, SESSION_NAME_HIDDEN, agentDepthOf } from '@cc/protocol'

const DEFAULT_UI_PREFERENCES = { ...UI_DEFAULTS, notifyPolicy: DEFAULT_NOTIFY_POLICY }
import type { Platform } from './ports/index.js'
import { createMockPlatform } from './mock/index.js'
import { trustedProject } from './mock/trusted-project.test-helpers.js'
import { createWebPlatform } from './web/index.js'
import { createTauriPlatform } from './tauri/index.js'

vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: Record<string, unknown>) => fakeShell(cmd, args) }))
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }))
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({}) }))
vi.mock('@tauri-apps/plugin-notification', () => ({ isPermissionGranted: async () => true, requestPermission: async () => 'granted', sendNotification: () => {} }))
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: async () => null }))

let shellHost: { port: number; token: string } | null = null

function rustRejects(reason: string): never {
  const plain: unknown = reason
  throw plain
}

async function fakeShell(cmd: string, args?: Record<string, unknown>): Promise<unknown> {
  switch (cmd) {
    case 'host_info':
      return shellHost
    case 'host_error':
      return null
    case 'host_build':
      return { mode: 'direct' }
    case 'window_controls_inset':
      return 0
    case 'shortcut_keys':
      return { mod: '⌘', alt: '⌥', join: '' }
    case 'file_manager_name':
      return 'Finder'
    case 'trash_path':
      rmSync(String(args?.path), { recursive: true })
      return null
    case 'reveal_path':
      if (!existsSync(String(args?.path))) rustRejects(`${String(args?.path)} does not exist`)
      return null
    default:
      return rustRejects(`the fake shell has no command ${cmd}`)
  }
}

class EchoHandle implements SessionHandle {
  externalId = 'ext-1'
  constructor(readonly sessionId: string, private emit: EventSink) {}
  send(text: string) {
    this.emit({ type: 'message_delta', sessionId: this.sessionId, role: 'assistant', text: `echo:${text}` })
    this.emit({ type: 'turn_complete', sessionId: this.sessionId })
  }
  private readonly answered = new Set<string>()
  respondApproval(requestId: string, decision: ApprovalDecision): boolean {
    if (this.answered.has(requestId)) return false
    this.answered.add(requestId)
    this.emit({ type: 'approval_resolved', sessionId: this.sessionId, requestId, decision })
    return true
  }
  interrupt() {}
  async dispose() {}
}
class EchoAdapter implements AgentAdapter {
  readonly sinks = new Map<string, EventSink>()
  readonly tool: ToolName = 'claude'
  readonly descriptor = { name: 'claude', label: 'Claude Code', mark: 'C', install: 'npm i -g x', login: 'x login' }
  readonly capabilities = { approvals: true, contextUsage: 'exact' as const, resume: true, autoTitle: true, attachments: ['image' as const], verbosities: [], exclusiveWriter: false, backgroundTasks: false }
  async detect() { return { tool: this.tool, installed: true, loggedIn: true, detail: 'echo' } }
  async createSession(opts: CreateSessionOpts, emit: EventSink) {
    this.sinks.set(opts.sessionId, emit)
    return new EchoHandle(opts.sessionId, emit)
  }
}

type Harness = {
  platform: Platform
  cleanup: () => Promise<void>
  offerUpdate: (version: string) => void
  makeDir: (root: string, rel: string) => void
  outsideThemeFile: (name: string, text: string) => string
  agentSays: (events: NormalizedEvent[]) => void
}

const makeWeb = () =>
  makeOnRealHost(async (port, token) =>
    createWebPlatform({
      hostUrl: `ws://127.0.0.1:${port}`,
      token,
      WebSocketImpl: WebSocket as unknown as typeof globalThis.WebSocket,
    }),
  )

const makeTauri = () =>
  makeOnRealHost(async (port, token) => {
    shellHost = { port, token }
    try {
      return await createTauriPlatform()
    } finally {
      shellHost = null
    }
  })

async function makeOnRealHost(connect: (port: number, token: string) => Promise<Platform>): Promise<Harness> {
  const store = new Store()
  const echo = new EchoAdapter()
  const adapters = new Map<ToolName, AgentAdapter>([['claude', echo]])
  const mgr = testHost(store, adapters, (e) => server.broadcast(e))
  let registryVersion: string | null = null
  const updates = isolatedUpdateService((status) => server.broadcast({ type: 'update_status', status }), {
    fetchLatest: async () =>
      registryVersion === null
        ? { ok: false as const, reason: REGISTRY_UNREACHABLE }
        : { ok: true as const, version: registryVersion },
  })
  const themesRoot = mkdtempSync(join(tmpdir(), 'cc-contract-themes-'))
  const themes = new ThemeFiles(join(themesRoot, 'themes'), () => server.broadcast({ type: 'themes_changed' }))
  await themes.start()
  const agentVersions = new AgentVersionService({
    tools: () => [],
    sessions: mgr.table,
    processes: mgr.processes,
    notes: mgr.sessionSettings,
    publish: (status) => server.broadcast({ type: 'agent_versions', status }),
  })
  const hostMailbox = hostMail(store, mailSessionsOf(mgr), { hostId: 'hub-contract', texts: MAIL_TEXTS })
  const mail = new MailPerson(hostMailbox.mailbox, store.mailbox, { session: () => undefined })
  const server = new HostServer({
    rights: METHOD_RIGHTS,
    port: 0,
    token: 'contract',
    onRpc: createRpcHandler(mgr, adapters, { updates, themes, agentVersions, mailPerson: mail }),
  })
  const port = await server.listen()
  const platform = await connect(port, 'contract')
  await waitFor(() => platform.sessions.list().then(() => true).catch(() => false))
  return {
    platform,
    offerUpdate: (version) => {
      registryVersion = version
    },
    makeDir: (root, rel) => mkdirSync(join(root, rel), { recursive: true }),
    agentSays: (events) => {
      for (const e of events) echo.sinks.get(e.sessionId!)!(e)
    },
    outsideThemeFile: (name, text) => {
      const path = join(themesRoot, name)
      writeFileSync(path, text)
      return path
    },
    cleanup: async () => {
      await platform.dispose()
      await mgr.tenure.disposeAll()
      await server.close()
      themes.close()
      store.close()
      rmSync(themesRoot, { recursive: true, force: true })
    },
  }
}

async function makeMock(): Promise<Harness> {
  const platform = createMockPlatform()
  return {
    platform,
    offerUpdate: (version) => {
      platform.registryVersion = version
    },
    makeDir: (_root, rel) => {
      const cut = rel.lastIndexOf('/')
      const parent = cut < 0 ? '' : rel.slice(0, cut)
      platform.fsState.entries[parent] = [
        ...(platform.fsState.entries[parent] ?? []),
        { name: rel.slice(cut + 1), path: rel, isDir: true, ignored: false },
      ]
      platform.fsState.entries[rel] ??= []
    },
    outsideThemeFile: (name, text) => {
      const path = `/elsewhere/${name}`
      platform.themeImportSources.set(path, text)
      return path
    },
    agentSays: (events) => {
      for (const e of events) platform.emit(e)
    },
    cleanup: async () => platform.dispose(),
  }
}

async function waitFor(pred: () => boolean | Promise<boolean>, ms = 3000): Promise<void> {
  const t0 = Date.now()
  for (;;) {
    if (await pred()) return
    if (Date.now() - t0 > ms) throw new Error('timeout')
    await new Promise((r) => setTimeout(r, 20))
  }
}

describe.each([
  ['mock', makeMock],
  ['web(+real host)', makeWeb],
  ['tauri(+fake shell, real host)', makeTauri],
])('Platform contract: %s', (_name, make) => {
  let h: Harness
  let events: NormalizedEvent[]

  beforeEach(async () => {
    h = await make()
    events = []
    h.platform.events.subscribe((e) => events.push(e))
  })
  afterEach(async () => h.cleanup())

  const aProject = () => trustedProject(h.platform.projects, tmpdir())

  it('registers a project and it shows up in the list', async () => {
    const p = await aProject()
    expect(p.path).toBe(tmpdir())
    const list = await h.platform.projects.list()
    expect(list.some((x) => x.id === p.id)).toBe(true)
  })

  it('re-registering the same path does not create a duplicate', async () => {
    await aProject()
    const before = (await h.platform.projects.list()).length
    await aProject()
    expect((await h.platform.projects.list()).length).toBe(before)
  })

  it('a shell command registered on a project comes back with the list (#44, label 2026-09-06)', async () => {
    const p = await aProject()
    const saved = await h.platform.projects.setCommands({ projectId: p.id, commands: [
      { command: 'pnpm test', label: '  test  ' },
      { command: '   ' },
      { command: 'pnpm lint', label: '' },
    ] })
    expect(saved).toEqual([{ command: 'pnpm test', label: 'test' }, { command: 'pnpm lint' }])
    const found = (await h.platform.projects.list()).find((x) => x.id === p.id)
    expect(found?.commands).toEqual([{ command: 'pnpm test', label: 'test' }, { command: 'pnpm lint' }])

    await h.platform.projects.setCommands({ projectId: p.id, commands: [{ command: 'pnpm lint' }] })
    expect((await h.platform.projects.list()).find((x) => x.id === p.id)?.commands).toEqual([
      { command: 'pnpm lint' },
    ])
  })

  it('creating a session shows up in the list', async () => {
    const p = await aProject()
    const s = await h.platform.agents.createSession({ projectId: p.id, cwd: p.path, tool: 'claude', permissionPreset: 'ask' })
    expect(s.id).toBeTruthy()
    const list = await h.platform.sessions.list()
    expect(list.some((x) => x.id === s.id)).toBe(true)
  })

  it('sending delivers an event to subscribers', async () => {
    const p = await aProject()
    const s = await h.platform.agents.createSession({ projectId: p.id, cwd: p.path, tool: 'claude', permissionPreset: 'ask' })
    events.length = 0
    await h.platform.agents.send({ sessionId: s.id, text: 'hi' })
    await waitFor(() => events.length > 0)
    expect(events.some((e) => e.sessionId === s.id)).toBe(true)
  })

  it('the first message becomes the session name', async () => {
    const p = await aProject()
    const s = await h.platform.agents.createSession({ projectId: p.id, cwd: p.path, tool: 'claude', permissionPreset: 'ask' })
    await h.platform.agents.send({ sessionId: s.id, text: 'refactor auth please' })
    await waitFor(async () => (await h.platform.sessions.list()).find((x) => x.id === s.id)?.name === 'refactor auth please')
  })

  it('after a rename, the automatic name does not overwrite it', async () => {
    const p = await aProject()
    const s = await h.platform.agents.createSession({ projectId: p.id, cwd: p.path, tool: 'claude', permissionPreset: 'ask' })
    await h.platform.sessions.rename({ sessionId: s.id, name: 'my session' })
    await h.platform.agents.send({ sessionId: s.id, text: 'a different prompt' })
    const found = (await h.platform.sessions.list()).find((x) => x.id === s.id)
    expect(found?.name).toBe('my session')
  })

  it('archiving a session nobody waits for loses nothing', async () => {
    const p = await aProject()
    const s = await h.platform.agents.createSession({ projectId: p.id, cwd: p.path, tool: 'claude', permissionPreset: 'ask' })
    expect((await h.platform.agents.archiveLosses({ sessionId: s.id })).asks).toEqual([])
  })

  it('markRead does not move backward', async () => {
    const p = await aProject()
    const s = await h.platform.agents.createSession({ projectId: p.id, cwd: p.path, tool: 'claude', permissionPreset: 'ask' })
    await h.platform.sessions.markRead({ sessionId: s.id, seq: 10 })
    await h.platform.sessions.markRead({ sessionId: s.id, seq: 3 })
    const found = (await h.platform.sessions.list()).find((x) => x.id === s.id)
    expect(found?.lastReadSeq).toBe(10)
  })

  it('tells every window of a read, by reading or by Done, only when it goes further', async () => {
    const p = await aProject()
    const s = await h.platform.agents.createSession({ projectId: p.id, cwd: p.path, tool: 'claude', permissionPreset: 'ask' })
    await h.platform.sessions.markRead({ sessionId: s.id, seq: 10 })
    await h.platform.sessions.markRead({ sessionId: s.id, seq: 10 })
    await h.platform.sessions.markRead({ sessionId: s.id, seq: 3 })
    await h.platform.sessions.clearError({ sessionId: s.id, seq: 12 })
    const read = (lastReadSeq: number) => ({ type: 'session_read', sessionId: s.id, lastReadSeq })
    await waitFor(() => events.filter((e) => e.type === 'session_read').length === 2)
    expect(events.filter((e) => e.type === 'session_read')).toEqual([read(10), read(12)])
  })

  it('saves a message and reads it back', async () => {
    const p = await aProject()
    const s = await h.platform.agents.createSession({ projectId: p.id, cwd: p.path, tool: 'claude', permissionPreset: 'ask' })
    await h.platform.agents.send({ sessionId: s.id, text: 'a message to record' })
    await waitFor(async () => (await h.platform.messages.load({ sessionId: s.id })).length > 0)
    const msgs = await h.platform.messages.load({ sessionId: s.id })
    expect(msgs[0]!.role).toBe('user')
  })

  it('keeps one row per message and the marker row of an error, as the host stores them', async () => {
    const p = await aProject()
    const s = await h.platform.agents.createSession({ projectId: p.id, cwd: p.path, tool: 'claude', permissionPreset: 'ask' })
    events.length = 0
    h.agentSays([
      { type: 'state_change', sessionId: s.id, state: 'working' },
      { type: 'message_delta', sessionId: s.id, role: 'assistant', messageId: 'm1', text: 'Polling it ' },
      { type: 'message_delta', sessionId: s.id, role: 'assistant', messageId: 'm1', text: 'now.' },
      { type: 'message_delta', sessionId: s.id, role: 'assistant', messageId: 'm2', text: 'It is still running.' },
      { type: 'message_delta', sessionId: s.id, role: 'assistant', text: ' Waiting.' },
      { type: 'error', sessionId: s.id, error: { code: 'internal', message: 'boom', retryable: false } },
    ])
    await waitFor(() => events.some((e) => e.type === 'error' && e.sessionId === s.id))
    const rows = (await h.platform.messages.load({ sessionId: s.id })).map((m) => {
      const payload = m.payload as { text?: string; type?: string }
      return [m.seq, m.role, m.kind, payload.text ?? payload.type]
    })
    expect(rows).toEqual([
      [1, 'assistant', 'text', 'Polling it now.'],
      [2, 'assistant', 'text', 'It is still running. Waiting.'],
      [3, 'system', 'marker', 'error'],
    ])
    expect((events.find((e) => e.type === 'error' && e.sessionId === s.id) as { seq?: number } | undefined)?.seq).toBe(3)
  })

  it('text, an image, then text are three rows in that order', async () => {
    const p = await aProject()
    const s = await h.platform.agents.createSession({ projectId: p.id, cwd: p.path, tool: 'claude', permissionPreset: 'ask' })
    events.length = 0
    h.agentSays([
      { type: 'state_change', sessionId: s.id, state: 'working' },
      { type: 'message_delta', sessionId: s.id, role: 'assistant', text: 'Here is the chart: ' },
      { type: 'message_image', sessionId: s.id, mime: 'image/png', data: '', path: '/tmp/chart.png' },
      { type: 'message_delta', sessionId: s.id, role: 'assistant', text: 'and that is all.' },
      { type: 'turn_complete', sessionId: s.id },
    ])
    await waitFor(() => events.some((e) => e.type === 'turn_complete' && e.sessionId === s.id))
    const rows = (await h.platform.messages.load({ sessionId: s.id })).map((m) => {
      const payload = m.payload as { text?: string; path?: string }
      return [m.seq, m.kind, payload.text ?? payload.path]
    })
    expect(rows).toEqual([
      [1, 'text', 'Here is the chart: '],
      [2, 'image', '/tmp/chart.png'],
      [3, 'text', 'and that is all.'],
    ])
  })

  it('text, an image with its bytes, then text are three rows in that order, and the image row ends up with its picture', async () => {
    const p = await aProject()
    const s = await h.platform.agents.createSession({ projectId: p.id, cwd: p.path, tool: 'claude', permissionPreset: 'ask' })
    events.length = 0
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
    h.agentSays([
      { type: 'state_change', sessionId: s.id, state: 'working' },
      { type: 'message_delta', sessionId: s.id, role: 'assistant', text: 'Before. ' },
      { type: 'message_image', sessionId: s.id, mime: 'image/png', data: png },
      { type: 'message_delta', sessionId: s.id, role: 'assistant', text: 'After.' },
      { type: 'turn_complete', sessionId: s.id },
    ])
    await waitFor(() => events.some((e) => e.type === 'turn_complete' && e.sessionId === s.id))
    await waitFor(async () => {
      const image = (await h.platform.messages.load({ sessionId: s.id })).find((m) => m.kind === 'image')
      const payload = image?.payload as { path?: string; data?: string } | undefined
      return !!(payload?.path || payload?.data)
    })
    const rows = (await h.platform.messages.load({ sessionId: s.id })).map((m) => [m.seq, m.kind, (m.payload as { text?: string }).text])
    expect(rows).toEqual([
      [1, 'text', 'Before. '],
      [2, 'image', undefined],
      [3, 'text', 'After.'],
    ])
  })

  it('a deleted session goes to the session archive, reads, comes back, and is deleted for good only from there', async () => {
    const p = await aProject()
    const s = await h.platform.agents.createSession({ projectId: p.id, cwd: p.path, tool: 'claude', permissionPreset: 'ask' })
    await h.platform.agents.send({ sessionId: s.id, text: 'kept in the session archive' })
    await waitFor(async () => (await h.platform.messages.load({ sessionId: s.id })).length > 0)
    const said = (await h.platform.messages.load({ sessionId: s.id })).map((m) => [m.seq, m.role, m.payload])

    await expect(h.platform.agents.deleteSession({ sessionId: s.id })).rejects.toThrow(/starred/)
    await h.platform.sessions.setStarred({ sessionId: s.id, starred: false })
    await h.platform.agents.deleteSession({ sessionId: s.id })
    await waitFor(() => events.some((e) => e.type === 'session_deleted' && e.sessionId === s.id))
    expect((await h.platform.sessions.list()).some((x) => x.id === s.id)).toBe(false)
    const listed = await h.platform.trash.list()
    const row = listed.sessions.find((x) => x.id === s.id)
    expect(row).toMatchObject({ project: { id: p.id, exists: true }, worktree: null })
    expect(row!.conversationFile).not.toBe('remove')
    expect(row!.messages).toBe(said.length)
    expect(listed.bytes).toBeGreaterThan(0)
    expect((await h.platform.trash.read({ sessionId: s.id })).map((m) => [m.seq, m.role, m.payload])).toEqual(said)

    await h.platform.trash.purge({ sessionId: s.id })
    expect((await h.platform.trash.list()).sessions.some((x) => x.id === s.id)).toBe(false)
    await expect(h.platform.trash.read({ sessionId: s.id })).rejects.toThrow(/Not in the session archive/)
  })

  it('the mailbox is empty on a fresh host, and a mail that is not there is refused', async () => {
    expect(await h.platform.mail.inbox()).toEqual({ waiting: [], feed: [], older: false })
    const missing = 'hub-contract.m_01ARZ3NDEKTSV4RRFFQ69G5FAV'
    await expect(h.platform.mail.read({ id: missing })).rejects.toMatchObject({ code: 'refused' })
    await expect(h.platform.mail.answer({ id: missing, text: 'hello' })).rejects.toMatchObject({ code: 'refused' })
    await expect(h.platform.mail.done({ id: missing })).rejects.toMatchObject({ code: 'refused' })
  })

  it('the session archive lists its app-agent run records, and one that is not there reads and deletes as gone', async () => {
    const listed = await h.platform.trash.list()
    expect(listed.runs).toEqual([])
    await expect(h.platform.trash.readRun({ runId: 'run_missing' })).rejects.toThrow(/Not in the session archive/)
    expect(await h.platform.trash.purgeRuns({ runIds: ['run_missing'] })).toEqual({ purged: 0 })
  })

  it("a session's subagent steps go to the session archive and back while the session stays", async () => {
    const p = await aProject()
    const s = await h.platform.agents.createSession({ projectId: p.id, cwd: p.path, tool: 'claude', permissionPreset: 'ask' })
    const step = (text: string) => ({ type: 'subagent_event' as const, sessionId: s.id, parentCallId: 'toolu_a', step: { type: 'message_delta' as const, sessionId: s.id, role: 'assistant' as const, text } })
    events.length = 0
    h.agentSays([step('first'), step('second'), { type: 'turn_complete', sessionId: s.id }])
    await waitFor(() => events.some((e) => e.type === 'turn_complete' && e.sessionId === s.id))
    const usage = await h.platform.subagents.usage()
    const held = usage.sessions.find((x) => x.sessionId === s.id)
    expect(held).toMatchObject({ name: s.name, project: { id: p.id }, runs: 1, steps: 2 })
    expect(held!.bytes).toBeGreaterThan(0)

    expect(await h.platform.subagents.trash({ sessionId: s.id })).toEqual({ steps: 2, bytes: held!.bytes })
    expect(await h.platform.messages.subagent({ sessionId: s.id, parentCallId: 'toolu_a' })).toEqual([])
    expect(await h.platform.messages.subagentTrashed({ sessionId: s.id, parentCallId: 'toolu_a' })).toEqual({ steps: 2 })
    expect((await h.platform.sessions.list()).some((x) => x.id === s.id)).toBe(true)
    const listed = await h.platform.trash.list()
    expect(listed.subagentSteps).toEqual([{ ...held, deletedAt: expect.any(Number) }])
    expect(listed.bytes).toBe(held!.bytes)

    await h.platform.trash.restoreSubagentSteps({ sessionId: s.id })
    expect((await h.platform.messages.subagent({ sessionId: s.id, parentCallId: 'toolu_a' })).map((m) => m.seq)).toEqual([1, 2])
    await expect(h.platform.trash.restoreSubagentSteps({ sessionId: s.id })).rejects.toThrow(/No subagent steps .* are in the session archive/)

    await h.platform.subagents.trash({ sessionId: s.id })
    const [seen] = (await h.platform.trash.list()).subagentSteps!
    events.length = 0
    h.agentSays([{ ...step('later'), parentCallId: 'toolu_b' }, { type: 'turn_complete', sessionId: s.id }])
    await waitFor(() => events.some((e) => e.type === 'turn_complete' && e.sessionId === s.id))
    await h.platform.subagents.trash({ sessionId: s.id })
    await h.platform.trash.empty()
    expect((await h.platform.trash.list()).subagentSteps).toEqual([expect.objectContaining({ sessionId: s.id, runs: 2, steps: 3 })])
    await h.platform.trash.purgeSubagentSteps({ sessionId: s.id, upTo: seen!.deletedAt })
    expect(await h.platform.messages.subagentTrashed({ sessionId: s.id, parentCallId: 'toolu_a' })).toEqual({ steps: 0 })
    expect(await h.platform.messages.subagentTrashed({ sessionId: s.id, parentCallId: 'toolu_b' })).toEqual({ steps: 1 })
    await expect(h.platform.trash.purgeSubagentSteps({ sessionId: s.id, upTo: seen!.deletedAt })).rejects.toThrow(/No subagent steps of .* are in the session archive/)
    const [later] = (await h.platform.trash.list()).subagentSteps!
    await h.platform.trash.purgeSubagentSteps({ sessionId: s.id, upTo: later!.deletedAt })
    expect((await h.platform.trash.list()).subagentSteps).toEqual([])
    expect((await h.platform.subagents.usage()).sessions.some((x) => x.sessionId === s.id)).toBe(false)
    await expect(h.platform.subagents.trash({ sessionId: 'nobody' })).rejects.toThrow('That session is no longer here')
  })

  describe('what the mock used to answer differently (#999)', () => {
    let parent = ''
    let repo = ''
    beforeEach(() => {
      parent = mkdtempSync(join(tmpdir(), 'cc-contract-new-'))
      repo = mkdtempSync(join(tmpdir(), 'cc-contract-repo-'))
      execFileSync('git', ['init', '-q', repo])
      execFileSync('git', ['-C', repo, 'config', 'user.name', 'Contract'])
      execFileSync('git', ['-C', repo, 'config', 'user.email', 'contract@example.invalid'])
    })
    afterEach(() => {
      rmSync(parent, { recursive: true, force: true })
      rmSync(repo, { recursive: true, force: true })
    })
    const session = async (projectId?: string) => {
      const p = projectId ?? (await aProject()).id
      return h.platform.agents.createSession({ projectId: p, cwd: tmpdir(), tool: 'claude', permissionPreset: 'ask' })
    }
    const sessionNamed = async (id: string) => (await h.platform.sessions.list()).find((x) => x.id === id)

    it('a send is announced as user_message, with the text and its row', async () => {
      const s = await session()
      events.length = 0
      await h.platform.agents.send({ sessionId: s.id, text: 'announced' })
      await waitFor(() => events.some((e) => e.type === 'user_message' && e.sessionId === s.id))
      const said = events.find((e) => e.type === 'user_message' && e.sessionId === s.id) as { text: string; seq: number }
      expect(said.text).toBe('announced')
      const row = (await h.platform.messages.load({ sessionId: s.id })).find((m) => m.role === 'user')!
      expect([said.seq, (row.payload as { text: string }).text]).toEqual([row.seq, 'announced'])
    })

    it('a name coined from a message is one line, cut with an ellipsis, and a name the person gives is one line', async () => {
      const s = await session()
      await h.platform.agents.send({ sessionId: s.id, text: `first line\nsecond ${'x'.repeat(60)}` })
      await waitFor(async () => (await sessionNamed(s.id))?.name !== 'New session')
      expect((await sessionNamed(s.id))!.name).toBe(`first line second ${'x'.repeat(22)}…`)
      await h.platform.sessions.rename({ sessionId: s.id, name: 'two\nlines' })
      expect((await sessionNamed(s.id))!.name).toBe('two lines')
      await expect(h.platform.sessions.rename({ sessionId: s.id, name: 'ad\u00admin' })).rejects.toThrow(SESSION_NAME_HIDDEN)
      expect((await sessionNamed(s.id))!.name).toBe('two lines')
    })

    it('a new empty project starts trusted, with no repository, and every window hears of it', async () => {
      events.length = 0
      const made = await h.platform.projects.create({ name: 'fresh', parent })
      expect(made).toMatchObject({ trusted: true, git: null })
      expect(events.some((e) => e.type === 'projects_changed')).toBe(true)
    })

    it('a worktree session needs a repository, a trusted project and a branch name git takes', async () => {
      const worktree = async (p: { id: string; path: string }, worktreeBranch?: string) =>
        h.platform.agents.createSession({
          projectId: p.id,
          cwd: p.path,
          tool: 'claude',
          permissionPreset: 'ask',
          worktree: true,
          ...(worktreeBranch ? { worktreeBranch } : {}),
        })
      const empty = await h.platform.projects.create({ name: 'fresh', parent })
      await expect(worktree(empty)).rejects.toThrow(/need a git repository/)
      const r = await h.platform.projects.add({ path: repo })
      await expect(worktree(r)).rejects.toThrow(/^Project "[^"]+" is not trusted, so checking out a worktree is refused — trust it from the project menu\.$/)
      await h.platform.projects.setTrusted({ projectId: r.id, trusted: true })
      await expect(worktree(r, 'bad..name')).rejects.toThrow('Not a valid branch name: bad..name')
    })

    it('no session starts in a project that is not trusted, in the same words, and none is listed (#2643)', async () => {
      const p = await h.platform.projects.add({ path: repo })
      const start = () => h.platform.agents.createSession({ projectId: p.id, cwd: p.path, tool: 'claude', permissionPreset: 'ask' })
      await expect(start()).rejects.toThrow(/^Could not start claude session: Project "[^"]+" is not trusted, so starting sessions is refused — trust it from the project menu\.$/)
      expect((await h.platform.sessions.list()).filter((s) => s.projectId === p.id)).toEqual([])
      await h.platform.projects.setTrusted({ projectId: p.id, trusted: true })
      await expect(start()).resolves.toMatchObject({ projectId: p.id })
    })

    it("an approval answer lets the agent go on, a second answer is ignored, and always keeps only the card's own key", async () => {
      const s = await session()
      const ask = async (requestId: string, command: string) => {
        h.agentSays([{ type: 'approval_request', sessionId: s.id, requestId, detail: { kind: 'command', command, cwd: tmpdir() } }])
        await waitFor(async () => (await sessionNamed(s.id))?.pendingApproval?.requestId === requestId)
      }
      const rules = async () => (await h.platform.approvals.rules()).filter((r) => r.sessionId === s.id).map((r) => [r.matcher, r.decision])
      await ask('req-a', 'npm test')
      events.length = 0
      await h.platform.agents.respondApproval({ sessionId: s.id, requestId: 'req-a', decision: 'always', scope: 'session', matcher: 'npm test' })
      await waitFor(() => events.some((e) => e.type === 'approval_resolved' && e.sessionId === s.id))
      expect(events.some((e) => e.type === 'turn_complete' && e.sessionId === s.id)).toBe(false)
      expect(await rules()).toEqual([['npm test', 'allow']])
      events.length = 0
      await h.platform.agents.respondApproval({ sessionId: s.id, requestId: 'req-a', decision: 'deny' })
      expect(events.filter((e) => e.sessionId === s.id)).toEqual([])

      await ask('req-b', 'npm run build')
      await h.platform.agents.respondApproval({ sessionId: s.id, requestId: 'req-b', decision: 'always', scope: 'session', matcher: 'npm run *' })
      expect(await rules()).toEqual([['npm test', 'allow']])
    })

    it("a change to a project's trust, commands, worktree setup, agent instructions or trunk tells every window; the same value does not", async () => {
      const p = await h.platform.projects.add({ path: repo })
      const told = async (change: () => Promise<unknown>) => {
        events.length = 0
        await change()
        return events.filter((e) => e.type === 'projects_changed').length
      }
      expect(await told(() => h.platform.projects.setTrusted({ projectId: p.id, trusted: true }))).toBe(1)
      expect(await told(() => h.platform.projects.setTrusted({ projectId: p.id, trusted: true }))).toBe(0)
      expect(await told(() => h.platform.projects.setCommands({ projectId: p.id, commands: [{ command: 'pnpm test' }] }))).toBe(1)
      expect(await told(() => h.platform.projects.setCommands({ projectId: p.id, commands: [{ command: ' pnpm test ' }, { command: '' }] }))).toBe(0)
      expect(await told(() => h.platform.projects.setWorktreeSetup({ projectId: p.id, setup: { command: 'pnpm i', copyFiles: [] } }))).toBe(1)
      expect(await told(() => h.platform.projects.setWorktreeSetup({ projectId: p.id, setup: { command: 'pnpm i', copyFiles: [''] } }))).toBe(0)
      expect(await told(() => h.platform.worktrees.setTrunk({ projectId: p.id, baseBranch: 'main' }))).toBe(1)
    })

    it("a model chosen for a session becomes the project's default for that tool, and windows hear of it", async () => {
      const p = await aProject()
      const s = await session(p.id)
      events.length = 0
      await h.platform.agents.updateSettings({ sessionId: s.id, model: 'opus', effort: 'high' })
      expect((await h.platform.projects.list()).find((x) => x.id === p.id)!.defaultModels.claude).toEqual({ model: 'opus', effort: 'high' })
      expect(events.some((e) => e.type === 'projects_changed')).toBe(true)
    })

    it('a reorder that leaves ids out keeps them at the end, in the order they had', async () => {
      for (const name of ['one', 'two', 'three']) mkdirSync(join(parent, name))
      const first = await trustedProject(h.platform.projects, join(parent, 'one'))
      await h.platform.projects.add({ path: join(parent, 'two') })
      await h.platform.projects.add({ path: join(parent, 'three') })
      for (let i = 0; i < 3; i++) await session(first.id)
      const ids = (await h.platform.projects.list()).map((p) => p.id)
      const last = ids.at(-1)!
      expect((await h.platform.projects.reorder({ orderedIds: [last] })).map((p) => p.id)).toEqual([last, ...ids.slice(0, -1)])

      const all = await h.platform.sessions.list()
      const projectId = all[0]!.projectId!
      const mine = all.filter((x) => x.projectId === projectId).map((x) => x.id)
      expect(mine.length).toBeGreaterThan(2)
      const after = await h.platform.sessions.reorder({ projectId, orderedIds: [mine.at(-1)!] })
      expect(after.filter((x) => x.projectId === projectId).map((x) => x.id)).toEqual([mine.at(-1)!, ...mine.slice(0, -1)])
    })

    it('deleting a session that is not there still says it is gone', async () => {
      events.length = 0
      await h.platform.agents.deleteSession({ sessionId: 'never-here' })
      await waitFor(() => events.some((e) => e.type === 'session_deleted' && e.sessionId === 'never-here'))
    })

    it('a commit with nothing staged fails and says why', async () => {
      const r = await h.platform.projects.add({ path: repo })
      expect(r.name).toBe(basename(repo))
      const res = await h.platform.git.commit({ projectId: r.id, message: 'nothing here' })
      expect(res.ok).toBe(false)
      expect(res.message?.trim()).toBeTruthy()
    })
  })

  it('answers what the keyboard calls a modifier combination (#32)', () => {
    const keys = h.platform.capabilities.shortcutKeys
    expect(keys.mod).toBe('⌘')
    expect(keys.alt).toBe('⌥')
    expect(keys.join).toBe('')
  })

  describe('file operations (#18, #19)', () => {
    let projectId = ''
    let dir = ''
    const dropIn = (name: string, text: string) => h.platform.fs.importFile({ projectId, toDir: '', name, dataBase64: btoa(text) })
    const dropInAndMoveToSub = async () => {
      h.makeDir(dir, 'sub')
      await dropIn('dropped.txt', 'hello')
      await h.platform.fs.move({ projectId, from: 'dropped.txt', toDir: 'sub' })
    }

    beforeEach(async () => {
      dir = mkdtempSync(join(tmpdir(), 'cc-contract-fs-'))
      projectId = (await h.platform.projects.add({ path: dir })).id
    })
    afterEach(() => rmSync(dir, { recursive: true, force: true }))

    it('a file dropped in from outside appears in the listing', async () => {
      const res = await dropIn('dropped.txt', 'hello')
      expect(res.path).toBe('dropped.txt')
      const listed = await h.platform.fs.listDir({ projectId, path: '' })
      expect(listed.map((e) => e.name)).toContain('dropped.txt')
      expect((await h.platform.fs.readFile({ projectId, path: 'dropped.txt' })).text).toBe('hello')
    })

    it('lists folders first, then by name, whatever order they were made in (#999)', async () => {
      await h.platform.fs.importFile({ projectId, toDir: '', name: 'zz-order.txt', dataBase64: btoa('z') })
      await h.platform.fs.importFile({ projectId, toDir: '', name: 'aa-order.txt', dataBase64: btoa('a') })
      h.makeDir(dir, 'mm-order')
      const names = (await h.platform.fs.listDir({ projectId, path: '' })).map((e) => e.name).filter((n) => n.includes('-order'))
      expect(names).toEqual(['mm-order', 'aa-order.txt', 'zz-order.txt'])
    })

    it('does not import if the same name already exists', async () => {
      await dropIn('dropped.txt', 'hello')
      await expect(dropIn('dropped.txt', 'other')).rejects.toThrow(/already exists/)
      expect((await h.platform.fs.readFile({ projectId, path: 'dropped.txt' })).text).toBe('hello')
    })

    it('cannot import outside the project', async () => {
      await expect(h.platform.fs.importFile({ projectId, toDir: '../..', name: 'evil.txt', dataBase64: btoa('x') })).rejects.toThrow()
    })

    it('moving within the tree changes the parent', async () => {
      h.makeDir(dir, 'sub')
      await dropIn('dropped.txt', 'hello')
      const moved = await h.platform.fs.move({ projectId, from: 'dropped.txt', toDir: 'sub' })
      expect(moved).toEqual({ path: 'sub/dropped.txt', moved: true })
      expect((await h.platform.fs.listDir({ projectId, path: 'sub' })).map((e) => e.name)).toContain('dropped.txt')
    })

    it('dropping something back where it already is is not a failure (moved:false)', async () => {
      await dropInAndMoveToSub()
      expect(await h.platform.fs.move({ projectId, from: 'sub/dropped.txt', toDir: 'sub' })).toEqual({
        path: 'sub/dropped.txt',
        moved: false,
      })
    })

    it('does not move if the destination is already taken', async () => {
      await dropInAndMoveToSub()
      await dropIn('dropped.txt', 'second')
      await expect(h.platform.fs.move({ projectId, from: 'dropped.txt', toDir: 'sub' })).rejects.toThrow(/already exists/)
      expect((await h.platform.fs.listDir({ projectId, path: '' })).map((e) => e.name)).toContain('dropped.txt')
    })

    it('cannot move outside the project', async () => {
      await dropIn('dropped.txt', 'hello')
      await expect(h.platform.fs.move({ projectId, from: 'dropped.txt', toDir: '../..' })).rejects.toThrow()
    })

    it('the OS trash answers whether it can, and gives a reason if it cannot', async () => {
      await dropIn('dropped.txt', 'hello')
      const res = await h.platform.desktopFiles.trash(projectId, 'dropped.txt')
      if (res.supported) {
        expect((await h.platform.fs.listDir({ projectId, path: '' })).map((e) => e.name)).not.toContain('dropped.txt')
      } else {
        expect(res.reason).toMatch(/\S/)
      }
    })

    it('viewing in the file manager answers in the same shape', async () => {
      h.makeDir(dir, 'sub')
      const res = await h.platform.desktopFiles.reveal(projectId, 'sub')
      if (!res.supported) expect(res.reason).toMatch(/\S/)
    })

    it('answers what this desktop calls the file manager', () => {
      expect(h.platform.capabilities.fileManagerName).toMatch(/\S/)
    })

    it('answers how its engine reports a frame\'s dragend (#308) — Node has no Chromium client hints', () => {
      expect(h.platform.capabilities.frameDragEndInPage).toBe(false)
    })
  })

  it('exposes capabilities and detect', async () => {
    expect((await h.platform.agents.capabilities({ tool: 'claude' })).approvals).toBe(true)
    expect((await h.platform.agents.detect()).length).toBeGreaterThan(0)
  })

  it('an operation on a nonexistent session errors', async () => {
    await expect(h.platform.agents.send({ sessionId: 'nope', text: 'x' })).rejects.toThrow()
  })

  it('announces a new version on the registry but does not install it on its own (#43)', async () => {
    h.offerUpdate('9999.0.0')
    const s = await h.platform.updates.status({ force: true })
    expect(s.current).toBe(APP_VERSION)
    expect(s.latest).toBe('9999.0.0')
    expect(s.newer).toBe(true)
    expect(s.phase).toBe('idle')
  })

  it('turning off automatic checking keeps automatic calls from reaching the registry (#43)', async () => {
    h.offerUpdate('9999.0.0')
    await h.platform.updates.status({ force: true })
    await h.platform.updates.setAuto({ enabled: false })
    h.offerUpdate('9999.0.1')
    expect((await h.platform.updates.status({ force: false })).latest).toBe('9999.0.0')
    expect((await h.platform.updates.status({ force: true })).latest).toBe('9999.0.1')
    h.offerUpdate('9999.0.2')
    expect((await h.platform.updates.setAuto({ enabled: true })).latest).toBe('9999.0.2')
  })

  it('ordinary checks follow npm after a dist-tag rollback (#636 rollback)', async () => {
    h.offerUpdate('9999.0.2')
    await h.platform.updates.status({ force: true })
    h.offerUpdate(APP_VERSION)
    expect(await h.platform.updates.status({ force: true })).toMatchObject({ latest: APP_VERSION, newer: false, phase: 'idle' })
  })

  it('installing responds to the start and announces completion as an event — does not restart itself (#43)', async () => {
    h.offerUpdate('9999.0.0')
    await h.platform.updates.status({ force: true })
    events.length = 0

    const started = await h.platform.updates.apply()
    expect(started.phase).toBe('updating')

    await waitFor(() => events.some((e) => e.type === 'update_status' && e.status.phase === 'restart_required'))
    expect((await h.platform.updates.status({ force: false })).phase).toBe('restart_required')
  })

  it('an install with nothing newer known refreshes first and answers up to date, not failed (#645)', async () => {
    h.offerUpdate(APP_VERSION)
    const s = await h.platform.updates.apply()
    expect(s).toMatchObject({ phase: 'idle', latest: APP_VERSION, newer: false, error: null })
  })

  it('the agent depth reads as 1 until set, keeps what is set, and refuses a value out of range (#867)', async () => {
    expect(agentDepthOf(await h.platform.prefs.get())).toBe(1)
    expect((await h.platform.prefs.set({ patch: { agentDepth: 3 } })).agentDepth).toBe(3)
    expect(agentDepthOf(await h.platform.prefs.get())).toBe(3)
    await h.platform.prefs.set({ patch: { agentDepth: 4 } }).catch(() => null)
    expect(agentDepthOf(await h.platform.prefs.get())).not.toBe(4)
  })

  it('moving idle sessions to a new agent CLI starts on, the switch sticks, and nothing older restarts nothing (#297)', async () => {
    expect((await h.platform.agents.versions({ force: true })).autoApply).toBe(true)
    expect((await h.platform.agents.setAutoApplyVersions({ enabled: false })).autoApply).toBe(false)
    expect((await h.platform.agents.versions({ force: false })).autoApply).toBe(false)
    expect(await h.platform.agents.applyVersions()).toEqual({ restarted: [], busy: [] })
  })

  it('screen preferences start at defaults, and writing changes only what was written', async () => {
    expect(await h.platform.prefs.get()).toEqual(DEFAULT_UI_PREFERENCES)

    expect(await h.platform.prefs.set({ patch: { sendWithModifierEnter: true } })).toEqual({
      ...DEFAULT_UI_PREFERENCES,
      sendWithModifierEnter: true,
    })
    expect(await h.platform.prefs.get()).toEqual({ ...DEFAULT_UI_PREFERENCES, sendWithModifierEnter: true })
    expect(await h.platform.prefs.set({ patch: {} })).toEqual({ ...DEFAULT_UI_PREFERENCES, sendWithModifierEnter: true })
    expect(await h.platform.prefs.set({ patch: { themeMode: 'system', accent: '#6ea8fe' } })).toEqual({
      ...DEFAULT_UI_PREFERENCES,
      sendWithModifierEnter: true,
      themeMode: 'system',
      accent: '#6ea8fe',
    })
  })

  describe('the notification switches (#1306)', () => {
    it('come across from the snapshot once, then the record is the source', async () => {
      await h.platform.workspace.save({ layout: { notifyPolicy: { approval: true, error: true, done: false, allDone: true, whenFocused: false, sound: false } } })
      expect((await h.platform.prefs.get()).notifyPolicy).toEqual({ ...DEFAULT_NOTIFY_POLICY, done: false, sound: false })
      expect((await h.platform.prefs.set({ patch: { notifyPolicy: { sound: true } } })).notifyPolicy).toEqual({ ...DEFAULT_NOTIFY_POLICY, done: false })
      await h.platform.workspace.save({ layout: { notifyPolicy: { ...DEFAULT_NOTIFY_POLICY, sound: false, done: true } } })
      expect((await h.platform.prefs.get()).notifyPolicy).toEqual({ ...DEFAULT_NOTIFY_POLICY, done: false })
    })

    it('start at the defaults with no snapshot, a patch changes only the switches it names, and each change is announced', async () => {
      expect((await h.platform.prefs.get()).notifyPolicy).toEqual(DEFAULT_NOTIFY_POLICY)
      const seen: NormalizedEvent[] = []
      const off = h.platform.events.subscribe((e) => seen.push(e))
      expect((await h.platform.prefs.set({ patch: { notifyPolicy: { approval: false } } })).notifyPolicy).toEqual({ ...DEFAULT_NOTIFY_POLICY, approval: false })
      expect((await h.platform.prefs.set({ patch: { notifyPolicy: { whenFocused: true } } })).notifyPolicy).toEqual({ ...DEFAULT_NOTIFY_POLICY, approval: false, whenFocused: true })
      await waitFor(() => seen.filter((e) => e.type === 'prefs_changed').length >= 2)
      off()
    })
  })

  it('a change to the grid panels tells every window (#2469)', async () => {
    const seen: NormalizedEvent[] = []
    const off = h.platform.events.subscribe((e) => seen.push(e))
    await h.platform.grid.set({ panels: [] })
    await waitFor(() => seen.some((e) => e.type === 'grid_changed'))
    off()
  })

  describe('the auto-compact setting (#1376)', () => {
    it('is not in the record until chosen, then a patch changes only the fields it names, in the mock and on the host alike', async () => {
      expect((await h.platform.prefs.get()).autoCompact).toBeUndefined()
      expect((await h.platform.prefs.set({ patch: { autoCompact: { share: 0.5 } } })).autoCompact).toEqual({ controlled: true, share: 0.5, idleShare: 0.4, nudge: true, nudgeFirst: 0.35, nudgeSecond: null })
      expect((await h.platform.prefs.set({ patch: { autoCompact: { controlled: false } } })).autoCompact).toEqual({ controlled: false, share: 0.5, idleShare: 0.4, nudge: true, nudgeFirst: 0.35, nudgeSecond: null })
      expect((await h.platform.prefs.get()).autoCompact).toEqual({ controlled: false, share: 0.5, idleShare: 0.4, nudge: true, nudgeFirst: 0.35, nudgeSecond: null })
    })
  })

  describe('where a session compacts (#1376)', () => {
    it('answers what the next start passes: the setting, and no tokens for a model whose window has not been read', async () => {
      const p = await aProject()
      const s = await h.platform.agents.createSession({ projectId: p.id, cwd: p.path, tool: 'claude', permissionPreset: 'ask' })
      expect(await h.platform.agents.autoCompact({ sessionId: s.id })).toEqual({ controlled: true, share: 0.65, tokens: null })
    })
  })

  it('a text size between the steps lands on the nearest one, and the other appearance fields round-trip', async () => {
    expect(await h.platform.prefs.set({ patch: { textSize: 1.2, bodyFont: 'Inter', codeFont: '"JetBrains Mono"', lineHeight: 'relaxed' } })).toMatchObject({
      textSize: 1.25,
      bodyFont: 'Inter',
      codeFont: '"JetBrains Mono"',
      lineHeight: 'relaxed',
    })
  })

  it('theme files: save, list, overwrite and import round-trip, and each change is announced', async () => {
    const seen: NormalizedEvent[] = []
    const off = h.platform.events.subscribe((e) => seen.push(e))
    const saved = await h.platform.themes.save({ id: null, content: { name: 'Paper', base: 'light', tokens: { 'surface-floor': '#fafafa' } } })
    expect(saved).toMatchObject({ id: 'paper', name: 'Paper', base: 'light', tokens: { 'surface-floor': '#fafafa' }, broken: false })
    await waitFor(() => seen.some((e) => e.type === 'themes_changed'))

    await h.platform.themes.save({ id: 'paper', content: { name: 'Paper', base: 'light', tokens: { ink: '#111111' } } })
    expect((await h.platform.themes.list()).map((t) => [t.id, t.tokens])).toEqual([['paper', { ink: '#111111' }]])

    const path = h.outsideThemeFile('Shared.json', JSON.stringify({ name: 'Paper', base: 'light', tokens: { 'ink-faint': '#999999' } }))
    const imported = await h.platform.themes.import({ path })
    expect(imported).toMatchObject({ id: 'paper-2', tokens: { 'ink-faint': '#999999' } })
    expect((await h.platform.themes.list()).map((t) => t.id)).toEqual(['paper', 'paper-2'])
    off()
  })

  it("the Delete project dialog's question: an ordinary project leaves its folder alone", async () => {
    const p = await aProject()
    expect(await h.platform.projects.deleteOutlook({ projectId: p.id })).toEqual({ folder: 'stays' })
  })

  it('unsubscribing works', async () => {
    const seen: NormalizedEvent[] = []
    const off = h.platform.events.subscribe((e) => seen.push(e))
    const p = await aProject()
    const s = await h.platform.agents.createSession({ projectId: p.id, cwd: p.path, tool: 'claude', permissionPreset: 'ask' })
    await h.platform.agents.send({ sessionId: s.id, text: 'a' })
    await waitFor(() => seen.length > 0)
    const count = seen.length
    off()
    await h.platform.agents.send({ sessionId: s.id, text: 'b' })
    await new Promise((r) => setTimeout(r, 100))
    expect(seen.length).toBe(count)
  })
})

describe('Platform contract: path separator (#47)', () => {
  it('the project name the mock builds matches the basename the host uses', async () => {
    const mock = createMockPlatform()
    const windowsDir = 'C:\\Users\\me\\proj'
    expect((await mock.projects.add({ path: windowsDir })).name).toBe(win32.basename(windowsDir))

    const posixDir = '/Users/me/proj'
    expect((await mock.projects.add({ path: posixDir })).name).toBe(posix.basename(posixDir))
  })

  it('the mock also rejects a wire path that points outside the root', async () => {
    const mock = createMockPlatform()
    const p = await mock.projects.add({ path: '/tmp/sep-contract' })
    await expect(mock.fs.importFile({ projectId: p.id, toDir: '../..', name: 'evil.txt', dataBase64: btoa('x') })).rejects.toThrow(
      /outside the project/,
    )
    expect((await mock.fs.importFile({ projectId: p.id, toDir: '', name: 'ok.txt', dataBase64: btoa('x') })).path).toBe('ok.txt')
  })
})

describe('Platform contract: app screen (web + real host)', () => {
  it('an opened screen gets an address with a secret path, and resources and tools go to the host', async () => {
    const store = new Store()
    const adapters = new Map<ToolName, AgentAdapter>([['claude', new EchoAdapter()]])
    const mgr = testHost(store, adapters, (e) => server.broadcast(e))
    const secret = 'contract-view-secret-0123456789abcdefgh'
    let port: number | null = null
    const reads: string[] = []
    const views = new ViewHost({
      secret,
      allowedOrigins: ['http://127.0.0.1:5174'],
      source: {
        async readResource(app, uri) {
          reads.push(`${app.projectId}/${app.appId} ${uri}`)
          return { contents: [{ uri, mimeType: 'text/html;profile=mcp-app', text: '<p>v</p>' }] }
        },
      },
      ports: new OriginPorts({ load: () => null, save: () => {} }, { log: () => {} }),
      hostPort: () => port,
      log: () => {},
    })
    const server = new HostServer({
      rights: METHOD_RIGHTS,
      port: 0,
      token: 'contract',
      onRpc: createRpcHandler(mgr, adapters, { views }),
      http: { secret, routes: views.routes },
    })
    port = await server.listen()
    const platform = createWebPlatform({ hostUrl: `ws://127.0.0.1:${port}`, token: 'contract', WebSocketImpl: WebSocket as unknown as typeof globalThis.WebSocket })
    try {
      await waitFor(() => platform.sessions.list().then(() => true).catch(() => false))
      const { instanceId } = views.open({ projectId: 'p1', appId: 'notes' }, 'ui://notes/board')

      const frame = await platform.apps.viewFrame({ appId: 'notes', instanceId, projectId: 'p1', hostOrigin: 'http://127.0.0.1:5174' })
      expect(frame.url.startsWith(`http://127.0.0.1:${port}/${secret}/views/${instanceId}/?`)).toBe(true)
      expect(frame.sandbox.csp.connectDomains).toEqual([])
      await expect(platform.apps.viewFrame({ appId: 'other', instanceId, projectId: 'p1', hostOrigin: 'http://127.0.0.1:5174' })).rejects.toThrow(/not open/)
      await expect(platform.apps.viewFrame({ appId: 'notes', instanceId, hostOrigin: 'http://127.0.0.1:5174' })).rejects.toThrow(/not open/)

      const res = await platform.apps.readResource({ appId: 'notes', uri: 'ui://notes/data', projectId: 'p1', instanceId })
      expect(res.contents[0]).toMatchObject({ uri: 'ui://notes/data', text: '<p>v</p>' })
      expect(reads.at(-1)).toBe('p1/notes ui://notes/data')
    } finally {
      await platform.dispose()
      await mgr.tenure.disposeAll()
      await views.dispose()
      await server.close()
      store.close()
    }
  })
})

describe('Platform contract: tool call from a screen (web + real host + real app)', () => {
  it("the app's response arrives intact down to structuredContent, isError and _meta, and a call that could not reach the app is an isError carrying a reason", async () => {
    const fixture = realpathSync(mkdtempSync(join(tmpdir(), 'cc-contract-apps-')))
    const projRoot = join(fixture, 'proj')
    mkdirSync(join(fixture, 'data'))
    plantMiniapp(join(projRoot, ...PROJECT_MINIAPPS), 'slider', {
      server: {
        command: process.execPath,
        args: [fileURLToPath(new URL('../../agent-host/src/miniapps/runtime/test-fixtures/app.mjs', import.meta.url)), '--mode', 'view'],
      },
    })
    const store = new Store()
    const adapters = new Map<ToolName, AgentAdapter>([['claude', new EchoAdapter()]])
    const mgr = testHost(store, adapters, (e) => server.broadcast(e))
    const project = await mgr.projects.creation.addProject(projRoot)
    store.projects.setProjectTrusted(project.id, true)
    const changes = broadcastMiniappChanges((e) => server.broadcast(e))
    const rt = new Miniapps({
      projects: () => store.projects.projectRoots(),
      dataRoot: join(fixture, 'data'),
      reservedIds: ['control'],
      timing: { graceMs: 1_000, probeTimeoutMs: 3_000, connectTimeoutMs: 10_000 },
      emitChanged: changes.emit,
    })
    rt.refresh()
    let port: number | null = null
    const views = new ViewHost({
      secret: 'contract-app-secret-0123456789abcdefgh',
      allowedOrigins: ['http://127.0.0.1:5174'],
      source: runtimeViewSource(rt),
      ports: new OriginPorts({ load: () => null, save: () => {} }, { log: () => {} }),
      hostPort: () => port,
      log: () => {},
    })
    const server = new HostServer({ rights: METHOD_RIGHTS, port: 0, token: 'contract', onRpc: createRpcHandler(mgr, adapters, { externalApps: rt, views }) })
    port = await server.listen()
    const platform = createWebPlatform({ hostUrl: `ws://127.0.0.1:${port}`, token: 'contract', WebSocketImpl: WebSocket as unknown as typeof globalThis.WebSocket })
    const from = { projectId: project.id, instanceId: 'frame-contract' }
    const heard: NormalizedEvent[] = []
    const off = platform.events.subscribe((e) => void heard.push(e))
    try {
      await waitFor(() => platform.sessions.list().then(() => true).catch(() => false))

      const ok = await platform.appViews.callTool('slider', 'set_interval', { seconds: 9 }, from)
      expect(ok).toMatchObject({
        content: [{ type: 'text', text: 'interval 9' }],
        structuredContent: { interval: 9 },
        _meta: { 'fixture/served-by': expect.any(Number) },
      })
      expect(ok.isError).toBeFalsy()
      expect((await platform.appViews.callTool('slider', 'get_interval', {}, from)).structuredContent).toEqual({ interval: 9 })

      const failed = await platform.appViews.callTool('slider', 'set_interval', { seconds: -1 }, from)
      expect(failed).toMatchObject({ isError: true, structuredContent: { field: 'seconds', got: -1 }, content: [{ type: 'text', text: 'seconds must be positive' }] })

      const refused = await platform.appViews.callTool('slider', 'agent_only', {}, from)
      expect(refused.isError).toBe(true)
      expect(refused.structuredContent).toBeUndefined()
      expect(JSON.stringify(refused.content)).toContain('visibility')

      await expect(platform.appViews.callTool('control', 'control_notify', { text: 'x' })).rejects.toThrow(/There is no such mini app: user\/control/)

      await waitFor(() => heard.some((e) => e.type === 'external_app_state_changed'))
      const changed = heard.filter((e) => e.type === 'external_app_state_changed')
      for (const e of changed) {
        expect(e).toEqual({ type: 'external_app_state_changed', appId: 'slider', projectId: project.id, cause: { kind: 'view', instanceId: 'frame-contract' } })
      }
    } finally {
      off()
      changes.dispose()
      await platform.dispose()
      await mgr.tenure.disposeAll()
      await views.dispose()
      await rt.dispose()
      await server.close()
      store.close()
      rmSync(fixture, { recursive: true, force: true })
    }
  })
})

describe('Platform contract: external app list (web + real host)', () => {
  it('the list comes with a reason, a broadcast arrives when trust changes, and the list re-read at that point is the new state', async () => {
    const fixture = realpathSync(mkdtempSync(join(tmpdir(), 'cc-contract-applist-')))
    const projRoot = join(fixture, 'proj')
    mkdirSync(join(fixture, 'data'))
    plantMiniapp(join(projRoot, ...PROJECT_MINIAPPS), 'notes')
    const store = new Store()
    const adapters = new Map<ToolName, AgentAdapter>([['claude', new EchoAdapter()]])
    const mgr = testHost(store, adapters, (e) => server.broadcast(e))
    const project = await mgr.projects.creation.addProject(projRoot)
    const rt = new Miniapps({ projects: () => store.projects.projectRoots(), dataRoot: join(fixture, 'data'), reservedIds: ['control'] })
    rt.refresh()
    const server = new HostServer({ rights: METHOD_RIGHTS, port: 0, token: 'contract', onRpc: createRpcHandler(mgr, adapters, { externalApps: rt }) })
    onMiniappListChanged(rt, () => server.broadcast({ type: 'external_apps_changed' }))
    const port = await server.listen()
    const platform = createWebPlatform({ hostUrl: `ws://127.0.0.1:${port}`, token: 'contract', WebSocketImpl: WebSocket as unknown as typeof globalThis.WebSocket })
    const heard: string[] = []
    const off = platform.events.subscribe((e) => void heard.push(e.type))
    try {
      await waitFor(() => platform.sessions.list().then(() => true).catch(() => false))
      expect((await platform.apps.list()).map((a) => [a.appId, a.projectId, a.status])).toEqual([['notes', project.id, 'untrusted']])

      await mgr.projects.registry.setProjectTrusted(project.id, true)
      rt.refresh()
      await waitFor(() => heard.includes('external_apps_changed'))
      expect((await platform.apps.list()).find((a) => a.appId === 'notes')?.status).toBe('stopped')
    } finally {
      off()
      await platform.dispose()
      await mgr.tenure.disposeAll()
      await rt.dispose()
      await server.close()
      store.close()
      rmSync(fixture, { recursive: true, force: true })
    }
  })
})

describe('Platform contract: pinned screen (web + real host + real app)', () => {
  it('the result and instance home called arrive, a home with no screen is rejected with a reason, and a closed instance does not open again', async () => {
    const fixture = realpathSync(mkdtempSync(join(tmpdir(), 'cc-contract-home-')))
    const projRoot = join(fixture, 'proj')
    mkdirSync(join(fixture, 'data'))
    const server0 = {
      command: process.execPath,
      args: [fileURLToPath(new URL('../../agent-host/src/miniapps/runtime/test-fixtures/app.mjs', import.meta.url)), '--mode', 'view'],
    }
    plantMiniapp(join(projRoot, ...PROJECT_MINIAPPS), 'slider', { server: server0, home: 'home' })
    plantMiniapp(join(projRoot, ...PROJECT_MINIAPPS), 'plain', { server: server0, home: 'no_screen' })
    const store = new Store()
    const adapters = new Map<ToolName, AgentAdapter>([['claude', new EchoAdapter()]])
    const mgr = testHost(store, adapters, (e) => server.broadcast(e))
    const project = await mgr.projects.creation.addProject(projRoot)
    store.projects.setProjectTrusted(project.id, true)
    const rt = new Miniapps({
      projects: () => store.projects.projectRoots(),
      dataRoot: join(fixture, 'data'),
      reservedIds: ['control'],
      runs: storeRunLedger(store),
      timing: { graceMs: 1_000, probeTimeoutMs: 3_000, connectTimeoutMs: 10_000 },
    })
    rt.refresh()
    let port: number | null = null
    const secret = 'contract-home-secret-0123456789abcdefgh'
    const views = new ViewHost({
      secret,
      allowedOrigins: ['http://127.0.0.1:5174'],
      source: runtimeViewSource(rt),
      ports: new OriginPorts({ load: () => null, save: () => {} }, { log: () => {} }),
      hostPort: () => port,
      log: () => {},
    })
    const server = new HostServer({ rights: METHOD_RIGHTS, port: 0, token: 'contract', onRpc: createRpcHandler(mgr, adapters, { externalApps: rt, views }), http: { secret, routes: views.routes } })
    port = await server.listen()
    const platform = createWebPlatform({ hostUrl: `ws://127.0.0.1:${port}`, token: 'contract', WebSocketImpl: WebSocket as unknown as typeof globalThis.WebSocket })
    const hostOrigin = 'http://127.0.0.1:5174'
    try {
      await waitFor(() => platform.sessions.list().then(() => true).catch(() => false))

      const v = await platform.appViews.openView('slider', project.id)
      expect(v).toMatchObject({ tool: 'home', resourceUri: 'ui://fixture/main', toolInput: {}, toolResult: { structuredContent: { interval: 5 } } })
      const frame = await platform.apps.viewFrame({ appId: 'slider', instanceId: v.instanceId, projectId: project.id, hostOrigin })
      expect(frame.url).toContain(`/${secret}/views/${v.instanceId}/`)
      expect(views.list().find((o) => o.id === v.instanceId)?.leased).toBe(true)
      expect((await platform.apps.holdViews({ instanceIds: [v.instanceId] })).missing).toEqual([])
      expect((await platform.apps.runs({ appId: 'slider', projectId: project.id })).map((r) => [r.id, r.tool, r.callerKind, r.status])).toEqual([[v.runId, 'home', 'view', 'ok']])

      await expect(platform.appViews.openView('plain', project.id)).rejects.toThrow('declares no _meta.ui.resourceUri')

      await platform.apps.closeView({ instanceId: v.instanceId })
      await expect(platform.apps.viewFrame({ appId: 'slider', instanceId: v.instanceId, projectId: project.id, hostOrigin })).rejects.toThrow(/not open/)
      expect((await platform.apps.holdViews({ instanceIds: [v.instanceId] })).missing).toEqual([v.instanceId])

      expect(rt.list().find((a) => a.appId === 'slider')?.status).toBe('running')
      await platform.apps.restart({ appId: 'slider', projectId: project.id })
      expect(rt.list().find((a) => a.appId === 'slider')?.status).toBe('stopped')
      await expect(platform.apps.restart({ appId: 'ghost', projectId: project.id })).rejects.toThrow(/ghost/)
    } finally {
      await platform.dispose()
      await mgr.tenure.disposeAll()
      await views.dispose()
      await rt.dispose()
      await server.close()
      store.close()
      rmSync(fixture, { recursive: true, force: true })
    }
  })
})

describe('Platform contract: app secrets (web + real host)', () => {
  it('setting one flips the listing to "set" and broadcasts, the value never appears in the listing, and an undeclared name is rejected with the host wording', async () => {
    const VALUE = 'contract-secret-value-42'
    const fixture = realpathSync(mkdtempSync(join(tmpdir(), 'cc-contract-secrets-')))
    const projRoot = join(fixture, 'proj')
    mkdirSync(join(fixture, 'data'))
    plantMiniapp(join(projRoot, ...PROJECT_MINIAPPS), 'keys', { secrets: ['API_KEY'] })
    const store = new Store()
    const adapters = new Map<ToolName, AgentAdapter>([['claude', new EchoAdapter()]])
    const mgr = testHost(store, adapters, (e) => server.broadcast(e))
    const project = await mgr.projects.creation.addProject(projRoot)
    store.projects.setProjectTrusted(project.id, true)
    const rt = new Miniapps({ projects: () => store.projects.projectRoots(), dataRoot: join(fixture, 'data'), reservedIds: ['control'] })
    rt.refresh()
    const server = new HostServer({ rights: METHOD_RIGHTS, port: 0, token: 'contract', onRpc: createRpcHandler(mgr, adapters, { externalApps: rt }) })
    onMiniappListChanged(rt, () => server.broadcast({ type: 'external_apps_changed' }))
    const port = await server.listen()
    const platform = createWebPlatform({ hostUrl: `ws://127.0.0.1:${port}`, token: 'contract', WebSocketImpl: WebSocket as unknown as typeof globalThis.WebSocket })
    const heard: string[] = []
    const off = platform.events.subscribe((e) => void heard.push(e.type))
    const slots = async () => (await platform.apps.list()).find((a) => a.appId === 'keys')?.secrets
    try {
      await waitFor(() => platform.sessions.list().then(() => true).catch(() => false))
      expect(await slots()).toEqual([{ name: 'API_KEY', set: false }])

      await platform.apps.setSecret({ appId: 'keys', projectId: project.id, name: 'API_KEY', value: VALUE })
      await waitFor(() => heard.includes('external_apps_changed'))
      expect(await slots()).toEqual([{ name: 'API_KEY', set: true }])
      expect(JSON.stringify(await platform.apps.list())).not.toContain(VALUE)

      await expect(platform.apps.setSecret({ appId: 'keys', projectId: project.id, name: 'NOPE', value: VALUE })).rejects.toThrow('This mini app does not declare a secret named NOPE')
      await expect(platform.apps.setSecret({ appId: 'keys', projectId: project.id, name: 'API_KEY', value: '' })).rejects.toThrow('Enter a value, or clear the secret instead')
      await expect(platform.apps.setSecret({ appId: 'keys', projectId: project.id, name: 'API_KEY', value: 'abc' })).rejects.toThrow('A secret needs at least 4 characters')
      await platform.apps.setSecret({ appId: 'keys', projectId: project.id, name: 'API_KEY', value: null })
      expect(await slots()).toEqual([{ name: 'API_KEY', set: false }])
    } finally {
      off()
      await platform.dispose()
      await mgr.tenure.disposeAll()
      await rt.dispose()
      await server.close()
      store.close()
      rmSync(fixture, { recursive: true, force: true })
    }
  })
})

describe('Platform contract: an image a reply names (web + real host)', () => {
  it('reads one a reply wrote, refuses one no reply wrote, and says a browser cannot reveal it', async () => {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'cc-contract-reply-image-')))
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])
    writeFileSync(join(dir, 'shot.png'), png)
    writeFileSync(join(dir, 'other.png'), png)
    const store = new Store()
    const adapters = new Map<ToolName, AgentAdapter>([['claude', new EchoAdapter()]])
    const mgr = testHost(store, adapters, (e) => server.broadcast(e))
    const server = new HostServer({ rights: METHOD_RIGHTS, port: 0, token: 'contract', onRpc: createRpcHandler(mgr, adapters) })
    const port = await server.listen()
    const platform = createWebPlatform({ hostUrl: `ws://127.0.0.1:${port}`, token: 'contract', WebSocketImpl: WebSocket as unknown as typeof globalThis.WebSocket })
    try {
      await waitFor(() => platform.sessions.list().then(() => true).catch(() => false))
      const p = await trustedProject(platform.projects, dir)
      const s = await platform.agents.createSession({ projectId: p.id, cwd: p.path, tool: 'claude', permissionPreset: 'ask' })
      await platform.agents.send({ sessionId: s.id, text: `![shot](${join(dir, 'shot.png')})` })
      expect(await platform.messages.image({ sessionId: s.id, path: join(dir, 'shot.png') })).toEqual({
        ok: true,
        mime: 'image/png',
        data: png.toString('base64'),
        file: join(dir, 'shot.png'),
      })
      expect(await platform.messages.image({ sessionId: s.id, path: join(dir, 'other.png') })).toMatchObject({ ok: false, reason: 'not_mentioned' })
      const reveal = await platform.desktopFiles.revealMessageImage(join(dir, 'shot.png'))
      expect(reveal.supported).toBe(false)
      expect(reveal.reason).toMatch(/\S/)
    } finally {
      await platform.dispose()
      await mgr.tenure.disposeAll()
      await server.close()
      store.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
