import type { ModelOption, ToolName } from '@cc/protocol'
import type {
  AgentAdapter,
  AgentProcess,
  LimitsAnswer,
  AgentSpawnSpec,
  CreateSessionOpts,
  EventSink,
  ExternalSessionSummary,
  HistoryMessage,
  LaunchSettings,
  LocalUsage,
  SessionHandle,
  ToolSetupControl,
} from '../contract.js'
import { listConversations, readConversation } from './conversations.js'
import { withAcpLookup, type AcpLookup } from './lookup.js'
import { lastLines } from '../history-events.js'
import type { UpdateRun } from '../self-update.js'
import { spawnLocalAgent } from '../local-process.js'
import { launchedIn, newLookupId, type AcpProfile } from './profile.js'
import { STOP_CONFIRM_MS } from '../core/ledger.js'
import { toolNotInstalled } from '../core/tool-process.js'
import { AcpSession } from './session.js'

export abstract class AcpAdapter implements AgentAdapter {
  abstract readonly tool: ToolName

  constructor(
    protected readonly profile: AcpProfile,
    private readonly spawn: (spec: AgentSpawnSpec) => AgentProcess = spawnLocalAgent,
    private readonly stopConfirmMs = STOP_CONFIRM_MS,
  ) {
    const listUsage = profile.listUsage?.bind(profile)
    if (listUsage) this.listUsage = listUsage
    if (profile.usageReadStartsAProcess) this.usageReadStartsAProcess = true
    const localUsage = profile.localUsage?.bind(profile)
    if (localUsage) this.localUsage = localUsage
    const sweep = profile.sweepSessionFiles?.bind(profile)
    if (sweep) this.sweepSessionFiles = (kept) => sweep((id) => this.lookupsRunning.has(id) || kept(id))
    const listModels = profile.listModels?.bind(profile)
    if (listModels) this.listModels = listModels
    const update = profile.update?.bind(profile)
    if (update) this.update = update
    if (profile.setup) this.setup = profile.setup
    if (profile.takesCompactPoint) this.takesCompactPoint = true
  }

  readonly readCostsAProcess = true

  launchSettingsFingerprint(settings: LaunchSettings): string {
    return JSON.stringify({ v: 1, cwd: settings.cwd, trusted: !!settings.projectTrusted, noSettings: !!settings.noSettingFiles })
  }

  listExternalSessions(cwd: string, limit: number): Promise<ExternalSessionSummary[]> {
    return once(this.listing, `${cwd}:${limit}`, () => this.lookup(cwd, (l) => listConversations(l, this.profile.descriptor.label, cwd, limit)))
  }

  readExternalHistory(externalId: string, cwd: string, limit: number): Promise<HistoryMessage[]> {
    const kept = this.replays.get(externalId)
    if (kept) {
      this.replays.delete(externalId)
      return Promise.resolve(lastLines(kept, limit))
    }
    return once(this.reading, `${externalId}:${cwd}:${limit}`, () =>
      this.lookup(cwd, (l) => readConversation(l, this.profile.descriptor.label, this.profile.shape, externalId, cwd, limit)),
    )
  }

  private readonly replays = new Map<string, HistoryMessage[]>()
  private readonly listing = new Map<string, Promise<ExternalSessionSummary[]>>()
  private readonly reading = new Map<string, Promise<HistoryMessage[]>>()
  private readonly lookupsRunning = new Set<string>()

  private async lookup<T>(cwd: string, fn: (lookup: AcpLookup) => Promise<T>): Promise<T> {
    const id = newLookupId()
    this.lookupsRunning.add(id)
    try {
      return await withAcpLookup({ profile: this.profile, spawn: this.spawn, cwd, id }, fn)
    } finally {
      this.lookupsRunning.delete(id)
    }
  }

  readonly listUsage?: () => Promise<LimitsAnswer>

  readonly usageReadStartsAProcess?: true

  readonly localUsage?: (ask?: { settle?: boolean; seed?: LocalUsage }) => Promise<LocalUsage>

  readonly listModels?: () => Promise<ModelOption[]>

  readonly update?: (run: UpdateRun) => Promise<string | null>

  readonly setup?: ToolSetupControl

  readonly takesCompactPoint?: true

  readonly sweepSessionFiles?: (kept: (sessionId: string) => boolean) => Promise<void>

  get npm() {
    return this.profile.npm
  }

  get descriptor() {
    return this.profile.descriptor
  }

  get contextAtRequest() {
    return this.profile.shape?.windows !== undefined
  }

  get capabilities() {
    return this.profile.capabilities
  }

  get surface() {
    return this.profile.surface
  }

  detect() {
    return this.profile.detect()
  }

  installedVersion() {
    return this.profile.installedVersion()
  }

  async createSession(opts: CreateSessionOpts, emit: EventSink): Promise<SessionHandle> {
    const label = this.profile.descriptor.label
    const launch = await this.profile.launch(opts)
    if (!launch) throw toolNotInstalled(label, this.profile.descriptor.install)
    const spec = launchedIn(launch, opts.cwd)
    const shape = this.profile.shape
    const session = new AcpSession(opts, emit, {
      label,
      spec,
      start: { spawn: opts.spawn ?? this.spawn, ...(shape?.stderrLine ? { stderrLine: (l: string) => shape.stderrLine?.(l) ?? null } : {}) },
      install: this.profile.descriptor.install,
      login: this.profile.descriptor.login,
      version: () => this.profile.installedVersion(),
      stopConfirmMs: this.stopConfirmMs,
      ...(this.profile.infersCompaction ? { infersCompaction: true } : {}),
      ...(this.takesCompactPoint && opts.autoCompactShare ? { compactShare: opts.autoCompactShare } : {}),
      ...(shape ? { shape } : {}),
      ...(launch.signInWanted ? { signInWanted: launch.signInWanted } : {}),
      capabilities: this.profile.capabilities,
      replays: {
        keep: (externalId, lines) => void this.replays.set(externalId, lines),
        drop: (externalId, lines) => {
          if (this.replays.get(externalId) === lines) this.replays.delete(externalId)
        },
      },
    })
    try {
      await session.ready
    } catch (err) {
      await session.dispose().catch(() => {})
      throw err
    }
    return session
  }
}

function once<T>(asked: Map<string, Promise<T>>, key: string, run: () => Promise<T>): Promise<T> {
  const waiting = asked.get(key)
  if (waiting) return waiting
  const answer = run().finally(() => asked.delete(key))
  asked.set(key, answer)
  return answer
}
