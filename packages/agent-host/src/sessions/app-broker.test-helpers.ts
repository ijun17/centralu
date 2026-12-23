import { vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isAppCall } from '@cc/protocol'
import type { AdapterCapabilities, NormalizedEvent, SessionInfo, ToolName } from '@cc/protocol'
import type { AgentAdapter, AppCallOpts, AppToolResult, CreateSessionOpts, EventSink, SessionHandle } from '../adapters/contract.js'
import { storeRunLedger, Miniapps, miniappNameOf, wireResources, wireUsedIn } from '../miniapps/miniapps.test-helpers.js'
import type { RuntimeTiming } from '../miniapps/port.js'
import { Store } from '../dev-services/store.js'
import { createRpcHandler } from '../rpc.js'
import { testHost, type TestHost } from '../test-host.js'
import { FIXTURE_MINIAPP, type PlantKit } from '../miniapps/reach/session-miniapps.test-helpers.js'
import { wireHostMail } from './host-mail.test-helpers.js'
import type { HostMail } from '../mail/port.js'

export class WorldTimers {
  private readonly pending = new Set<Promise<void>>()
  private closed = false

  after(ms: number, run: () => void): void {
    if (this.closed) throw new Error('A timer was asked for after its world was disposed: the test left work running past its end (#1354)')
    const done = new Promise<void>((resolve) => {
      setTimeout(() => {
        this.pending.delete(done)
        try {
          run()
        } finally {
          resolve()
        }
      }, ms)
    })
    this.pending.add(done)
  }

  async settle(): Promise<void> {
    for (let round = 0; this.pending.size > 0; round++) {
      if (round >= 50) throw new Error('The fakes keep starting timers for each other; the test never settles')
      await Promise.all([...this.pending])
      await new Promise<void>((resolve) => setImmediate(resolve))
    }
  }

  close(): void {
    this.closed = true
  }
}

export class FakeHandle implements SessionHandle {
  readonly externalId: string
  readonly sent: string[] = []
  readonly answered: { requestId: string; decision: string }[] = []
  interrupted = false
  disposed = false
  closing: Promise<void> | null = null
  answerDelayMs = 5
  constructor(
    readonly sessionId: string,
    readonly opts: CreateSessionOpts,
    readonly emit: EventSink,
    private onSend: (h: FakeHandle, text: string) => void,
    private readonly timers: WorldTimers,
  ) {
    this.externalId = `ext-${sessionId}`
  }
  send(text: string) {
    this.sent.push(text)
    this.timers.after(this.answerDelayMs, () => this.onSend(this, text))
  }
  respondApproval(requestId: string, decision: string) {
    this.answered.push({ requestId, decision })
    return true
  }
  interrupt() {
    this.interrupted = true
    this.opts.apps?.cancelAll()
  }
  async dispose() {
    this.disposed = true
    await this.closing
  }
  say(text: string) {
    this.emit({ type: 'message_delta', sessionId: this.sessionId, role: 'assistant', text })
  }
  done(output?: unknown) {
    this.emit(output === undefined ? { type: 'turn_complete', sessionId: this.sessionId } : { type: 'turn_complete', sessionId: this.sessionId, output })
  }
}

export class FakeAdapter implements AgentAdapter {
  descriptor: AgentAdapter['descriptor']
  readonly capabilities: AdapterCapabilities = {
    approvals: true, contextUsage: 'exact', resume: true, autoTitle: true, attachments: [], verbosities: [], exclusiveWriter: false, backgroundTasks: false,
  }
  loggedIn = true
  onSend: (h: FakeHandle, text: string) => void = () => {}
  handles = new Map<string, FakeHandle>()
  opened: CreateSessionOpts[] = []
  starting: Promise<void> | null = null
  answerDelayMs = 5
  constructor(readonly tool: ToolName, label: string, private readonly timers: WorldTimers) {
    this.descriptor = { name: tool, label, mark: label[0]!, install: 'x', login: `${tool} login` }
  }
  async detect() {
    return this.loggedIn
      ? { tool: this.tool, installed: true, loggedIn: true, detail: 'fake' }
      : { tool: this.tool, installed: true, loggedIn: false, detail: `Not logged in — run \`${this.tool} login\`` }
  }
  async createSession(opts: CreateSessionOpts, emit: EventSink) {
    this.opened.push(opts)
    const held = this.starting
    this.starting = null
    await held
    const h = new FakeHandle(opts.sessionId, opts, emit, (hh, t) => this.onSend(hh, t), this.timers)
    h.answerDelayMs = this.answerDelayMs
    this.handles.set(opts.sessionId, h)
    return h
  }
}

export type BrokerWorld = {
  root: string
  repo: string
  dataRoot: string
  store: Store
  rt: Miniapps
  usedIn: ReturnType<typeof wireUsedIn>
  claude: FakeAdapter
  codex: FakeAdapter
  mgr: TestHost
  mail: HostMail
  rpc: ReturnType<typeof createRpcHandler>
  events: NormalizedEvent[]
  projectId: string
  answerAppCalls: 'allow' | 'deny' | null
  plant(id: string, uses: Record<string, unknown>): string
  plantHooks(id: string, hook: 'answers' | 'hangs' | 'refuses', points: readonly string[], folder?: string): void
  breakHooks(id: string): void
  records(id: string): { t: string; given?: Record<string, unknown> }[]
  appCall(session: SessionInfo, server: string, tool: string, args: Record<string, unknown>, opts?: AppCallOpts): Promise<AppToolResult>
  callFromSession(session: SessionInfo, server: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<AppToolResult>
  agentSessions(): SessionInfo[]
  dispose(): Promise<void>
}

export const brokerSaid = (r: AppToolResult) => r.structuredContent as { isError: boolean; text: string; structured: unknown }

export async function brokerWorld(kit: PlantKit, timing: Partial<RuntimeTiming> = {}): Promise<BrokerWorld> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cc-app-broker-')))
  const repo = join(root, 'repo')
  const dataRoot = join(root, 'data')
  vi.stubEnv('CC_DATA_DIR', dataRoot)
  mkdirSync(dataRoot)
  execFileSync('git', ['init', '-q', '-b', 'main', repo], { cwd: root })
  const store = new Store()
  const timers = new WorldTimers()
  const claude = new FakeAdapter('claude', 'Claude Code', timers)
  const codex = new FakeAdapter('codex', 'Codex', timers)
  const adapters = new Map<ToolName, AgentAdapter>([
    ['claude', claude],
    ['codex', codex],
  ])
  const events: NormalizedEvent[] = []
  const made: { w?: BrokerWorld } = {}
  const openCalls = new Map<string, string[]>()
  const onEvent = (e: NormalizedEvent) => {
    events.push(e)
    const world = made.w
    if (e.type === 'approval_request' && e.detail.kind === 'other' && isAppCall(e.detail) && world?.answerAppCalls) {
      const raw = e.detail.raw
      if ((openCalls.get(e.sessionId) ?? []).some((start) => raw.startsWith(start))) {
        const answer = world.answerAppCalls
        timers.after(5, () => {
          try {
            world.mgr.inputs.respondApproval(e.sessionId, e.requestId, answer)
          } catch {}
        })
      }
    }
  }
  const mgr = testHost(store, adapters, onEvent, () => ({ url: 'ws://127.0.0.1:5999', token: 'tok' }), { worktreeRoot: join(root, 'worktrees') })
  mgr.merges.prLookup = async () => null
  const usedIn = wireUsedIn(store.settings)
  const rt = new Miniapps({
    usedIn,
    resources: wireResources({ reader: mgr.appsModule.sessions.reader, usedIn }),
    projects: () => store.projects.projectRoots(),
    dataRoot,
    reservedIds: ['control'],
    runs: storeRunLedger(store),
    timing: { idleMs: 60_000, graceMs: 500, probeTimeoutMs: 3_000, connectTimeoutMs: 10_000, ...timing },
  })
  rt.refresh()
  mgr.apps.attachRuntime(rt)
  const mail = wireHostMail(mgr, store)
  const rpc = createRpcHandler(mgr, adapters, { externalApps: rt })
  const projectId = ((await rpc('projects.add', { path: repo })) as { id: string }).id
  await rpc('projects.setTrusted', { projectId, trusted: true })
  const w: BrokerWorld = {
    answerAppCalls: 'allow',
    root,
    repo,
    dataRoot,
    store,
    rt,
    usedIn,
    claude,
    codex,
    mgr,
    mail,
    rpc,
    events,
    projectId,
    plant(id, uses) {
      return kit.plantMiniapp(join(repo, ...kit.PROJECT_MINIAPPS), id, {
        server: { command: process.execPath, args: [FIXTURE_MINIAPP, '--mode', 'mediation'] },
        uses,
      })
    },
    plantHooks(id, hook, points, folder = join(repo, ...kit.PROJECT_MINIAPPS)) {
      kit.plantMiniapp(folder, id, {
        name: id[0]!.toUpperCase() + id.slice(1),
        server: { command: process.execPath, args: [FIXTURE_MINIAPP, '--mode', 'hooks', '--hook', hook, '--log', join(root, `${id}.jsonl`), '--dead-if', join(root, `${id}.dead`)] },
        uses: { hooks: Object.fromEntries(points.map((p) => [p, 'on_hook'])) },
      })
      rt.refresh()
    },
    breakHooks: (id) => writeFileSync(join(root, `${id}.dead`), ''),
    records(id) {
      const file = join(root, `${id}.jsonl`)
      return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { t: string }) : []
    },
    appCall(session, server, tool, args, opts = {}) {
      const start = `${miniappNameOf(server)}: ${tool} `
      const open = openCalls.get(session.id) ?? []
      openCalls.set(session.id, open)
      open.push(start)
      return mgr.apps.sessionAppsHub()!.liveFor(session.id)!.call(server, tool, args, opts).finally(() => void open.splice(open.indexOf(start), 1))
    },
    callFromSession(session, server, args, signal) {
      return w.appCall(session, server, 'ask_broker', { mode: 'run', ...args }, signal ? { signal } : {})
    },
    agentSessions: () => mgr.table.listSessions().filter((s) => s.appId !== null),
    async dispose() {
      await timers.settle()
      await mgr.tenure.disposeAll()
      await rt.dispose()
      await timers.settle()
      store.close()
      timers.close()
      rmSync(root, { recursive: true, force: true })
    },
  }
  made.w = w
  return w
}
