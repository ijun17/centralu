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
  LocalUsage,
  ProcessSource,
  SessionHandle,
} from '../contract.js'
import { forkConversation, listConversations, readConversation } from './conversations.js'
import { withAcpLookup, type AcpLookup } from './lookup.js'
import { toolResultEvent } from '../tool-result.js'
import { spawnLocalAgent } from '../local-process.js'
import type { AcpProfile } from './profile.js'
import { STOP_CONFIRM_MS } from '../core/ledger.js'
import { endToolProcess, toolNotInstalled } from '../core/tool-process.js'
import { AcpSession } from './session.js'
import type { ToolCallFields } from './wire.js'

/**
 * The generic ACP client adapter (docs/plans/acp-adapter.md): one agent process per session, spawned as a child of
 * this host, and a short-lived one per lookup outside a session (`lookup.ts`). A tool's adapter is this class with its profile and its own `tool` name; nothing here names a tool.
 */
export abstract class AcpAdapter implements AgentAdapter {
  abstract readonly tool: ToolName

  constructor(
    protected readonly profile: AcpProfile,
    private readonly spawn: (spec: AgentSpawnSpec) => AgentProcess = spawnLocalAgent,
    private readonly stopConfirmMs = STOP_CONFIRM_MS,
  ) {
    // Only what the profile reads: `listUsage` absent is the one definition of a tool that reports no limits
    const listUsage = profile.listUsage?.bind(profile)
    if (listUsage) this.listUsage = listUsage
    const localUsage = profile.localUsage?.bind(profile)
    if (localUsage) this.localUsage = localUsage
    const sweep = profile.sweepSessionFiles?.bind(profile)
    if (sweep) this.sweepSessionFiles = sweep
    const listModels = profile.listModels?.bind(profile)
    if (listModels) this.listModels = listModels
    if (profile.forks) this.forkConversation = (externalId, cwd) => this.lookup(cwd, (l) => forkConversation(l, profile.descriptor.label, externalId, cwd))
  }

  /** Every list and read below is a lookup, a process of the tool's own */
  readonly readCostsAProcess = true

  /** A copy of a conversation, through the tool's `session/fork` (the profile's `forks`), when it has one */
  readonly forkConversation?: (externalId: string, cwd: string) => Promise<string>

  /** The tool's past conversations in `cwd` (`session/list`), for a tool that offers the list */
  listExternalSessions(cwd: string, limit: number): Promise<ExternalSessionSummary[]> {
    return this.lookup(cwd, (l) => listConversations(l, this.profile.descriptor.label, cwd, limit))
  }

  /** One past conversation read back from the replay of its `session/load`, for a tool that offers the load */
  readExternalHistory(externalId: string, cwd: string, limit: number): Promise<HistoryMessage[]> {
    return this.lookup(cwd, (l) => readConversation(l, this.profile.descriptor.label, this.profile.shape, externalId, cwd, limit))
  }

  private lookup<T>(cwd: string, fn: (lookup: AcpLookup) => Promise<T>): Promise<T> {
    return withAcpLookup({ profile: this.profile, spawn: this.spawn, cwd }, fn)
  }

  /** The tool's limits (the profile's `listUsage`), when it can read them */
  readonly listUsage?: () => Promise<LimitsAnswer>

  /** What the tool's own command says about its usage (the profile's `localUsage`), when it has one */
  readonly localUsage?: (ask?: { settle?: boolean; seed?: LocalUsage }) => Promise<LocalUsage>

  /** The models available to choose from (the profile's `listModels`), when it has them */
  readonly listModels?: () => Promise<ModelOption[]>

  /** What the tool keeps per session, swept (the profile's `sweepSessionFiles`), when it keeps any */
  readonly sweepSessionFiles?: (kept: (sessionId: string) => boolean) => Promise<void>

  get descriptor() {
    return this.profile.descriptor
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
    const source = opts.processSource
    // Ended and waited for before the launch, whose sweep may take the folder a previous host's process still runs in
    if (source?.adopt) await closeAdopted(source.adopt, opts.sessionId, emit)
    const launch = await this.profile.launch(opts)
    if (!launch) throw toolNotInstalled(label, this.profile.descriptor.install)
    const spec = { command: launch.command, args: launch.args, cwd: opts.cwd, env: { ...process.env, ...launch.env } }
    const shape = this.profile.shape
    // Under the keeper the process is the keeper's child, which it sweeps with its tree if this host goes (§3.3); started
    // here, it ends with this host however the host ends (`startToolProcess`, #1562). The session core starts it
    const session = new AcpSession(opts, emit, {
      label,
      spec,
      start: { spawn: this.spawn, ...(source ? { source } : {}), ...(shape?.stderrLine ? { stderrLine: (l: string) => shape.stderrLine?.(l) ?? null } : {}) },
      install: this.profile.descriptor.install,
      login: this.profile.descriptor.login,
      version: () => this.profile.installedVersion(),
      stopConfirmMs: this.stopConfirmMs,
      ...(this.profile.centraluToolOf ? { centraluToolOf: (call: ToolCallFields) => this.profile.centraluToolOf?.(call) ?? null } : {}),
      ...(this.profile.infersCompaction ? { infersCompaction: true } : {}),
      ...(shape ? { shape } : {}),
      ...(launch.signInWanted ? { signInWanted: launch.signInWanted } : {}),
      capabilities: this.profile.capabilities,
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

/** A killed process is gone in well under this; the bound only keeps a stuck one from holding the session's start */
const ADOPTED_EXIT_MS = 5_000

/**
 * A process the previous host left running (a swap or a crash under the keeper, §4.4): this adapter does not take over a
 * running ACP connection yet, so it is ended with its tree, and waited for (the new one loads the same conversation); the
 * tool calls it left open are closed as failed (their cards would spin forever), and the conversation is opened again in
 * a new process with `session/load`.
 */
async function closeAdopted(adopt: NonNullable<ProcessSource['adopt']>, sessionId: string, emit: EventSink): Promise<void> {
  await endToolProcess(adopt.process, ADOPTED_EXIT_MS)
  for (const call of adopt.openCalls) emit(toolResultEvent(sessionId, call.callId, false, '', 'Centralu restarted while this call ran; it was stopped'))
}
