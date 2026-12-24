import { tmpdir } from 'node:os'
import { mkdtemp, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { setupOfDetection, type AdapterCapabilities, type NormalizedEvent, type ToolDescriptor, type UsageSnapshot } from '@cc/protocol'
import { dataRoot } from '../../data-dir.js'
import { whichTool } from '../../env-path.js'
import { toolExecutable, toolLaunch, type ToolLaunch } from '../../tool-launch.js'
import { installedCliVersion } from '../../kernel/cli-version.js'
import { claudeAutoCompactWindow } from './sdk-query.js'
import { claudeApiUrl } from './api-url.js'
import { ClaudeLinks, ClaudePlaceholderError, windowsStart, type ExeFs } from './exe-link.js'
import { StartGate } from './start-gate.js'
import { deleteClaudeSession, listClaudeSessions, readClaudeHistory } from './history.js'
import { accountFingerprint, readUsageFromAny, UNSUPPORTED, type UsageQuery } from './usage.js'
import { readClaudeModels, type ModelQuery } from './models.js'
import { NO_SESSION_FOR_MODELS, notLoggedInHere, type AgentAdapter, type CreateSessionOpts, type DetectResult, type EventSink, type SessionHandle } from '../contract.js'
import { raceTimeout } from '../../timing.js'
import { liveQueries, probeIds, querySessions } from './live-queries.js'
import { ClaudeSession, type ClaudeLaunch } from './session.js'
import { personsDefaultMode } from './permissions.js'
import { CLAUDE_SURFACE } from './surface.js'
import { CLAUDE_SUBAGENT_TOOL } from './centralu-mcp.js'
import { STOP_CONFIRM_MS } from '../core/ledger.js'
import { execText } from '../../os/exec.js'
import { realOs } from '../../os/real.js'
import type { ToolRecords } from '../folder-records.js'
import { stillOld, updateItself, type UpdateRun } from '../self-update.js'
import { claudeRecords } from './folder-records.js'
import { claudeConfigDir } from './lsp-plugins.js'
import { CLAUDE_DESCRIPTOR } from './descriptor.js'
import { ToolSignIn } from '../core/sign-in.js'
import { CLAUDE_SIGN_IN_WAYS, claudeSignIn } from './sign-in.js'

export { personsDefaultMode }


const CLAUDE_PACKAGE = '@anthropic-ai/claude-code'
const PROBE_USAGE_MS = 20_000
const PROBE_USAGE_RETRY_MS = 500
const ACCOUNT_CACHE_MS = 60_000
const PROBE_CACHE_MS = 5 * 60_000
const PROBE_DIR_PREFIX = 'centralu-usage-probe-'
const PROBE_DIR_STALE_MS = 10 * 60_000
const PROBE_EXIT_WAIT_MS = 10_000

async function claudeAuthStatus(bin: ToolLaunch): Promise<unknown> {
  let out = ''
  try {
    out = (await execText(bin.command, [...bin.args, 'auth', 'status', '--json'], { timeoutMs: 5000 })).stdout
  } catch (e) {
    out = typeof (e as { stdout?: unknown }).stdout === 'string' ? (e as { stdout: string }).stdout : ''
  }
  try {
    return JSON.parse(out) as unknown
  } catch {
    return null
  }
}

async function claudeLoggedIn(bin: ToolLaunch): Promise<boolean> {
  const flag = (await claudeAuthStatus(bin) as { loggedIn?: unknown } | null)?.loggedIn
  return typeof flag === 'boolean' ? flag : true
}

async function sweepProbeDirs(now = Date.now()): Promise<void> {
  try {
    const root = tmpdir()
    for (const name of await readdir(root)) {
      if (!name.startsWith(PROBE_DIR_PREFIX)) continue
      const path = join(root, name)
      const old = await stat(path).then((s) => now - s.mtimeMs > PROBE_DIR_STALE_MS, () => false)
      if (old) await realOs().files.promises.rm(path, { recursive: true, force: true }).catch(() => {})
    }
  } catch {}
}

export type ClaudeAdapterOptions = {
  platform?: NodeJS.Platform
  dataRoot?: () => string
  executable?: () => string | null
  fs?: ExeFs
  startGapMs?: number
  retryDelay?: () => number
  exitGraceMs?: number
  stopConfirmMs?: number
  probeAskMs?: number
  probeRetryMs?: number
  userSettings?: boolean
}

const WINDOWS_START_GAP_MS = 1500


export class ClaudeAdapter implements AgentAdapter {
  readonly tool = 'claude' as const
  apiUrl(): Promise<string> {
    return claudeApiUrl()
  }
  readonly contextAtRequest = true
  readonly quietInput = true
  readonly cacheBilling = 'anthropic' as const
  readonly surface = CLAUDE_SURFACE
  private readonly launch: ClaudeLaunch
  private readonly probeAskMs: number
  private readonly probeRetryMs: number
  readonly setup = new ToolSignIn({
    label: CLAUDE_DESCRIPTOR.label,
    ways: CLAUDE_SIGN_IN_WAYS,
    run: claudeSignIn(
      () => this.statusLaunch(),
      () => {
        this.accountCache = null
        this.probed = null
      },
    ),
  })

  constructor(options: ClaudeAdapterOptions = {}) {
    const platform = options.platform
    const windows = windowsStart(platform)
    const executable = options.executable ?? (() => toolExecutable('claude'))
    this.launch = {
      windows,
      executable,
      links: new ClaudeLinks({ platform, root: options.dataRoot ?? dataRoot, fs: options.fs }),
      gate: new StartGate(options.startGapMs ?? (windows ? WINDOWS_START_GAP_MS : 0)),
      retryDelay: options.retryDelay ?? (() => 3000 + Math.floor(Math.random() * 3000)),
      closing: new Set(),
      exitGraceMs: options.exitGraceMs ?? 1500,
      stopConfirmMs: options.stopConfirmMs ?? STOP_CONFIRM_MS,
      userSettings: options.userSettings ?? true,
    }
    this.probeAskMs = options.probeAskMs ?? PROBE_USAGE_MS
    this.probeRetryMs = options.probeRetryMs ?? PROBE_USAGE_RETRY_MS
    if (windows) {
      this.launch.links.keep(executable())
      this.launch.links.sweep()
    }
  }

  readonly descriptor: ToolDescriptor = CLAUDE_DESCRIPTOR
  static readonly liveQueries = liveQueries
  static readonly probeIds = probeIds
  static readonly querySessions = querySessions
  static get lastQuery(): (UsageQuery & ModelQuery) | null {
    let last: (UsageQuery & ModelQuery) | null = null
    for (const q of ClaudeAdapter.liveQueries) last = q
    return last
  }
  windowCeilingFor(autoCompactTokens: number): number {
    return claudeAutoCompactWindow(autoCompactTokens)
  }
  compactCommand(focus: string | null): string {
    return focus ? `/compact ${focus}` : '/compact'
  }
  readonly capabilities: AdapterCapabilities = {
    approvals: true,
    contextUsage: 'exact',
    resume: true,
    autoTitle: true,
    attachments: ['image', 'file'],
    verbosities: [],
    exclusiveWriter: false,
    backgroundTasks: true,
    toolDeferral: true,
    instructionChannel: 'server',
    processModel: 'per-session',
    builtInSubagents: true,
    subagentTool: CLAUDE_SUBAGENT_TOOL,
    peerMessaging: true,
    midTurnInput: true,
    sleep: true,
  }

  launchSettingsFingerprint(settings: import('../contract.js').LaunchSettings): string {
    return JSON.stringify({ v: settings.permissionPreset === 'auto' ? 3 : 2, cwd: settings.cwd, permission: settings.permissionPreset, trusted: !!settings.projectTrusted, noSettings: !!settings.noSettingFiles, ...(settings.noCodeIntelligence ? { noLsp: true } : {}) })
  }

  async detect(): Promise<DetectResult> {
    const path = whichTool('claude')
    try {
      let launch: ToolLaunch
      try {
        launch = await this.statusLaunch()
      } catch (err) {
        if (!(err instanceof ClaudePlaceholderError)) throw err
        return { tool: 'claude', installed: false, loggedIn: false, detail: err.message, setup: this.setup.detected(setupOfDetection(false, false)) }
      }
      const { stdout } = await execText(launch.command, [...launch.args, '--version'], { timeoutMs: 5000 })
      const version = `${stdout.trim()} · ${path ?? 'PATH'}`
      const loggedIn = await claudeLoggedIn(launch)
      return {
        tool: 'claude',
        installed: true,
        loggedIn,
        detail: loggedIn ? version : `${version} · login required`,
        setup: this.setup.detected(setupOfDetection(true, loggedIn)),
      }
    } catch {
      return {
        tool: 'claude',
        installed: false,
        loggedIn: false,
        detail: 'claude CLI not found (check with `which claude` in a terminal)',
        setup: this.setup.detected(setupOfDetection(false, false)),
      }
    }
  }

  readonly npm = { package: CLAUDE_PACKAGE, path: () => whichTool('claude'), notWithPnpm: 'it goes to npm and leaves the copy installed with pnpm old' }

  installedVersion(): Promise<string | null> {
    return installedCliVersion('claude', CLAUDE_PACKAGE)
  }

  async update(run: UpdateRun): Promise<string | null> {
    if (!whichTool('claude')) return null
    const { command, args } = toolLaunch('claude')
    const version = () => this.installedVersion()
    const before = await version()
    const why = await updateItself({ launch: { command, args: [...args, 'update'] }, run, version, failedAnyway: /Successfully updated/ })
    if (why !== 'Successfully updated') return why
    return before === null ? null : stillOld(await version())
  }

  folderRecords(): ToolRecords {
    return claudeRecords(realOs(), claudeConfigDir())
  }

  listExternalSessions(cwd: string, limit: number) {
    return listClaudeSessions(cwd, limit)
  }

  deleteExternalConversation(externalId: string, cwd: string) {
    return deleteClaudeSession(externalId, cwd)
  }

  async listUsage() {
    const live = [...ClaudeAdapter.liveQueries].reverse()
    if (live.length > 0) return readUsageFromAny(live.map((query) => ({ query, sessionId: ClaudeAdapter.querySessions.get(query) ?? null })))
    if (this.probed && Date.now() - this.probed.at < PROBE_CACHE_MS) {
      if (this.probed.failure) throw this.probed.failure
      return this.probed.snapshot!
    }
    return (this.probing ??= this.probeUsage().finally(() => (this.probing = null)))
  }
  private probing: Promise<UsageSnapshot> | null = null
  private probed: { at: number; snapshot?: UsageSnapshot; failure?: Error } | null = null
  private swept = false

  private async probeUsage(): Promise<UsageSnapshot> {
    try {
      const snapshot = await this.runProbe()
      this.probed = { at: Date.now(), snapshot }
      return snapshot
    } catch (e) {
      const failure = e instanceof Error ? e : new Error(String(e))
      this.probed = { at: Date.now(), failure }
      console.error(`[usage] claude: a probe session could not read usage: ${failure.message}`)
      throw failure
    }
  }

  private async runProbe(): Promise<UsageSnapshot> {
    if ((await this.account()).loggedIn === false) throw new Error(notLoggedInHere('Claude Code'))
    if (!this.swept) {
      this.swept = true
      await sweepProbeDirs()
    }
    const dir = await mkdtemp(join(tmpdir(), PROBE_DIR_PREFIX))
    const sessionId = `usage-probe-${randomUUID()}`
    ClaudeAdapter.probeIds.add(sessionId)
    let probe: ClaudeSession | null = null
    try {
      probe = (await this.createSession({ sessionId, cwd: dir, permissionPreset: 'ask', noSettingFiles: true, noCodeIntelligence: true }, () => {})) as ClaudeSession
      const until = Date.now() + this.probeAskMs
      let failure: unknown
      for (;;) {
        const query = probe.usageQuery
        if (query) {
          try {
            return await readUsageFromAny([{ query, sessionId }], { log: () => {} })
          } catch (e) {
            failure = e
            if (e instanceof Error && e.message === UNSUPPORTED) break
          }
        }
        if (Date.now() >= until) break
        await new Promise((r) => setTimeout(r, this.probeRetryMs))
      }
      throw failure instanceof Error ? failure : new Error('Claude Code did not answer a usage reading in time')
    } finally {
      await probe?.dispose().catch(() => {})
      if (probe) await raceTimeout(probe.ended, PROBE_EXIT_WAIT_MS, undefined)
      ClaudeAdapter.probeIds.delete(sessionId)
      await realOs().files.promises.rm(dir, { recursive: true, force: true }).catch(() => {})
    }
  }

  async account(): Promise<{ loggedIn: boolean | null; fingerprint: string | null }> {
    if (this.accountCache && Date.now() - this.accountCache.at < ACCOUNT_CACHE_MS) return this.accountCache.value
    let value: { loggedIn: boolean | null; fingerprint: string | null }
    try {
      const status = await claudeAuthStatus(await this.statusLaunch())
      const flag = (status as { loggedIn?: unknown } | null)?.loggedIn
      value = { loggedIn: typeof flag === 'boolean' ? flag : null, fingerprint: accountFingerprint(status) }
    } catch {
      value = { loggedIn: null, fingerprint: null }
    }
    this.accountCache = { value, at: Date.now() }
    return value
  }
  private accountCache: { value: { loggedIn: boolean | null; fingerprint: string | null }; at: number } | null = null

  private async statusLaunch(): Promise<ToolLaunch> {
    const exe = this.launch.windows ? this.launch.executable() : null
    if (exe && /\.exe$/i.test(exe)) return { command: (await this.launch.links.ensure(exe)).path, args: [] }
    return toolLaunch('claude')
  }

  async listModels(onInstalledCli?: readonly string[]) {
    const q = onInstalledCli ? [...ClaudeAdapter.liveQueries].findLast((query) => onInstalledCli.includes(ClaudeAdapter.querySessions.get(query) ?? '')) : ClaudeAdapter.lastQuery
    if (!q) throw new Error(NO_SESSION_FOR_MODELS)
    return readClaudeModels(q)
  }

  readExternalHistory(externalId: string, cwd: string, limit: number) {
    return readClaudeHistory(externalId, cwd, limit)
  }

  async createSession(opts: CreateSessionOpts, emit: EventSink): Promise<SessionHandle> {
    const s = new ClaudeSession(opts.sessionId, opts, emit, this.launch)
    await s.start()
    return s
  }

  async settle(): Promise<void> {
    if (!this.launch.windows || this.launch.closing.size === 0) return
    await raceTimeout(Promise.allSettled([...this.launch.closing]), this.launch.exitGraceMs, undefined)
  }
}

export type { NormalizedEvent }
