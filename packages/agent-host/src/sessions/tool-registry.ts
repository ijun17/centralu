import type { HostValues, SessionCore } from './session-core.js'
import { canStart, isAssistantKind, type ToolName } from '@cc/protocol'
import type { AgentAdapter, DetectResult } from '../adapters/contract.js'
import type { SessionsModules } from './other-modules.js'
import { rpcError } from '../kernel/rpc-error.js'

export type ToolRegistryHost = Pick<SessionCore, 'store'> & Pick<HostValues, 'versions'> & { readonly adapters: ReadonlyMap<ToolName, AgentAdapter> }

const READY_KEPT_MS = 60_000

export class ToolRegistry {
  toolLabel(tool: ToolName): string {
    return this.host.adapters.get(tool)?.descriptor.label ?? tool
  }

  async accountFor(tool: ToolName): Promise<{ loggedIn: boolean | null; fingerprint: string | null }> {
    const adapter = this.host.adapters.get(tool)
    if (!adapter?.account) return { loggedIn: null, fingerprint: null }
    return adapter.account().catch(() => ({ loggedIn: null, fingerprint: null }))
  }

  defaultToolFor(projectId: string | null): ToolName | null {
    const { settings } = this.host.store
    const own = projectId === null ? settings.assistantTool() : this.modules().projects.registry.projectRow(projectId)?.defaultTool
    return [own, settings.lastPickedTool()].find((t) => !!t && this.host.adapters.has(t) && !(projectId === null && this.host.adapters.get(t)?.own)) ?? null
  }

  adapterFor(kind: string | undefined, tool: ToolName): AgentAdapter {
    const adapter = this.host.adapters.get(tool)
    if (!adapter) throw rpcError(`Unknown tool: ${tool}`, 'tool_not_installed')
    if (adapter.own && isAssistantKind(kind)) throw rpcError('The Assistant does not run on an agent of your own', 'refused')
    return adapter
  }

  heirTool(m: { tool: ToolName; projectId: string | null }): ToolName {
    return this.host.adapters.has(m.tool) ? m.tool : (this.defaultToolFor(m.projectId) ?? m.tool)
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
    const fresh = last && this.now() - last.at < READY_KEPT_MS && canStart(last.d)
    return fresh ? last.d : this.detect(adapter)
  }

  async toolProblem(tool: string): Promise<string | null> {
    const adapter = this.host.adapters.get(tool)
    if (!adapter) return `${JSON.stringify(tool)} is not a tool Centralu runs here`
    const d = await this.detect(adapter).catch((e: Error) => ({ installed: false, loggedIn: false, detail: e.message }))
    return canStart(d) ? null : `${tool} cannot start a session here: ${d.detail}`
  }
}
