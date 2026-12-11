import type { SessionCore } from './session-core.js'
import type { LaunchDemands, ToolName } from '@cc/protocol'
import { launchRefusal } from '@cc/protocol'
import type { AgentAdapter, DetectResult } from '../adapters/contract.js'
import { registeredTool } from '../adapters/registry.js'
import type { SessionsModules } from './other-modules.js'

/**
 * What the tool registry reaches of the sessions (#1143), typed as the sessions wire declares each member. The
 * sessions wire builds it with getters for its fields (`SessionsModule.parts`), so each is read when used, never kept.
 */
export type ToolRegistryHost = Pick<SessionCore, 'store'> & {
    /** The agent tools this host runs, by name: the adapters it was started with */
    readonly adapters: ReadonlyMap<ToolName, AgentAdapter>
  }

/** How long a detect that found a tool ready stands for a switch to it: about as long as a person looks at the start screen */
const READY_KEPT_MS = 60_000

/**
 * Which agent tools this host runs, as the rest of the sessions module asks: the one to use when nothing chose one, a
 * tool's name on screen, its account, and whether it can start a session now. What it reaches of the sessions is `ToolRegistryHost`.
 */
export class ToolRegistry {
  /**
   * The tool to use when nothing has chosen one — the first registered adapter, or none.
   *
   * A project's `defaultTool` is nullable because only the host knows which tools exist, so
   * a project created before any tool was picked has none. Falling back to a literal
   * `'claude'` here would put a vendor name back into code that is meant not to know any.
   */
  firstTool(preferred?: ToolName | null): ToolName | null {
    return registeredTool(this.host.adapters, preferred)
  }

  /** A tool's display name, from whichever adapter owns it — falls back to the bare id. */
  toolLabel(tool: ToolName): string {
    return this.host.adapters.get(tool)?.descriptor.label ?? tool
  }

  /** Which account `tool` is logged in to here, as the hub compares it with a linked machine's (#726) */
  async accountFor(tool: ToolName): Promise<{ loggedIn: boolean | null; fingerprint: string | null }> {
    const adapter = this.host.adapters.get(tool)
    if (!adapter?.account) return { loggedIn: null, fingerprint: null }
    return adapter.account().catch(() => ({ loggedIn: null, fingerprint: null }))
  }

  /**
   * The default agent tool for this scope — a project's default tool if it has one, or the
   * Assistant's own tool if there is no project (a user-folder app). An agent an app asked for (D-1)
   * uses this rule.
   */
  defaultToolFor(projectId: string | null): ToolName | null {
    if (projectId !== null) {
      const project = this.modules().projects.registry.projectRow(projectId)
      return this.firstTool(project?.defaultTool)
    }
    return this.firstTool(this.host.store.settings.assistantTool())
  }

  /** A session's own tool while this build runs it, else its scope's default: the successor of a handoff that names none */
  heirTool(m: { tool: ToolName; projectId: string | null }): ToolName {
    return this.host.adapters.has(m.tool) ? m.tool : (this.defaultToolFor(m.projectId) ?? m.tool)
  }

  /**
   * Why `tool` cannot run a session that demands this (`launchRefusal`), or null: the one rule, for every path that puts
   * a tool on a session (`tool-fit.ts`). A tool this host does not run is `toolProblem`'s to say
   */
  refusal(tool: ToolName, demands: LaunchDemands): string | null {
    const adapter = this.host.adapters.get(tool)
    return adapter ? launchRefusal(adapter.capabilities, adapter.descriptor.label, demands) : null
  }

  /** Each tool's last detect through `detect` (the window's and `toolProblem`'s), with when it answered */
  private readonly found = new Map<ToolName, { d: DetectResult; at: number }>()

  constructor(
    private readonly host: ToolRegistryHost,
    private readonly modules: () => Pick<SessionsModules, 'projects'>,
    private readonly now: () => number = Date.now,
  ) {}

  /** Asks `adapter` whether its tool is installed and signed in, and keeps the answer for `usable` */
  async detect(adapter: AgentAdapter): Promise<DetectResult> {
    const d = await adapter.detect()
    this.found.set(adapter.tool, { d, at: this.now() })
    return d
  }

  /**
   * Whether `adapter`'s tool can run a session, without spawning it again when a recent detect found it ready (#2786):
   * the start screen detects as it opens, so a pick that follows answers at once. A tool last found unready is asked
   * again, so one installed or signed in since is not refused on an old answer; an answer older than `READY_KEPT_MS`
   * is asked again too, so one signed out since is not switched to a tool that cannot come up
   */
  async usable(adapter: AgentAdapter): Promise<DetectResult> {
    const last = this.found.get(adapter.tool)
    const fresh = last && this.now() - last.at < READY_KEPT_MS && last.d.installed && last.d.loggedIn
    return fresh ? last.d : this.detect(adapter)
  }

  /** Why `tool` cannot start a session here now (not registered, not installed, not logged in), or null when it can */
  async toolProblem(tool: string): Promise<string | null> {
    const adapter = this.host.adapters.get(tool)
    if (!adapter) return `${JSON.stringify(tool)} is not a tool Centralu runs here`
    const d = await this.detect(adapter).catch((e: Error) => ({ installed: false, loggedIn: false, detail: e.message }))
    return d.installed && d.loggedIn ? null : `${tool} cannot start a session here: ${d.detail}`
  }
}
