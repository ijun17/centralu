import { setupOfDetection, type NormalizedEvent, type ToolName, type ToolSetup, type ToolSetupState } from '@cc/protocol'
import type { DetectResult } from './adapters/contract.js'

/** A detect's answer in the one shape every tool line reads (#59): the tool's own setup, else the one its sign-in implies */
export const setupOf = (d: Pick<DetectResult, 'installed' | 'loggedIn' | 'setup'>): ToolSetup => d.setup ?? setupOfDetection(d.installed, d.loggedIn)

/**
 * A tool a session's turn found signed out (`not_logged_in`) that its last detect found signed in from a terminal is told to every window
 * at once (`tool_setup`), not at its next detect. A window keeps the setup it was told over what it detects, so once a tool is told, every
 * detect here that finds it in another state is told too. A tool with a sign-in of its own, or none, says so in its detect, and is left to
 * it. Mail to its sessions is not held: it goes in as the person's typing does (design §5.3)
 */
export class ToolSignIns {
  private readonly terminal = new Set<ToolName>()
  /** The state each tool was last told in */
  private readonly told = new Map<ToolName, ToolSetupState>()

  constructor(
    private readonly emit: (e: NormalizedEvent) => void,
    private readonly toolOf: (sessionId: string) => ToolName | undefined,
  ) {}

  /** Every session event, as the sessions module emits it */
  observe(e: NormalizedEvent): void {
    if (e.type !== 'error' || e.error.code !== 'not_logged_in' || !e.sessionId) return
    const tool = this.toolOf(e.sessionId)
    if (tool && this.terminal.has(tool)) this.tell(tool, setupOfDetection(true, false))
  }

  /** What a detect found of `tool` */
  detected(tool: ToolName, setup: ToolSetup): void {
    if (setup.signIn === 'terminal') this.terminal.add(tool)
    else this.terminal.delete(tool)
    if (this.told.has(tool)) this.tell(tool, setup)
  }

  private tell(tool: ToolName, setup: ToolSetup): void {
    if (this.told.get(tool) === setup.state) return
    this.told.set(tool, setup.state)
    this.emit({ type: 'tool_setup', tool, setup })
  }
}
