import type { HostValues, SessionCore } from './session-core.js'
import type { LaunchDemands, ToolName } from '@cc/protocol'
import { launchRefusal } from '@cc/protocol'
import type { AgentAdapter, DetectResult } from '../adapters/contract.js'
import { registeredTool } from '../adapters/registry.js'
import type { SessionsModules } from './other-modules.js'

export type ToolRegistryHost = Pick<SessionCore, 'store'> & Pick<HostValues, 'versions'> & { readonly adapters: ReadonlyMap<ToolName, AgentAdapter> }

const READY_KEPT_MS = 60_000

export class ToolRegistry {
  firstTool(preferred?: ToolName | null): ToolName | null {
    return registeredTool(this.host.adapters, preferred)
  }

  toolLabel(tool: ToolName): string {
    return this.host.adapters.get(tool)?.descriptor.label ?? tool
  }

  async accountFor(tool: ToolName): Promise<{ loggedIn: boolean | null; fingerprint: string | null }> {
    const adapter = this.host.adapters.get(tool)
    if (!adapter?.account) return { loggedIn: null, fingerprint: null }
    return adapter.account().catch(() => ({ loggedIn: null, fingerprint: null }))
  }

  defaultToolFor(projectId: string | null): ToolName | null {
    if (projectId !== null) {
      const project = this.modules().projects.registry.projectRow(projectId)
      return this.firstTool(project?.defaultTool)
    }
    return this.firstTool(this.host.store.settings.assistantTool())
  }

  heirTool(m: { tool: ToolName; projectId: string | null }): ToolName {
    return this.host.adapters.has(m.tool) ? m.tool : (this.defaultToolFor(m.projectId) ?? m.tool)
  }

  refusal(tool: ToolName, demands: LaunchDemands): string | null {
    const adapter = this.host.adapters.get(tool)
    return adapter ? launchRefusal(adapter.capabilities, adapter.descriptor.label, demands) : null
  }

  private readonly found = new Map<ToolName, { d: DetectResult; at: number }>()

  constructor(
    private readonly host: ToolRegistryHost,
    private readonly modules: () => Pick<SessionsModules, 'projects'>,
    private readonly now: () => number = Date.now,
  ) {}

  versionHint(tool: ToolName): string | null {
    return this.host.versions.peek()?.installedNow(tool) ?? null
  }

  async readyToStart(tool: ToolName): Promise<void> {
    await this.host.versions.peek()?.readyToStart(tool)
  }

  async detect(adapter: AgentAdapter): Promise<DetectResult> {
    let d = await adapter.detect()
    if (!d.installed) {
      await this.readyToStart(adapter.tool)
      d = await adapter.detect()
    }
    this.found.set(adapter.tool, { d, at: this.now() })
    return d
  }

  async usable(adapter: AgentAdapter): Promise<DetectResult> {
    const last = this.found.get(adapter.tool)
    const fresh = last && this.now() - last.at < READY_KEPT_MS && last.d.installed && last.d.loggedIn
    return fresh ? last.d : this.detect(adapter)
  }

  async toolProblem(tool: string): Promise<string | null> {
    const adapter = this.host.adapters.get(tool)
    if (!adapter) return `${JSON.stringify(tool)} is not a tool Centralu runs here`
    const d = await this.detect(adapter).catch((e: Error) => ({ installed: false, loggedIn: false, detail: e.message }))
    return d.installed && d.loggedIn ? null : `${tool} cannot start a session here: ${d.detail}`
  }
}
