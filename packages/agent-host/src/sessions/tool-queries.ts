import type { CacheLedger } from '../usage/cache-ledger.js'
import { remember } from './folder-cache.js'
import type { UsageRecorder } from '../usage/usage-recorder.js'
import {
  errorMessage,
  type CacheStats,
  type ModelOption,
  type CommandInfo,
  type SessionInfo,
  type UsageSnapshot,
  type ToolName,
  type UsageHistory,
  type UsageHistoryBy,
} from '@cc/protocol'
import { notLoggedInHere, ownLimits, type AgentAdapter, type LimitsAnswer, type LocalUsage, type SessionHandle } from '../adapters/contract.js'
import type { Store } from '../dev-services/store.js'
import { withTimeout } from '../timing.js'
import { isFromTheFuture } from '../kernel/usage-clock.js'
import type { SessionCore } from './session-core.js'
import { usageHistory } from '../usage/usage-history.js'

/** How long one read of a tool's model list may run, whoever waits on it (#660) */
const MODEL_LIST_READ_MS = 60_000

/** After a failed read, how long a caller that cannot wait goes without a list before one is tried again (#660) */
const MODEL_LIST_RETRY_MS = 60_000

/** What a tool with no limits to read is told as: plain, since nothing is wrong and nothing is to be done (#1623) */
function noLimitsReason(label: string): string {
  return `${label} does not report usage limits`
}

/** A tool's limits, once read, stand for a minute; a clock set back makes them stale */
function withinAMinute(at: number): boolean {
  return !isFromTheFuture(at, Date.now()) && Date.now() - at < 60_000
}

/**
 * What the tool queries reach of the session manager (#428), typed as the manager declares each member. The manager
 * builds it with getters for its fields, so each is read when used, never kept.
 */
export type ToolQueriesHost = {
  readonly adapters: Map<string, AgentAdapter>
  readonly cacheLedger: CacheLedger
  readonly usageRecorder: UsageRecorder
  cwdFor: (m: SessionInfo) => string
  readonly handles: ReadonlyMap<string, SessionHandle>
  readonly meta: SessionCore['meta']
  readonly store: Store
}

/**
 * What the host asks an agent tool outside a turn, and keeps for a while (#428): a session's slash commands (also when
 * it has no process), the tool's usage and cache figures, and its models, with the bounds that keep a slow or failing
 * tool from holding a call. Moved out of the session manager as it was; what it reaches is `ToolQueriesHost`.
 */
export class ToolQueries {
  constructor(private readonly host: ToolQueriesHost) {}

  /**
   * Slash-command cache per tool and directory (so a list can be returned even before a session is ready). Written
   * only through `remember`, like `externalIndex`, so it keeps the most recently used keys (folder-cache.ts)
   */
  private readonly commandCache = new Map<string, CommandInfo[]>()

  /** Usage cache — do not spin up the tool every time the modal opens and closes */
  private readonly usageCache = new Map<ToolName, { answer: LimitsAnswer; at: number }>()

  /**
   * The list of slash commands.
   *
   * **Skills are a property of tool + directory, not of a session.** So this is cached by (tool, cwd)
   * — right after a session is created, the CLI is still coming up and cannot be asked at all (a
   * dogfooding finding), but if it has ever been fetched once in the same project, a brand-new session
   * has the list immediately.
   *
   * If the tool is not ready yet, this reports ready=false — 'there is none' and 'not yet' are different
   * things.
   */
  async listCommands(sessionId: string): Promise<{ ready: boolean; commands: CommandInfo[] }> {
    const m = this.host.meta.get(sessionId)
    if (!m) return { ready: false, commands: [] }
    const cwd = this.host.cwdFor(m)
    const key = `${m.tool}:${cwd}`
    // Looked up in memory first, then on disk. The list has to survive the host being turned off and
    // back on, so slash commands still work for a sleeping session
    const cached = this.commandCache.get(key) ?? this.host.store.settings.loadCommands<CommandInfo[]>(m.tool, cwd) ?? undefined
    if (cached) remember(this.commandCache, key, cached)

    const handle = this.host.handles.get(sessionId)
    if (handle?.listCommands) {
      try {
        // Before it is ready, a response may never come at all — do not hold the composer hostage
        const rows = await withTimeout(handle.listCommands(), 4000)
        const commands = rows
          .filter((c) => typeof c.name === 'string' && c.name.length > 0)
          .map((c) => ({ name: c.name, description: c.description ?? '', argumentHint: c.argumentHint ?? '' }))
        if (commands.length > 0) {
          remember(this.commandCache, key, commands)
          this.host.store.settings.saveCommands(m.tool, cwd, commands)
        }
        return { ready: true, commands }
      } catch {
        // Falls back to the cache below
      }
    }
    return cached ? { ready: true, commands: cached } : { ready: false, commands: [] }
  }

  /** `usage.history` (docs/agent-host/usage.md "Usage over time"): what this host stored of the limit windows and of the tokens per hour */
  usageHistory(p: { from: string; to: string; groupBy: 'day' | 'hour'; by: UsageHistoryBy; tool?: ToolName }): UsageHistory {
    this.host.usageRecorder.flush() // what is still in memory counts too
    const projects = new Map(this.host.store.projects.listProjects().map((x) => [x.id, x.name]))
    return usageHistory(
      this.host.store.usage,
      { from: Date.parse(p.from), to: Date.parse(p.to), groupBy: p.groupBy, by: p.by, ...(p.tool ? { tool: p.tool } : {}) },
      { session: (id) => this.host.meta.get(id)?.name ?? this.host.store.trash.trashedSession(id)?.session.name, project: (id) => projects.get(id) },
    )
  }

  /**
   * Account usage and limits (FR-9).
   *
   * Cached briefly — spinning up a codex app-server every time the modal opens and closes would be
   * slow. Never throws on failure: failing to see usage is no reason to block the conversation.
   */
  async usageFor(
    tool: ToolName,
    opts: { limits?: boolean; settle?: boolean } = {},
  ): Promise<{ supported: boolean; reason?: string; notReported?: boolean; provisional?: boolean; usage: UsageSnapshot | null; cache: CacheStats }> {
    /*
     * The cache figures are summed now, on the question, from what this host counted: a sum over a day's requests at
     * most, cheap next to the tool call below, and nothing is kept up to date while nobody asks.
     */
    const cache = this.host.cacheLedger.stats(tool, (id) => this.host.meta.get(id)?.name)
    const adapter = this.host.adapters.get(tool)
    const label = adapter?.descriptor.label ?? tool
    /*
     * The one definition of "this tool reports no limits" (#1616, #1623): its adapter has no `listUsage`, or that answers
     * `NO_LIMITS` (#2459), its providers' limits riding on it (#2462). `notReported` is derived here and nowhere
     * else. What a tool says about its own usage (its plan, the totals it counted) is `localUsage`, read from the tool's own
     * command by a reader that keeps its answer (`adapters/usage-read.ts`), so it is not cached here: all such a tool says,
     * or what stands in when `listUsage` fails.
     */
    // No adapter at all is not "reports no limits": nothing is known about the tool, so it stays unknown (#1616 wording)
    if (!adapter) return { supported: false, reason: `${tool} does not support usage queries`, usage: null, cache }
    const notLoggedIn = { supported: false, reason: notLoggedInHere(label), usage: null, cache }
    const none = { supported: false, reason: noLimitsReason(label), notReported: true, usage: null, cache }
    /** An answer with no limits in it, given what the tool's own command says (its plan, its totals) when it has one */
    const withLocal = async <A extends object>(answer: A) => {
      const local = await this.localAnswer(tool, adapter, opts.settle)
      // The tool's command says nobody is logged in: said as any tool that is not logged in is (a failed read, not "no limits")
      if (local === 'logged-out') return notLoggedIn
      return local ? { ...answer, ...local } : answer
    }
    const reportsNone = () => withLocal(none)
    if (!adapter.listUsage) {
      // The hub shows its own limits for this machine: only the figures counted here are wanted, so no command is run
      return opts.limits === false ? none : reportsNone()
    }
    // The hub shows its own limits for this machine (same account, #726): only the figures counted here are wanted
    if (opts.limits === false) return { supported: true, usage: null, cache }

    /*
     * No limit of its own is said as one with none, whatever its providers have (#2462): their rows ride on that answer, which
     * a window that does not know them reads as before
     */
    const answered = async (answer: LimitsAnswer) => {
      const own = ownLimits(answer)
      if (own) return { supported: true, usage: own, cache }
      const said = await reportsNone()
      if (!answer.providers || said === notLoggedIn) return said
      const { noLimitsOfItsOwn: _, ...snapshot } = answer
      return { ...said, usage: { ...(said.usage ?? snapshot), providers: answer.providers } }
    }
    const hit = this.usageCache.get(tool)
    if (hit && withinAMinute(hit.at)) return answered(hit.answer)

    try {
      return await answered(await this.readLimits(tool, adapter.listUsage.bind(adapter)))
    } catch (err) {
      const kept = hit ? ownLimits(hit.answer) : null
      const failed = { supported: false, reason: errorMessage(err), usage: kept, cache }
      // A failed read keeps the plan on screen (#2459)
      return kept ? failed : withLocal(failed)
    }
  }

  /**
   * The limits read in flight per tool, shared by whoever asks meanwhile. A failure is not kept: the next ask reads again,
   * unless the tool's `listUsage` keeps it (Cursor's and OpenCode's, `adapters/token-limits/failure.ts`)
   */
  private readonly limitReads = new Map<ToolName, Promise<LimitsAnswer>>()

  private readLimits(tool: ToolName, listUsage: () => Promise<LimitsAnswer>): Promise<LimitsAnswer> {
    const running = this.limitReads.get(tool)
    if (running) return running
    const read = withTimeout(listUsage(), 15_000)
      .then((answer) => {
        this.usageCache.set(tool, { answer, at: Date.now() })
        // A fresh reading is kept for the history (§6.2), whoever asked: the gauge, a turn end or the ten-minute sample
        const own = ownLimits(answer)
        if (own) void this.host.usageRecorder.snapshot(tool, own)
        return answer
      })
      .finally(() => this.limitReads.delete(tool))
    this.limitReads.set(tool, read)
    return read
  }

  /**
   * What the tool's own command says of its usage (`localUsage`), as the answer's `usage`; `logged-out` when it says
   * nobody is; null when it has no such command or the command failed
   */
  private async localAnswer(
    tool: ToolName,
    adapter: AgentAdapter,
    settle: boolean | undefined,
  ): Promise<{ usage: UsageSnapshot; provisional?: true } | 'logged-out' | null> {
    if (!adapter.localUsage) return null
    try {
      const local = await adapter.localUsage({ settle, seed: this.localTotalsSeed(tool) })
      this.keepLocalTotals(tool, local)
      if (local.loggedOut) return 'logged-out'
      const usage: UsageSnapshot = { plan: local.plan, windows: [], daily: [], ...(local.totals ? { totals: local.totals } : {}) }
      return { usage, ...(local.provisional ? { provisional: true as const } : {}) }
    } catch (err) {
      console.error(`[usage] ${tool}: the tool's own usage could not be read: ${errorMessage(err)}`)
      return null
    }
  }

  /** Per tool: the read time of the totals last kept, so a stale answer returned again is not written again */
  private readonly keptTotalsAt = new Map<ToolName, number>()

  /** Tools whose kept totals were already offered to their reader: it keeps its own answer after that */
  private readonly seededTotals = new Set<ToolName>()

  /**
   * The totals the last process kept for a tool (v64), offered once to its reader, which stands on them as on a stale answer
   * until its own read ends. After a restart a panel then shows the totals at once, with the time they were read.
   */
  private localTotalsSeed(tool: ToolName): LocalUsage | undefined {
    if (this.seededTotals.has(tool)) return undefined
    this.seededTotals.add(tool)
    try {
      const totals = this.host.store.usage.localTotals(tool)
      if (!totals) return undefined
      if (totals.asOf !== undefined) this.keptTotalsAt.set(tool, totals.asOf)
      return { plan: null, totals }
    } catch (err) {
      console.error(`[usage] ${tool}: the kept totals could not be read: ${errorMessage(err)}`)
      return undefined
    }
  }

  /** Keeps totals a read produced (not a stale answer returned again, nor a provisional one), for the next process */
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

  /**
   * The models that can be picked, and each model's reasoning effort levels.
   *
   * The only argument is tool because this sits on the same account axis as usage. The list rarely
   * changes, so it is cached for 5 minutes — spinning up the tool process every time the selector
   * opens would make that click feel slow.
   */
  private readonly modelCache = new Map<ToolName, { models: ModelOption[]; at: number }>()

  /** Counts the times a tool's CLI changed (`forgetModels`): a read that began under an older count is of the old CLI and is not kept */
  private readonly modelEpoch = new Map<ToolName, number>()

  /** One read of a tool's list at a time: a second asker waits on it instead of starting another tool process */
  private readonly modelFetches = new Map<ToolName, Promise<ModelOption[]>>()

  /** When a read last failed, so a caller that cannot wait does not start another one at once (#660) */
  private readonly modelFailures = new Map<ToolName, number>()

  /**
   * Reads the list once at a time and **keeps the result whenever it arrives**, also after the caller that asked has
   * stopped waiting: a Codex list that takes 20 seconds is cached for the next call instead of being thrown away at
   * the caller's bound and read again from scratch (#660). The read has its own ceiling, so it cannot stay pending
   * and block every later asker.
   */
  private fetchModels(tool: ToolName, adapter: AgentAdapter): Promise<ModelOption[]> {
    const running = this.modelFetches.get(tool)
    if (running) return running
    const epoch = this.modelEpoch.get(tool) ?? 0
    const current = () => (this.modelEpoch.get(tool) ?? 0) === epoch
    const p = withTimeout(adapter.listModels!(), MODEL_LIST_READ_MS, `${tool}'s model list`).then(
      (models) => {
        if (current()) {
          this.modelCache.set(tool, { models, at: Date.now() })
          this.modelFailures.delete(tool)
        }
        return models
      },
      (err: unknown) => {
        if (current()) this.modelFailures.set(tool, Date.now())
        throw err
      },
    )
    this.modelFetches.set(tool, p)
    const clear = () => {
      if (this.modelFetches.get(tool) === p) this.modelFetches.delete(tool)
    }
    p.then(clear, clear)
    return p
  }

  /**
   * The tool's CLI changed (`AgentVersionService`, #2544): the list it gave, and the failure that held the next read off, were the old
   * CLI's. The next ask reads the new one, and a read still running for the old one is not kept.
   */
  forgetModels(tool: ToolName): void {
    this.modelCache.delete(tool)
    this.modelFailures.delete(tool)
    this.modelFetches.delete(tool)
    this.modelEpoch.set(tool, (this.modelEpoch.get(tool) ?? 0) + 1)
  }

  async listModels(tool: ToolName): Promise<{ supported: boolean; reason?: string; models: ModelOption[] }> {
    const adapter = this.host.adapters.get(tool)
    if (!adapter?.listModels) {
      return { supported: false, reason: `${tool} does not support listing models`, models: [] }
    }

    const hit = this.modelCache.get(tool)
    if (hit && !isFromTheFuture(hit.at, Date.now()) && Date.now() - hit.at < 5 * 60_000) return { supported: true, models: hit.models }

    try {
      const models = await withTimeout(this.fetchModels(tool, adapter), 15_000)
      return { supported: true, models }
    } catch (err) {
      // Leaving the list empty just because it failed to read would erase even the model already chosen — the
      // last known list is kept instead
      return { supported: false, reason: errorMessage(err), models: hit?.models ?? [] }
    }
  }

  /**
   * The list for checking a choice, **never waiting longer than `ms`** (#660). A list we already have, however old,
   * answers at once (and an old one is refreshed in the background); otherwise one read is started or joined and
   * waited on for `ms`. Null when there is no list in time: the caller goes on without checking. A read that fails
   * is not started again for a minute, so a hung Codex does not get a new tool process on every call.
   *
   * `fresh` skips the cached list and reads again: the CLI may have been updated since, so a name the cached list
   * lacks is not refused on its word alone. `cached` says which kind of list came back.
   */
  async modelsWithin(tool: ToolName, ms: number, fresh = false): Promise<{ models: ModelOption[]; cached: boolean } | null> {
    const adapter = this.host.adapters.get(tool)
    if (!adapter?.listModels) return null
    const hit = this.modelCache.get(tool)
    const stale = !hit || isFromTheFuture(hit.at, Date.now()) || Date.now() - hit.at >= 5 * 60_000
    if (hit && !stale && !fresh) return { models: hit.models, cached: true }
    const failedAt = this.modelFailures.get(tool)
    const failedRecently = failedAt !== undefined && !isFromTheFuture(failedAt, Date.now()) && Date.now() - failedAt < MODEL_LIST_RETRY_MS && !this.modelFetches.has(tool)
    if (failedRecently) return hit && !fresh ? { models: hit.models, cached: true } : null
    const read = this.fetchModels(tool, adapter)
    // Nobody may be left waiting on this when it fails after the bound
    read.catch(() => {})
    if (hit && !fresh) return { models: hit.models, cached: true }
    try {
      return { models: await withTimeout(read, ms), cached: false }
    } catch {
      return null
    }
  }
}
