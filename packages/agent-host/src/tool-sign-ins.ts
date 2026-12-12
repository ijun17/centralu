import { setupOfDetection, type NormalizedEvent, type ToolName, type ToolSetup, type ToolSetupState } from '@cc/protocol'
import type { DetectResult } from './adapters/contract.js'

/** A detect's answer in the one shape every tool line reads (#59): the tool's own setup, else the one its sign-in implies */
export const setupOf = (d: Pick<DetectResult, 'installed' | 'loggedIn' | 'setup'>): ToolSetup => d.setup ?? setupOfDetection(d.installed, d.loggedIn)

/** A detect of a tool asked again now: its label and the setup it found; null when no adapter answers for it */
export type Redetect = (tool: ToolName) => Promise<{ label: string; setup: ToolSetup } | null>

/**
 * A tool a session's turn found signed out (`not_logged_in`) that its last detect found signed in from a terminal is told to every window
 * at once (`tool_setup`), not at its next detect. A window keeps the setup it was told over what it detects, so once a tool is told, every
 * detect here that finds it in another state is told too. A tool with a sign-in of its own, or none, says so in its detect, and is left to
 * it. Mail to a session whose tool is signed out is refused (`signedOut`, owner #2813): it could not read it, and nothing is kept for later
 */
export class ToolSignIns {
  private readonly terminal = new Set<ToolName>()
  /** The state each tool was last told in */
  private readonly told = new Map<ToolName, ToolSetupState>()
  /** Tools last found signed out, by a turn's `not_logged_in` (any tool) or a detect; a detect that finds one ready, or a turn of it that completes, clears it. In memory */
  private readonly out = new Set<ToolName>()

  constructor(
    private readonly emit: (e: NormalizedEvent) => void,
    private readonly toolOf: (sessionId: string) => ToolName | undefined,
    private readonly redetect: Redetect,
  ) {}

  /** Every session event, as the sessions module emits it */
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

  /** What a detect found of `tool` */
  detected(tool: ToolName, setup: ToolSetup): void {
    if (setup.state === 'signed_out') this.out.add(tool)
    else if (setup.state === 'ready') this.out.delete(tool)
    if (setup.signIn === 'terminal') this.terminal.add(tool)
    else this.terminal.delete(tool)
    if (this.told.has(tool)) this.tell(tool, setup)
  }

  /**
   * The label of `sessionId`'s tool when it is signed out on this computer, else null. A tool last found signed out is detected once more
   * first, so one the person signed in since is not refused on an old fact; a tool never found signed out costs nothing. A detect that
   * fails (the CLI gone, a timeout) says nothing of the sign-in: the mail goes, as it did before the refusal (`toolProblem` does the same)
   */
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
