import { wireHostMail } from './host-mail.test-helpers.js'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExternalAppInfo, PermissionPreset, SessionInfo, ToolName } from '@cc/protocol'
import type { AgentAdapter } from '../adapters/contract.js'
import { ClaudeAdapter } from '../adapters/claude/index.js'
import { CodexAdapter } from '../adapters/codex/index.js'
import { ExternalApps } from '../apps/external/runtime.js'
import { Store } from '../dev-services/store.js'
import { createRpcHandler } from '../rpc.js'
import { HostSessionManager } from '../host-session-manager.js'
import { plantOldCoordinator } from './old-coordinator.test-helpers.js'
import { trustedProject } from './trusted-project.test-helpers.js'

/**
 * The setting files a tool receives per session (M4 decision 3, #92/#152) — kind × project trust × preset, both when created
 * and when woken up. assistant, coordinating session: no files at all (Claude's `settingSources: []`, Codex turns off its store
 * layer); worker, worktree agent, a project app's building session, an agent a project app assigned (D-1): exactly that
 * project's trust; a user-folder app's building session: trusted, that folder is the user's own; an agent a user-folder app
 * assigned (D-1): only the person's own settings, as the app wrote the text and a worker can write the folder (assistantHome).
 * A real manager spins up a real adapter with only the tool mocked (Claude's SDK `query` and Codex's app-server client record
 * what they received): the test checks what the tool received; what the CLI reads from it is measured by
 * adapters/claude/project-trust.test.ts (the SDK's merge engine) and scripts/probe-project-trust.mts (the real CLI).
 */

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
          // An event must arrive before the manager records the conversation id — otherwise the next wake would not be a real resume
          await new Promise((r) => setTimeout(r, 0))
          yield { type: 'system', subtype: 'status', status: null }
          await new Promise(() => {}) // the session stays alive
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
        /*
         * A thread is only resumable after its first turn (#524), and the manager records its id from the events
         * that turn sends — a first turn stands in for that, as the Claude mock's init does above
         */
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

/**
 * The conversation list and history read the tool's own store (~/.claude's conversation files,
 * the codex app-server) — what this test checks is only the options at spawn time. Without them,
 * the manager treats it as "unknown" and does not block waking up (externalIndexOf).
 */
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
let mgr: HostSessionManager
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
    // No gap between Claude starts: on Windows the adapter spaces them 1.5 s apart (#353), and each case here starts
    // seven sessions, which went past the test's 5 s on the Windows CI job (#14)
    ['claude', offline(new ClaudeAdapter({ startGapMs: 0 }))],
    ['codex', offline(new CodexAdapter())],
  ])
  rt = new ExternalApps({ projects: () => store.projects.projectRoots(), dataRoot, reservedIds: ['control'], builderBusy: (ref) => mgr.appSessions.builderBusy(ref) })
  rt.refresh()
  openManager()
  projectId = (await trustedProject(rpc, repo)).id
})

/** A host over the store as it is now — again, for a session only an older build could have made */
function openManager(): void {
  mgr = new HostSessionManager(store, adapters, () => {}, () => ({ url: 'ws://127.0.0.1:5999', token: 'tok' }), { worktreeRoot: join(root, 'worktrees') })
  mgr.prLookup = async () => null
  // The host's mail, as main.ts wires it: a start gives its task as mail
  wireHostMail(mgr, store)
  mgr.apps.useExternalApps(rt)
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
  | 'project-app builder'
  | 'user-folder-app builder'
  | 'project-app agent'
  | 'user-folder-app agent'
  | 'start_agent child'
type Files = 'none' | 'user' | 'all'
type Created = { app: ExternalAppInfo; builder: SessionInfo | null; builderError?: string }

/** Decision 3's table — the entire contract this file holds */
const FILES: Record<Kind, (projectTrusted: boolean) => Files> = {
  assistant: () => 'none',
  coordinator: () => 'none',
  worker: (t) => (t ? 'all' : 'user'),
  'worktree agent': (t) => (t ? 'all' : 'user'),
  'project-app builder': (t) => (t ? 'all' : 'user'),
  'user-folder-app builder': () => 'all',
  'project-app agent': (t) => (t ? 'all' : 'user'),
  'user-folder-app agent': () => 'user',
  'start_agent child': (t) => (t ? 'all' : 'user'),
}

/** Stands up a session of that kind through the same path the product uses — right up through the tool's first launch */
const MAKE: Record<Kind, (tool: ToolName) => Promise<string>> = {
  assistant: async (tool) => {
    mgr.assistantSlot.configureAssistant(tool)
    return (await mgr.assistant()).id
  },
  // Nothing creates one since the control app went (#372): one an older build left is opened by a new host and woken
  coordinator: async (tool) => {
    const member = (await rpc('agents.createSession', { projectId, cwd: repo, tool })) as SessionInfo
    const id = plantOldCoordinator(store, { name: 'Crew', memberSessionIds: [member.id], roleAppend: 'Coordinating session', tool })
    await mgr.tenure.disposeAll()
    openManager()
    await mgr.processes.resumeSession(id)
    return id
  },
  worker: async (tool) => ((await rpc('agents.createSession', { projectId, cwd: repo, tool })) as SessionInfo).id,
  // An agent another session started in a new worktree (#561), which took the retired worktree manager's place here
  'worktree agent': async (tool) => {
    const parent = ((await rpc('agents.createSession', { projectId, cwd: repo, tool })) as SessionInfo).id
    return (await mgr.createSession({ projectId, cwd: repo, tool, permissionPreset: 'normal', worktree: true, askedBy: parent })).id
  },
  'project-app builder': async (tool) => {
    return ((await rpc('apps.create', { projectId, id: 'notes', name: 'Notes', tool })) as Created).builder!.id
  },
  /*
   * A new app without a project is a project of its own now (#1141), so a user-folder app is one still listed there (an
   * approved MCP server before the host moves it, or one it could not move); its builder is stood up the same way
   */
  'user-folder-app builder': async (tool) => {
    rt.installUserApp({ id: 'timer', name: 'Timer', description: 'a user-folder app', server: { command: 'node', args: ['server.mjs'] } })
    return ((await rpc('apps.createBuilder', { appId: 'timer', projectId: null, tool })) as SessionInfo).id
  },
  'project-app agent': (tool) => appAgent(tool, projectId, 'notes'),
  'user-folder-app agent': (tool) => appAgent(tool, null, 'timer'),
  'start_agent child': async (tool) => {
    adapters.get(tool)!.detect = async () => ({ tool, installed: true, loggedIn: true, detail: 'test' })
    store.permissions.setProjectConsent(projectId, projectId, 'agents')
    const caller = await MAKE.worker(tool)
    const result = await mgr.startAgent(caller, { task: 'look around', tool })
    expect(result.ok).toBe(true)
    return mgr.listSessions().find((s) => s.askedBy === caller)!.id
  },
}

/**
 * An agent an app assigned (M4 D-1) — stood up through the same door the intermediary calls
 * (`runAppAgent`). The id is received the moment the session stands up, and the turn is never
 * finished (the fake tool never answers) — what is checked here is only what it received at
 * launch. The adapter is made to report that it is installed and logged in: Codex is not logged
 * in on this machine, and being logged in is not what this test checks.
 */
async function appAgent(tool: ToolName, appProjectId: string | null, appId: string): Promise<string> {
  const adapter = adapters.get(tool)!
  adapter.detect = async () => ({ tool, installed: true, loggedIn: true, detail: 'test' })
  return new Promise<string>((resolve, reject) => {
    mgr
      .appSessions.runAppAgent(
        { app: { projectId: appProjectId, appId }, appName: `App ${appId}`, tool, prompt: 'look around', callers: [{ kind: 'person' }] },
        { signal: new AbortController().signal, progress: () => {}, onSession: resolve },
      )
      .catch(reject)
  })
}

const PRESETS: PermissionPreset[] = ['safe', 'normal', 'edits', 'auto']
// No defaultMode is configured in these fixtures: normal must request manual approvals explicitly (#578).
const CLAUDE_PERMISSION: Record<PermissionPreset, string> = { safe: 'default', normal: 'default', edits: 'default', auto: 'bypassPermissions' }
const CODEX_PERMISSION: Record<PermissionPreset, string> = { safe: 'untrusted/workspace-write', normal: 'from-settings', edits: 'from-settings', auto: 'never/danger-full-access' }
/** Codex does not turn off the user's ~/.codex per thread — only the store layer can be turned off, so none and user share the same value */
const CODEX_FILES: Record<Files, string> = { none: 'repo-off', user: 'repo-off', all: 'all' }

const settle = () => new Promise((r) => setTimeout(r, 5))
const trustedNow = () => store.projects.projectRoots().find((p) => p.id === projectId)!.trusted

/** One line summarizing what the tool that just launched received — which path (new or resumed), which setting files, which permission */
function launched(tool: ToolName, sessionId: string, preset: PermissionPreset): string {
  const head = `trust=${trustedNow() ? 'yes' : 'no'} preset=${preset}`
  if (tool === 'claude') {
    const o = state.claude.at(-1)!
    // Check the actual query built by the manager for every kind, trust and preset, on start and resume (#569).
    // Under every preset, auto included (the mailbox plan's slice 0)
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
  // A resume (thread/resume) does not carry permissions — what is checked here is the files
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
    // An app's agent and builder start under auto, the default a new session gets (owner decision 2026-11-05); the rest here name normal
    const born: PermissionPreset = kind.endsWith('app agent') || kind.endsWith('app builder') ? 'auto' : 'normal'
    const seen = [launched(tool, id, born)]
    const want = [expected(tool, kind, trustedNow(), born, 'new')]
    // A session whose files follow its project's trust is one of that project: it does not wake while the project is untrusted (#2643)
    const ofProject = FILES[kind](true) !== FILES[kind](false)
    for (const trusted of [false, true]) {
      await rpc('projects.setTrusted', { projectId, trusted })
      if (!trusted && ofProject) {
        expect(await mgr.processes.restartSession(id)).toMatchObject({ resumed: false, reason: expect.stringContaining('starting sessions is refused') })
        continue
      }
      for (const preset of PRESETS) {
        await mgr.updateSettings(id, { permissionPreset: preset })
        // Trust only takes effect the next time it launches — relaunch through the wake path (resumeSession)
        expect((await mgr.processes.restartSession(id)).resumed).toBe(true)
        await settle()
        seen.push(launched(tool, id, preset))
        want.push(expected(tool, kind, trusted, preset, 'resume'))
      }
    }
    expect(seen).toEqual(want)
  })
})
