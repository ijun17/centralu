import { statSync } from 'node:fs'
import { join } from 'node:path'
import { setupOfDetection, type AdapterCapabilities, type ToolDescriptor } from '@cc/protocol'
import { whichTool } from '../../env-path.js'
import { toolCommand, toolLaunch } from '../../tool-launch.js'
import { execTool } from '../../tool-run.js'
import { installedCliVersion, newerOnNpm } from '../../kernel/cli-version.js'
import { stillOld, updateItself, type UpdateRun } from '../self-update.js'
import type { AgentAdapter, AgentProcess, AgentSpawnSpec, CreateSessionOpts, DetectResult, EventSink, SessionHandle } from '../contract.js'
import { openInBrowser } from '../../os/open-browser.js'
import { realOs } from '../../os/real.js'
import { ToolSignIn } from '../core/sign-in.js'
import { withCodexClient } from './short-lived.js'
import { CODEX_SIGN_IN_WAYS, codexSignIn } from './sign-in.js'
import { CODEX_DESCRIPTOR } from './descriptor.js'
import { codexHome } from './home.js'
import { codexApiUrl } from './api-url.js'
import { lastCompactSummary as rolloutLastCompactSummary } from './rollout.js'
import type { Verbosity } from './generated/Verbosity.js'
import { listCodexThreads, readCodexHistory } from './history.js'
import { readCodexUsage } from './usage-client.js'
import { listCodexModels } from './models.js'
import { raceTimeout } from '../../timing.js'
import { CodexSession, LAZY_RESUME_WAIT_MS } from './session.js'
import { CODEX_SURFACE } from './surface.js'
import { CODEX_SUBAGENT_TOOL, NO_ROLLOUT } from './thread-open.js'
import { CODEX_TOOL_TIMEOUT_SEC, permissionOptionsFor, repoFilesConfig } from './launch-config.js'
import type { SandboxGit } from './sandbox.js'

export { CODEX_TOOL_TIMEOUT_SEC, LAZY_RESUME_WAIT_MS, repoFilesConfig }


const CODEX_PACKAGE = '@openai/codex'

const CODEX_VERBOSITIES = ['low', 'medium', 'high'] as const satisfies readonly Verbosity[]
type MissingVerbosity = Exclude<Verbosity, (typeof CODEX_VERBOSITIES)[number]>
const _allVerbositiesListed: MissingVerbosity extends never ? true : never = true
void _allVerbositiesListed

function signInFileStamp(path: string): string | undefined {
  const stat = statSync(path, { throwIfNoEntry: false })
  return stat ? String(stat.mtimeMs) : undefined
}

export class CodexAdapter implements AgentAdapter {
  readonly tool = 'codex' as const
  readonly setup: ToolSignIn
  constructor(private readonly deps: { git: SandboxGit; spawn?: (spec: AgentSpawnSpec) => AgentProcess; openUrl?: (url: string) => void }) {
    this.setup = new ToolSignIn({
      label: CODEX_DESCRIPTOR.label,
      ways: CODEX_SIGN_IN_WAYS,
      run: codexSignIn({ openUrl: deps.openUrl ?? openInBrowser, ...(deps.spawn ? { spawn: deps.spawn } : {}) }),
    })
  }
  apiUrl(): Promise<string> {
    return codexApiUrl()
  }
  readonly takesCompactPoint = true
  readonly cacheBilling = 'openai' as const
  readonly contextAtRequest = true
  readonly surface = CODEX_SURFACE

  readonly descriptor: ToolDescriptor = CODEX_DESCRIPTOR

  readonly capabilities: AdapterCapabilities = {
    approvals: true,
    contextUsage: 'exact',
    resume: true,
    autoTitle: true,
    attachments: ['image', 'file'],
    verbosities: [...CODEX_VERBOSITIES],
    exclusiveWriter: true,
    backgroundTasks: true,
    toolDeferral: false,
    instructionChannel: 'developer',
    processModel: 'per-session',
    builtInSubagents: true,
    subagentTool: CODEX_SUBAGENT_TOOL,
    peerMessaging: false,
    midTurnInput: true,
    sleep: true,
  }

  launchSettingsFingerprint(settings: import('../contract.js').LaunchSettings): string {
    return JSON.stringify({ v: 2, cwd: settings.cwd, permission: settings.permissionPreset, sandbox: permissionOptionsFor(settings.permissionPreset).sandbox, trusted: !!settings.projectTrusted, noSettings: !!settings.noSettingFiles })
  }

  readonly npm = { package: CODEX_PACKAGE, path: () => whichTool('codex') }

  installedVersion(): Promise<string | null> {
    return installedCliVersion('codex', CODEX_PACKAGE)
  }

  async update(run: UpdateRun): Promise<string | null> {
    if (!whichTool('codex')) return null
    const installed = await this.installedVersion()
    if (!installed) return 'Centralu could not read its version'
    const newer = await newerOnNpm(CODEX_PACKAGE, installed)
    if (!newer) return null
    if (!newer.ok) return newer.reason
    const { command, args } = toolLaunch('codex')
    const why = await updateItself({ launch: { command, args: [...args, 'update'] }, run, version: () => this.installedVersion() })
    return why ?? ((await this.installedVersion()) === installed ? stillOld(installed) : null)
  }

  async detect(): Promise<DetectResult> {
    const path = whichTool('codex')
    try {
      const { stdout } = await execTool('codex', ['--version'], { timeoutMs: 5000 })
      const version = `${stdout.trim()} · ${path ?? 'PATH'}`
      const signInStamp = signInFileStamp(join(codexHome(), 'auth.json'))
      const loggedIn = signInStamp !== undefined
      return {
        tool: 'codex',
        installed: true,
        loggedIn,
        detail: loggedIn ? version : `${version} · login required`,
        setup: this.setup.detected(setupOfDetection(true, loggedIn), signInStamp),
        ...(signInStamp === undefined ? {} : { signInStamp }),
      }
    } catch {
      return {
        tool: 'codex',
        installed: false,
        loggedIn: false,
        detail: 'codex CLI not found (check with `which codex` in a terminal)',
        setup: this.setup.detected(setupOfDetection(false, false)),
      }
    }
  }

  listExternalSessions(cwd: string, limit: number) {
    return listCodexThreads(cwd, limit, toolCommand('codex'))
  }

  async deleteExternalConversation(externalId: string): Promise<void> {
    await withCodexClient({ cwd: realOs().env.home, command: toolCommand('codex') }, async (client) => {
      try {
        await client.request('thread/delete', { threadId: externalId })
      } catch (e) {
        if (!NO_ROLLOUT.test((e as Error).message)) throw e
      }
    })
  }

  async lastCompactSummary(externalId: string): Promise<string | null> {
    return rolloutLastCompactSummary(externalId)
  }

  async listUsage() {
    return readCodexUsage(toolCommand('codex'), this.deps.spawn)
  }

  async listModels() {
    return listCodexModels(toolCommand('codex'))
  }

  readExternalHistory(externalId: string, cwd: string, limit: number) {
    return readCodexHistory(externalId, cwd, limit, toolCommand('codex'))
  }

  async createSession(opts: CreateSessionOpts, emit: EventSink): Promise<SessionHandle> {
    const session = new CodexSession(opts, emit, this.deps.git)
    if (opts.resumeExternalId) {
      session.externalId = opts.resumeExternalId
      const outcome = await raceTimeout(
        session.ready.then(
          () => 'ready' as const,
          (err: unknown) => ({ err }),
        ),
        LAZY_RESUME_WAIT_MS,
        'pending' as const,
      )
      if (outcome === 'pending') {
        session.watchBackgroundStart()
        return session
      }
      if (outcome !== 'ready') {
        await session.dispose().catch(() => {})
        throw outcome.err
      }
      return session
    }
    try {
      await session.ready
    } catch (err) {
      await session.dispose().catch(() => {})
      throw err
    }
    return session
  }
}
