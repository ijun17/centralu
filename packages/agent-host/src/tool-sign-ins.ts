import { errorMessage, setupOfDetection, type NormalizedEvent, type ToolName, type ToolSetup, type ToolSetupState } from '@cc/protocol'
import type { SessionInfo } from '@cc/protocol'
import type { AgentAdapter, DetectResult } from './adapters/contract.js'
import type { MailHooks } from './sessions/mail-sessions.js'
import { withTimeout } from './timing.js'

/** A detect's answer in the one shape every tool line reads (#59): the tool's own setup, else the one its sign-in implies */
export const setupOf = (d: Pick<DetectResult, 'installed' | 'loggedIn' | 'setup'>): ToolSetup => d.setup ?? setupOfDetection(d.installed, d.loggedIn)

/** How often the host itself asks a signed-out tool whether it is signed in again, while mail waits for it (#2445) */
export const SIGN_IN_RECHECK_MS = 5 * 60_000

/** How long a start waits for a tool's detect before its mail goes as it did before the check */
export const START_CHECK_MS = 30_000

/** The host's own re-check of a signed-out tool (#2445): no window need be open for held mail to go once the person signs in */
export type SignInRecheck = {
  /** The tool's detect, as `agents.detect` runs it */
  detect(tool: ToolName): Promise<ToolSetup>
  /** Whether any mail waits for a session of the tool */
  held(tool: ToolName): boolean
  /** The tool is signed in again: the mail held for its sessions goes */
  released(tool: ToolName): void
  everyMs?: number
}

/** The re-check over this host's sessions, adapters and mailbox, read when it runs: the mailbox is wired after the manager */
export function signInRecheckFor(d: {
  sessions: () => SessionInfo[]
  adapters: ReadonlyMap<ToolName, Pick<AgentAdapter, 'detect'>>
  mail: () => Pick<MailHooks, 'undelivered' | 'sessionChanged'> | null
}): SignInRecheck {
  const of = (tool: ToolName) => d.sessions().filter((s) => s.tool === tool)
  return {
    detect: async (tool) => {
      const a = d.adapters.get(tool)
      if (!a) throw new Error(`no adapter for ${tool}`)
      return setupOf(await a.detect())
    },
    held: (tool) => of(tool).some((s) => d.mail()?.undelivered?.(s.id) === true),
    released: (tool) => {
      for (const s of of(tool)) d.mail()?.sessionChanged(s.id)
    },
  }
}

/**
 * A tool a session's turn found signed out (`not_logged_in`), until a detect finds it otherwise:
 * - mail to its sessions is held (`holds`, the mail bridge's receiver, #2445), as mail to a session at a card or a usage limit is, rather
 *   than spending its tries on turns that end signed out. While some is held the host detects the tool every few minutes (`SignInRecheck`),
 *   and a detect that finds it signed in, the host's or a window's, lets it go;
 * - one its last detect found signed in from a terminal is told to every window at once (`tool_setup`), not at its next detect. A window
 *   keeps the setup it was told over what it detects, so once a tool is told, every detect here that finds it in another state is told too.
 *   A tool with a sign-in of its own, or none, says so in its detect, and is left to it
 */
export class ToolSignIns {
  private readonly terminal = new Set<ToolName>()
  /** The state each tool was last told in */
  private readonly told = new Map<ToolName, ToolSetupState>()
  private readonly signedOut = new Set<ToolName>()
  /** Tools whose sessions had mail waiting when this host started, until their first detect answers (`checkAtStart`) */
  private readonly unchecked = new Set<ToolName>()
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly emit: (e: NormalizedEvent) => void,
    private readonly toolOf: (sessionId: string) => ToolName | undefined,
    private readonly recheck?: SignInRecheck,
  ) {}

  /** Every session event, as the manager emits it */
  observe(e: NormalizedEvent): void {
    if (e.type !== 'error' || e.error.code !== 'not_logged_in' || !e.sessionId) return
    const tool = this.toolOf(e.sessionId)
    if (!tool) return
    this.signedOut.add(tool)
    if (this.terminal.has(tool)) this.tell(tool, setupOfDetection(true, false))
  }

  /** What a detect found of `tool` */
  detected(tool: ToolName, setup: ToolSetup): void {
    if (setup.signIn === 'terminal') this.terminal.add(tool)
    else this.terminal.delete(tool)
    if (this.told.has(tool)) this.tell(tool, setup)
    // Only a sign-in found: a detect that timed out or could not tell (`not_installed`, `unknown`) would release mail into a turn that ends signed out
    if (setup.state === 'ready' && this.signedOut.delete(tool)) this.recheck?.released(tool)
  }

  /**
   * At the host's start, before delivery: what a host before this one held is not known here (the set is in memory), so each tool
   * whose sessions have mail waiting holds it until a detect answers. Signed out, it stays held and the re-check takes over; any other
   * answer, a failed detect or none within `START_CHECK_MS`, lets it go as before (#2614)
   */
  checkAtStart(tools: Iterable<ToolName>): Promise<void> {
    const r = this.recheck
    if (!r) return Promise.resolve()
    const waiting = [...tools].filter((t) => r.held(t))
    for (const t of waiting) this.unchecked.add(t)
    return Promise.all(waiting.map(async (tool) => {
      const setup = await withTimeout(r.detect(tool), START_CHECK_MS, `${tool}'s detect`).catch((e: unknown) => {
        console.error(`[sign-in] ${tool}: the start's check failed; its mail goes (${errorMessage(e)})`)
        return null
      })
      this.unchecked.delete(tool)
      if (setup?.state === 'signed_out') this.signedOut.add(tool)
      if (setup) this.detected(tool, setup)
      if (this.signedOut.has(tool)) this.recheckLater()
      else r.released(tool)
    })).then(() => {})
  }

  /** Whether mail to a session of `tool` waits for its sign-in; holding some starts the host's re-check */
  holds(tool: ToolName): boolean {
    if (this.unchecked.has(tool)) return true
    if (!this.signedOut.has(tool)) return false
    this.recheckLater()
    return true
  }

  private recheckLater(): void {
    if (this.timer || !this.recheck) return
    // Unref'd: a host stopping does not wait for it
    this.timer = setTimeout(() => void this.recheckNow(), this.recheck.everyMs ?? SIGN_IN_RECHECK_MS)
    this.timer.unref?.()
  }

  /** Each signed-out tool mail still waits for is detected; one still signed out is asked again later, one nothing waits for is not */
  private async recheckNow(): Promise<void> {
    this.timer = null
    const r = this.recheck
    if (!r) return
    for (const tool of [...this.signedOut]) {
      try {
        if (!r.held(tool)) continue
        this.detected(tool, await r.detect(tool))
      } catch (e) {
        console.error(`[sign-in] ${tool}: the re-check failed; it runs again later (${errorMessage(e)})`)
      }
      if (this.signedOut.has(tool)) this.recheckLater()
    }
  }

  private tell(tool: ToolName, setup: ToolSetup): void {
    if (this.told.get(tool) === setup.state) return
    this.told.set(tool, setup.state)
    this.emit({ type: 'tool_setup', tool, setup })
  }
}
