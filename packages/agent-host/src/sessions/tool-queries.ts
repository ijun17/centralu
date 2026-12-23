import type { SessionAccess } from './session-access.js'
import type { ToolRegistry } from './tool-registry.js'
import { remember } from './folder-cache.js'
import {
  errorMessage,
  type CacheStats,
  type ModelOption,
  type CommandInfo, type UsageSnapshot,
  type ToolName
} from '@cc/protocol'
import { NO_SESSION_FOR_MODELS, ownLimits, type AgentAdapter, type LocalUsage } from '../adapters/contract.js'
import { withTimeout } from '../timing.js'
import { isSignedOut } from '../kernel/rpc-error.js'
import type { ToolSignIns } from '../tool-sign-ins.js'
import { isFromTheFuture } from '../kernel/usage-clock.js'
import { liveTools, type SessionCore } from './session-core.js'
import { LimitReads, type LimitsRead } from './limit-reads.js'
import type { SessionsModules } from './other-modules.js'
import { sameByList, type SameModel } from './start-agent.js'
import { START_AGENT_MODEL_CHECK_MS } from './start-agent-terms.js'

const MODEL_LIST_READ_MS = 60_000

const MODEL_LIST_RETRY_MS = 60_000

function noLimitsReason(label: string): string {
  return `${label} does not report usage limits`
}

function ageOf(at: number): number {
  return Math.max(0, Date.now() - at)
}

function withinAMinute(at: number): boolean {
  return !isFromTheFuture(at, Date.now()) && Date.now() - at < 60_000
}

export type ToolQueriesHost = Pick<SessionCore, 'adapters' | 'handles' | 'meta' | 'store'>

export type ToolQueriesOwn = {
  readonly access: Pick<SessionAccess, 'cwdFor'>
  readonly toolRegistry: Pick<ToolRegistry, 'versionHint'>
}

export class ToolQueries {
  constructor(
    private readonly host: ToolQueriesHost,
    private readonly own: () => ToolQueriesOwn,
    private readonly modules: () => Pick<SessionsModules, 'usage'>,
    private readonly signIns?: Pick<ToolSignIns, 'usageRead'>,
  ) {}

  private readonly commandCache = new Map<string, CommandInfo[]>()

  private readonly limits = new LimitReads((tool, own) => void this.modules().usage.recorder.snapshot(tool, own))

  async listCommands(sessionId: string): Promise<{ ready: boolean; commands: CommandInfo[] }> {
    const m = this.host.meta.get(sessionId)
    if (!m) return { ready: false, commands: [] }
    const cwd = this.own().access.cwdFor(m)
    const key = `${m.tool}:${cwd}`
    const cached = this.commandCache.get(key) ?? this.host.store.settings.loadCommands(m.tool, cwd) ?? undefined
    if (cached) remember(this.commandCache, key, cached)

    const handle = this.host.handles.get(sessionId)
    if (handle?.listCommands) {
      try {
        const rows = await withTimeout(handle.listCommands(), 4000)
        const commands = rows
          .filter((c) => typeof c.name === 'string' && c.name.length > 0)
          .map((c) => ({ name: c.name, description: c.description ?? '', argumentHint: c.argumentHint ?? '' }))
        if (commands.length > 0) {
          remember(this.commandCache, key, commands)
          this.host.store.settings.saveCommands(m.tool, cwd, commands)
        }
        return { ready: true, commands }
      } catch {}
    }
    return cached ? { ready: true, commands: cached } : { ready: false, commands: [] }
  }

  async usageFor(
    tool: ToolName,
    opts: { limits?: boolean; settle?: boolean; poll?: boolean } = {},
  ): Promise<{ supported: boolean; reason?: string; notReported?: boolean; provisional?: boolean; usage: UsageSnapshot | null; readAgeMs?: number; cache: CacheStats }> {
    const cache = this.modules().usage.ledger.stats(tool, (id) => this.host.meta.get(id)?.name)
    const adapter = this.host.adapters.get(tool)
    const label = adapter?.descriptor.label ?? tool
    if (!adapter) return { supported: false, reason: `${tool} does not support usage queries`, usage: null, cache }
    const none = { supported: false, reason: noLimitsReason(label), notReported: true, usage: null, cache }
    const withLocal = async <A extends object>(answer: A) => {
      const local = await this.localAnswer(tool, adapter, opts.settle)
      return local ? { ...answer, ...local } : answer
    }
    const reportsNone = () => withLocal(none)
    if (!adapter.listUsage) {
      return opts.limits === false ? none : reportsNone()
    }
    if (opts.limits === false) return { supported: true, usage: null, cache }

    const answered = async ({ answer, at }: LimitsRead) => {
      const own = ownLimits(answer)
      if (own) return { supported: true, usage: own, readAgeMs: ageOf(at), cache }
      const said = await reportsNone()
      if (!answer.providers) return said
      const { noLimitsOfItsOwn: _, ...snapshot } = answer
      return { ...said, usage: { ...(said.usage ?? snapshot), providers: answer.providers }, readAgeMs: ageOf(at) }
    }
    const hit = this.limits.last(tool)
    const failedAnswer = (reason: string) => {
      const kept = hit ? ownLimits(hit.answer) : null
      const failed = { supported: false, reason, usage: kept, cache }
      return kept && hit ? { ...failed, readAgeMs: ageOf(hit.at) } : withLocal(failed)
    }
    if (hit && withinAMinute(hit.at)) return answered(hit)
    const kept = opts.poll && adapter.usageReadStartsAProcess && !liveTools(this.host).includes(tool) ? this.limits.forPoll(tool) : null
    if (kept) return 'failure' in kept ? failedAnswer(kept.failure) : answered(kept.read)

    try {
      const read = await this.limits.read(tool, adapter.listUsage.bind(adapter))
      this.signIns?.usageRead(tool, 'read')
      return await answered(read)
    } catch (err) {
      this.signIns?.usageRead(tool, isSignedOut(err) ? 'refused' : 'failed')
      return failedAnswer(errorMessage(err))
    }
  }

  private async localAnswer(
    tool: ToolName,
    adapter: AgentAdapter,
    settle: boolean | undefined,
  ): Promise<{ usage: UsageSnapshot; provisional?: true } | null> {
    if (!adapter.localUsage) return null
    try {
      const local = await adapter.localUsage({ settle, seed: this.localTotalsSeed(tool) })
      this.keepLocalTotals(tool, local)
      const usage: UsageSnapshot = { plan: null, windows: [], daily: [], ...(local.totals ? { totals: local.totals } : {}) }
      return { usage, ...(local.provisional ? { provisional: true as const } : {}) }
    } catch (err) {
      console.error(`[usage] ${tool}: the tool's own usage could not be read: ${errorMessage(err)}`)
      return null
    }
  }

  private readonly keptTotalsAt = new Map<ToolName, number>()

  private readonly seededTotals = new Set<ToolName>()

  private localTotalsSeed(tool: ToolName): LocalUsage | undefined {
    if (this.seededTotals.has(tool)) return undefined
    this.seededTotals.add(tool)
    try {
      const totals = this.host.store.usage.localTotals(tool)
      if (!totals) return undefined
      if (totals.asOf !== undefined) this.keptTotalsAt.set(tool, totals.asOf)
      return { totals }
    } catch (err) {
      console.error(`[usage] ${tool}: the kept totals could not be read: ${errorMessage(err)}`)
      return undefined
    }
  }

  private keepLocalTotals(tool: ToolName, local: LocalUsage): void {
    const totals = local.totals
    if (!totals || totals.asOf === undefined || local.provisional || this.keptTotalsAt.get(tool) === totals.asOf) return
    this.keptTotalsAt.set(tool, totals.asOf)
    try {
      this.host.store.usage.saveLocalTotals(tool, totals)
    } catch (err) {
      console.error(`[usage] ${tool}: the totals could not be kept: ${errorMessage(err)}`)
    }
  }

  private readonly modelCache = new Map<ToolName, { models: ModelOption[]; at: number; version: string | null }>()

  private readonly modelFetches = new Map<ToolName, { asked: string; read: Promise<ModelOption[]> }>()

  private readonly modelFailures = new Map<ToolName, { at: number; version: string | null }>()

  private onInstalledCli(tool: ToolName): { version: string | null; sessions?: string[] } {
    const version = this.own().toolRegistry.versionHint(tool)
    if (!version) return { version }
    const sessions = [...this.host.meta.values()].filter((s) => s.tool === tool && s.agentVersion === version && this.host.handles.has(s.id)).map((s) => s.id)
    return { version, sessions }
  }

  private keptModels(tool: ToolName): { models: ModelOption[]; fresh: boolean } | null {
    const hit = this.modelCache.get(tool)
    if (!hit) return null
    const recent = !isFromTheFuture(hit.at, Date.now()) && Date.now() - hit.at < 5 * 60_000
    return { models: hit.models, fresh: recent && hit.version === this.own().toolRegistry.versionHint(tool) }
  }

  private fetchModels(tool: ToolName, adapter: AgentAdapter): Promise<ModelOption[]> {
    const from = this.onInstalledCli(tool)
    const asked = JSON.stringify(from)
    const running = this.modelFetches.get(tool)
    if (running?.asked === asked) return running.read
    const read = withTimeout(adapter.listModels!(from.sessions), MODEL_LIST_READ_MS, `${tool}'s model list`).then(
      (models) => {
        if (from.version === this.own().toolRegistry.versionHint(tool) || !this.modelCache.has(tool)) {
          this.modelCache.set(tool, { models, at: Date.now(), version: from.version })
          this.modelFailures.delete(tool)
        }
        return models
      },
      (err: unknown) => {
        if (errorMessage(err) !== NO_SESSION_FOR_MODELS) this.modelFailures.set(tool, { at: Date.now(), version: from.version })
        throw err
      },
    )
    this.modelFetches.set(tool, { asked, read })
    const clear = () => {
      if (this.modelFetches.get(tool)?.read === read) this.modelFetches.delete(tool)
    }
    read.then(clear, clear)
    return read
  }

  async listModels(tool: ToolName): Promise<{ supported: boolean; reason?: string; models: ModelOption[] }> {
    const adapter = this.host.adapters.get(tool)
    if (!adapter?.listModels) {
      return { supported: false, reason: `${tool} does not support listing models`, models: [] }
    }

    const kept = this.keptModels(tool)
    if (kept?.fresh) return { supported: true, models: kept.models }

    try {
      const models = await withTimeout(this.fetchModels(tool, adapter), 15_000)
      return { supported: true, models }
    } catch (err) {
      if (kept && errorMessage(err) === NO_SESSION_FOR_MODELS) return { supported: true, models: kept.models }
      return { supported: false, reason: errorMessage(err), models: kept?.models ?? [] }
    }
  }

  async modelsWithin(tool: ToolName, ms: number, fresh = false): Promise<{ models: ModelOption[]; cached: boolean } | null> {
    const adapter = this.host.adapters.get(tool)
    if (!adapter?.listModels) return null
    const kept = this.keptModels(tool)
    if (kept?.fresh && !fresh) return { models: kept.models, cached: true }
    const failed = this.modelFailures.get(tool)
    const failedRecently =
      failed?.version === this.own().toolRegistry.versionHint(tool) && !isFromTheFuture(failed.at, Date.now()) && Date.now() - failed.at < MODEL_LIST_RETRY_MS && !this.modelFetches.has(tool)
    if (failedRecently) return kept && !fresh ? { models: kept.models, cached: true } : null
    const read = this.fetchModels(tool, adapter)
    read.catch(() => {})
    if (kept && !fresh) return { models: kept.models, cached: true }
    try {
      return { models: await withTimeout(read, ms), cached: false }
    } catch {
      return null
    }
  }

  async sameModelFor(asked: { model?: string; effort?: string }, tool: ToolName): Promise<SameModel | undefined> {
    return asked.model && !asked.effort ? sameByList((await this.modelsWithin(tool, START_AGENT_MODEL_CHECK_MS))?.models) : undefined
  }
}
