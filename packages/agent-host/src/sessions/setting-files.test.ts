import { wireHostMail } from './host-mail.test-helpers.js'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PermissionPreset, SessionInfo, ToolName } from '@cc/protocol'
import type { AgentAdapter } from '../adapters/contract.js'
import { ClaudeAdapter } from '../adapters/claude/index.js'
import { CLAUDE_CLI } from '../adapters/claude/recorded.test-helpers.js'
import { CodexAdapter } from '../adapters/codex/index.js'
import { ExternalApps } from '../addons/addons.test-helpers.js'
import { Store } from '../dev-services/store.js'
import { createRpcHandler } from '../rpc.js'
import { testHost, type TestHost } from '../test-host.js'
import { plantOldCoordinator } from './old-coordinator.test-helpers.js'
import { trustedProject } from './trusted-project.test-helpers.js'
import { NO_GIT } from '../adapters/codex/no-git.test-helpers.js'

const state = vi.hoisted(() => ({
  claude: [] as Record<string, unknown>[],
  codex: [] as { method: string; params: Record<string, unknown> }[],
  n: 0,
}))

vi.mock('@anthropic-ai/claude-agent-sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@anthropic-ai/claude-agent-sdk')>()
  return {
    ...actual,
    query: ({ options }: { options: Record<string, unknown> }) => {
      state.claude.push(options)
      const conversation = `claude-${++state.n}`
      return {
        async *[Symbol.asyncIterator]() {
          yield { type: 'system', subtype: 'init', session_id: conversation }
          await new Promise((r) => setTimeout(r, 0))
          yield { type: 'system', subtype: 'status', status: null }
          await new Promise(() => {})
        },
        interrupt: async () => {},
        close: () => {},
        supportedCommands: async () => [],
        getContextUsage: async () => undefined,
      }
    },
  }
})

vi.mock('../adapters/codex/client.js', () => ({
  CodexClient: class {
    constructor(private handlers: { onNotification: (n: { method: string; params?: unknown }) => void }) {}
    request(method: string, params?: Record<string, unknown>): Promise<unknown> {
      state.codex.push({ method, params: params ?? {} })
      if (method === 'thread/start') {
        const threadId = `codex-${++state.n}`
        setTimeout(() => {
          const turn = { id: `${threadId}-turn`, items: [], status: 'completed' }
          this.handlers.onNotification({ method: 'turn/started', params: { threadId, turn: { ...turn, status: 'inProgress' } } })
          this.handlers.onNotification({ method: 'turn/completed', params: { threadId, turn } })
        }, 0)
        return Promise.resolve({ thread: { id: threadId } })
      }
      if (method === 'thread/resume') return Promise.resolve({ thread: { id: params?.threadId } })
      return Promise.resolve({})
    }
    notify(): void {}
    respond(): void {}
    async dispose(): Promise<void> {}
  },
}))

function offline(a: AgentAdapter): AgentAdapter {
  a.listExternalSessions = undefined
  a.readExternalHistory = undefined
  return a
}

let root = ''
let repo = ''
let adapters: Map<ToolName, AgentAdapter>
let store: Store
let rt: ExternalApps
let mgr: TestHost
let rpc: ReturnType<typeof createRpcHandler>
let projectId = ''

beforeEach(async () => {
  state.claude.length = 0
  state.codex.length = 0
  root = realpathSync(mkdtempSync(join(tmpdir(), 'cc-setting-files-')))
  repo = join(root, 'repo')
  const dataRoot = join(root, 'data')
  vi.stubEnv('CC_DATA_DIR', dataRoot)
  mkdirSync(dataRoot)
  execFileSync('git', ['init', '-q', '-b', 'main', repo], { cwd: root })
  store = new Store()
  adapters = new Map<ToolName, AgentAdapter>([
    ['claude', offline(new ClaudeAdapter(CLAUDE_CLI))],
    ['codex', offline(new CodexAdapter({ git: NO_GIT }))],
  ])
  rt = new ExternalApps({ projects: () => store.projects.projectRoots(), dataRoot, reservedIds: ['control'] })
  rt.refresh()
  openManager()
  projectId = (await trustedProject(rpc, repo)).id
})

function openManager(): void {
  mgr = testHost(store, adapters, () => {}, () => ({ url: 'ws://127.0.0.1:5999', token: 'tok' }), { worktreeRoot: join(root, 'worktrees') })
  mgr.merges.prLookup = async () => null
  wireHostMail(mgr, store)
  mgr.apps.attachRuntime(rt)
  rpc = createRpcHandler(mgr, adapters, { externalApps: rt })
}

afterEach(async () => {
  await mgr.tenure.disposeAll()
  await rt.dispose()
  rmSync(root, { recursive: true, force: true })
})

type Kind =
  | 'assistant'
  | 'coordinator'
  | 'worker'
  | 'worktree agent'
  | 'project-app agent'
  | 'user-folder-app agent'
  | 'start_agent child'
type Files = 'none' | 'user' | 'all'

const FILES: Record<Kind, (projectTrusted: boolean) => Files> = {
  assistant: () => 'none',
  coordinator: () => 'none',
  worker: (t) => (t ? 'all' : 'user'),
  'worktree agent': (t) => (t ? 'all' : 'user'),
  'project-app agent': (t) => (t ? 'all' : 'user'),
  'user-folder-app agent': () => 'user',
  'start_agent child': (t) => (t ? 'all' : 'user'),
}

const MAKE: Record<Kind, (tool: ToolName) => Promise<string>> = {
  assistant: async (tool) => {
    mgr.assistantSlot.configureAssistant(tool)
    return (await mgr.assistantSlot.assistant()).id
  },
  coordinator: async (tool) => {
    const member = (await rpc('agents.createSession', { projectId, cwd: repo, tool })) as SessionInfo
    const id = plantOldCoordinator(store, { name: 'Crew', memberSessionIds: [member.id], roleAppend: 'Coordinating session', tool })
    await mgr.tenure.disposeAll()
    openManager()
    await mgr.processes.resumeSession(id)
    return id
  },
  worker: async (tool) => ((await rpc('agents.createSession', { projectId, cwd: repo, tool })) as SessionInfo).id,
  'worktree agent': async (tool) => {
    const parent = ((await rpc('agents.createSession', { projectId, cwd: repo, tool })) as SessionInfo).id
    return (await mgr.starts.createSession({ projectId, cwd: repo, tool, permissionPreset: 'ask', worktree: true, askedBy: parent })).id
  },
  'project-app agent': (tool) => appAgent(tool, projectId, 'notes'),
  'user-folder-app agent': (tool) => appAgent(tool, null, 'timer'),
  'start_agent child': async (tool) => {
    adapters.get(tool)!.detect = async () => ({ tool, installed: true, loggedIn: true, detail: 'test' })
    const caller = await MAKE.worker(tool)
    const result = await mgr.children.start(caller, { task: 'look around', tool })
    expect(result.ok).toBe(true)
    return mgr.table.listSessions().find((s) => s.askedBy === caller)!.id
  },
}

async function appAgent(tool: ToolName, appProjectId: string | null, appId: string): Promise<string> {
  const adapter = adapters.get(tool)!
  adapter.detect = async () => ({ tool, installed: true, loggedIn: true, detail: 'test' })
  vi.spyOn(mgr.mail.view, 'appMail').mockReturnValue('m_task')
  const { sessionId } = await mgr.appsModule.sessions.startAppAgent({ app: { projectId: appProjectId, appId }, appName: `App ${appId}`, tool, task: 'look around', callers: [{ kind: 'person' }] })
  return sessionId
}

const PRESETS: PermissionPreset[] = ['ask', 'auto']
const CLAUDE_PERMISSION: Record<PermissionPreset, string> = { ask: 'default', auto: 'bypassPermissions' }
const CODEX_PERMISSION: Record<PermissionPreset, string> = { ask: 'from-settings', auto: 'never/danger-full-access' }
const CODEX_FILES: Record<Files, string> = { none: 'repo-off', user: 'repo-off', all: 'all' }

const settle = () => new Promise((r) => setTimeout(r, 5))
const trustedNow = () => store.projects.projectRoots().find((p) => p.id === projectId)!.trusted

function launched(tool: ToolName, sessionId: string, preset: PermissionPreset): string {
  const head = `trust=${trustedNow() ? 'yes' : 'no'} preset=${preset}`
  if (tool === 'claude') {
    const o = state.claude.at(-1)!
    expect(o.settings).toMatchObject({ crossSessionInbound: 'refuse' })
    expect(o.disallowedTools).toEqual(expect.arrayContaining(['ListAgents', 'ListPeers']))
    expect((o.env as Record<string, string>).CLAUDE_CODE_HARBOR_KITE).toBe('0')
    expect(o.disallowedTools).not.toContain('SendMessage')
    const sources = JSON.stringify(o.settingSources)
    const files = !('settingSources' in o) ? 'all' : sources === '[]' ? 'none' : sources === '["user"]' ? 'user' : sources
    const permission = String(o.permissionMode)
    return `${head}: ${o.resume ? 'resume' : 'new'} files=${files} permission=${permission}`
  }
  const { method, params } = state.codex.filter((r) => r.method === 'thread/start' || r.method === 'thread/resume').at(-1)!
  const config = params.config as { project_doc_max_bytes?: number; projects?: Record<string, { trust_level?: string }> }
  const doc = config.project_doc_max_bytes
  const cwdTrust = config.projects?.[store.sessions.sessionCwd(sessionId)!]?.trust_level
  const files =
    doc === 0 && cwdTrust === 'untrusted' ? 'repo-off'
    : doc === undefined && config.projects === undefined ? 'all'
    : `doc=${doc ?? 'unset'} cwd-trust=${cwdTrust ?? 'unset'}`
  const permission =
    method === 'thread/resume' ? '' : ` permission=${params.approvalPolicy ? `${String(params.approvalPolicy)}/${String(params.sandbox)}` : 'from-settings'}`
  return `${head}: ${method === 'thread/resume' ? 'resume' : 'new'} files=${files}${permission}`
}

function expected(tool: ToolName, kind: Kind, t: boolean, preset: PermissionPreset, via: 'new' | 'resume'): string {
  const head = `trust=${t ? 'yes' : 'no'} preset=${preset}: ${via}`
  const files = FILES[kind](t)
  if (tool === 'claude') return `${head} files=${files} permission=${CLAUDE_PERMISSION[preset]}`
  return `${head} files=${CODEX_FILES[files]}${via === 'resume' ? '' : ` permission=${CODEX_PERMISSION[preset]}`}`
}

describe.each(['claude', 'codex'] as const)('%s — the session\'s kind decides the setting files (not whether the tool receives them)', (tool) => {
  const kinds = (Object.keys(FILES) as Kind[]).filter((kind) => tool === 'claude' || kind !== 'start_agent child')
  it.each(kinds)('%s: at creation, and again on every wake across trust × preset', async (kind) => {
    const id = await MAKE[kind](tool)
    await settle()
    const born: PermissionPreset = kind.endsWith('app agent') || kind === 'assistant' ? 'auto' : 'ask'
    const seen = [launched(tool, id, born)]
    const want = [expected(tool, kind, trustedNow(), born, 'new')]
    const ofProject = FILES[kind](true) !== FILES[kind](false)
    for (const trusted of [false, true]) {
      await rpc('projects.setTrusted', { projectId, trusted })
      if (!trusted && ofProject) {
        expect(await mgr.processes.restartSession(id)).toMatchObject({ resumed: false, reason: expect.stringContaining('starting sessions is refused') })
        continue
      }
      for (const preset of PRESETS) {
        await mgr.sessionSettings.updateSettings(id, { permissionPreset: preset })
        expect((await mgr.processes.restartSession(id)).resumed).toBe(true)
        await settle()
        seen.push(launched(tool, id, preset))
        want.push(expected(tool, kind, trusted, preset, 'resume'))
      }
    }
    expect(seen).toEqual(want)
  })
})
