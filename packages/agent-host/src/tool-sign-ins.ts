import { setupOfDetection, type NormalizedEvent, type ToolName, type ToolSetup, type ToolSetupState } from '@cc/protocol'
import type { DetectResult } from './adapters/contract.js'

export const setupOf = (d: Pick<DetectResult, 'installed' | 'loggedIn' | 'setup'>): ToolSetup => d.setup ?? setupOfDetection(d.installed, d.loggedIn)

export type Redetect = (tool: ToolName) => Promise<{ label: string; setup: ToolSetup } | null>

export class ToolSignIns {
  private readonly terminal = new Set<ToolName>()
  private readonly told = new Map<ToolName, ToolSetupState>()
  private readonly out = new Set<ToolName>()

  constructor(
    private readonly emit: (e: NormalizedEvent) => void,
    private readonly toolOf: (sessionId: string) => ToolName | undefined,
    private readonly redetect: Redetect,
  ) {}

  observe(e: NormalizedEvent): void {
    if (e.type === 'turn_complete') {
      const ran = e.sessionId ? this.toolOf(e.sessionId) : undefined
      if (ran) this.out.delete(ran)
      return
    }
    if (e.type !== 'error' || e.error.code !== 'not_logged_in' || !e.sessionId) return
    const tool = this.toolOf(e.sessionId)
    if (!tool) return
    this.out.add(tool)
    if (this.terminal.has(tool)) this.tell(tool, setupOfDetection(true, false))
  }

  detected(tool: ToolName, setup: ToolSetup): void {
    if (setup.state === 'signed_out') this.out.add(tool)
    else if (setup.state === 'ready') this.out.delete(tool)
    if (setup.signIn === 'terminal') this.terminal.add(tool)
    else this.terminal.delete(tool)
    if (this.told.has(tool)) this.tell(tool, setup)
  }

  async signedOut(sessionId: string): Promise<string | null> {
    const tool = this.toolOf(sessionId)
    if (!tool || !this.out.has(tool)) return null
    const now = await this.redetect(tool).catch(() => null)
    if (!now) return null
    this.detected(tool, now.setup)
    return now.setup.state === 'signed_out' ? now.label : null
  }

  private tell(tool: ToolName, setup: ToolSetup): void {
    if (this.told.get(tool) === setup.state) return
    this.told.set(tool, setup.state)
    this.emit({ type: 'tool_setup', tool, setup })
  }
}
