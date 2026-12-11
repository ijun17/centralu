import { ASSISTANT_KIND, busyWith, errorMessage, HANDOFF_FROM_ELSEWHERE, handoffOpening, heirSettings, presetWithin, SESSION_HANDOFF, usableDefaults, type ModelOption, type NormalizedEvent, type PresetAction, type SessionInfo, type ToolDefaults, type ToolName } from '@cc/protocol'
import type { ChangeAsker } from '../change-card.js'
import type { HandedOffBy, SessionTexts } from '../session-texts.js'
import { isAssistantRow, isOrdinary } from '../session-facts.js'
import { rpcError } from '../../kernel/rpc-error.js'
import type { SessionCore } from '../session-core.js'
import type { SessionsModules } from '../other-modules.js'
import type { HandoffChildren } from './handoff-children.js'
import { assistantHome } from '../../data-dir.js'

/**
 * Why a handoff was refused, which the tool words: the caller itself, a linked machine's session, no such session (`hint`: the
 * stale-id hint), one already being handed off, not an ordinary session, in a worktree, background work, a turn running (`busy`: the card it
 * waits on, question or approval, or its state), the person's no or a withdrawn card, gone meanwhile, the caller left
 * auto, the presets changed before the successor, or a failure's own words
 */
export type HandoffRefused =
  | { why: 'self' | 'remote' | 'withdrawn' }
  | { why: 'unknown'; id: string; hint: string }
  | { why: 'running' | 'notOrdinary' | 'worktree' | 'background' | 'denied' | 'gone' | 'presetChanged'; name: string }
  | { why: 'midTurn'; sessionId: string; name: string; busy: string }
  | { why: 'failed'; error: string }

/** What handoff_session answers (#694): refused, or done (the successor is `sessionId`, named as the original `from`) */
export type HandoffResult =
  | { ok: false; refused: HandoffRefused }
  | { ok: true; sessionId: string; sessionName: string; tool: ToolName; from: string; path: string }

/**
 * What the handoff flow reaches of the sessions (#428), each member read when used: the sessions module builds it with
 * getters for its fields, never a copy of them.
 */
export type HandoffFlowHost = {
  readonly sessionTexts: Pick<SessionTexts, 'assistantFrom' | 'handoffCard' | 'handoffRefused'>
  readonly meta: SessionCore['meta']
  askHost: ChangeAsker['askHost']
  /** Why this tool cannot start a session here (unknown, not installed, signed out), or null */
  toolProblem(tool: string): Promise<string | null>
  /** The successor's tool when the caller names none (`ToolRegistry.heirTool`) */
  heirTool(target: SessionInfo): ToolName
  /** `HostCardsHost.presetAsks`, by the caller's own preset (#603); one let through is logged only when `log` is given */
  presetAsks(sessionId: string, action: PresetAction, risky: boolean, log?: string): boolean
  sessionOf(sessionId: string): SessionInfo
  readonly store: { readonly projects: { projectToolDefaults(projectId: string): Record<string, ToolDefaults> } }
  listModels(tool: ToolName): Promise<{ supported: boolean; models: ModelOption[] }>
  readonly emit: (e: NormalizedEvent) => void
  /** `SessionLayout.handedOff`: the successor takes the original's panel in the stored grid */
  readonly layout: { handedOff(from: string, to: string): void }
  setStarred(sessionId: string, starred: boolean): void
  readonly trash: { trashSession(sessionId: string, removeWorktree?: boolean, removeExternal?: boolean): Promise<void> }
  createSession(params: {
    /** Null with the Assistant's kind: the Assistant's own successor (#2783, #2784) */
    projectId: string | null
    kind?: typeof ASSISTANT_KIND
    cwd: string
    tool: ToolName
    model?: string
    effort?: string
    verbosity?: string
    serviceTier?: string
    permissionPreset: SessionInfo['permissionPreset']
    /** With `handoff`; a reset of the Assistant has neither */
    initialPrompt?: string
    /** Who sent the opening: the Assistant, so it is stored and shown as its words, never the person's (FR-11) */
    initialFrom?: { sessionId: string; name: string }
    handoff?: { from: string; note: string; fromSessionId: string; removesOriginal?: boolean }
    handedOffBy?: (successorId: string) => HandedOffBy
    /** The person's own window: the successor's tool becomes the project's default */
    personsPick?: true
  }): Promise<SessionInfo>
  rename(sessionId: string, name: string): void
  exportHandoffRecord(sessionId: string, toTool?: string): Promise<{ text: string; path: string }>
  /** The Assistant now, and its role's unsettled mail sent on to a new one */
  readonly assistantSlot: { assistantPeek(): SessionInfo | null; roleFollows(assistantId: string): void }
}

/** How a replace goes: in the Assistant's seat or a project's, the original's record kept as a note, the original archived, the pick remembered */
type ReplaceHow = { assistant: boolean; keeps: boolean; deleteOld: boolean; personsPick: boolean }

/** The Assistant's reset (#2784): no note, the one before archived */
const RESET: ReplaceHow = { assistant: true, keeps: false, deleteOld: true, personsPick: false }

/** A handoff's refusal, logged with who asked and for which session */
export function loggedHandoffRefusal(callerId: string, targetId: string, refused: HandoffRefused): HandoffResult & { ok: false } {
  console.error(`[agent-host] handoff_session by ${callerId.slice(0, 8)} of ${targetId.slice(0, 8)} refused: ${JSON.stringify(refused)}`)
  return { ok: false, refused }
}

/**
 * The Assistant's handoff_session (#694): a session is handed to a fresh one, which starts from a note, as the window's session
 * menu does, with the same note, first message, move of the original's children (#693) and copy of its attached apps (#1638).
 * **Who may hand off what.** Only the Assistant has the tool (`profileAllows`). Its target is a session of its own view on this
 * computer, and of those only a project's ordinary session: never itself, an Assistant, an app's session (whose
 * tie to the app the successor would not carry), a worktree session or a session mid-turn (both refused, never cut short). The
 * person's consent is a card in the Assistant's own session for each handoff, unless the Assistant runs under `auto` (#603,
 * logged), the person answered "always" on an earlier card (which lasts while this host serves that Assistant), or the handoff
 * guards nothing (`covered`, #1509, owner 2026-10-24). The checks run again after the card: the target may have started a turn
 * meanwhile. What moves is what the person's own handoff moves; `moveChildren` checks no authority itself, so every check above
 * precedes it. The original stays; the successor runs with the original's preset, which the card names.
 */
export class HandoffFlow {
  /** Handoffs running now, by the session being handed off: two at once would start two successors */
  private readonly running = new Set<string>()
  /** Assistants the person told "always" on a handoff card, while this host serves them */
  private readonly always = new Set<string>()

  constructor(
    private readonly host: HandoffFlowHost,
    private readonly modules: () => Pick<SessionsModules, 'projects'>,
    /** A reset gives the new Assistant what the one before had: its children and open mail */
    private readonly children: Pick<HandoffChildren, 'moveChildren'>,
  ) {}

  /** Why no one may hand `target` off now (the window's handoff and the Assistant's), or null; the person may replace the Assistant (`assistant`) */
  private refusal(target: SessionInfo, assistant = false): HandoffRefused | null {
    const name = target.name
    if (this.running.has(target.id)) return { why: 'running', name }
    if (!assistant && !isOrdinary(target)) return { why: 'notOrdinary', name }
    if (target.worktree) return { why: 'worktree', name }
    return null
  }

  /**
   * Why `callerId`, an Assistant, cannot hand `target` off now, or null: `refusal`, and neither itself nor a session at work, which
   * the person's window may hand off after its own warning
   */
  private assistantRefusal(callerId: string, target: SessionInfo): HandoffRefused | null {
    if (target.id === callerId) return { why: 'self' }
    const refused = this.refusal(target)
    if (refused) return refused
    const name = target.name
    const busy = busyWith(target)
    // Its own background work runs (#2158): the successor's start ends the original's process, and the work with it
    if (busy === 'background') return { why: 'background', name }
    if (busy !== null) {
      const why = busy === 'question' || busy === 'approval' ? busy : target.state
      return { why: 'midTurn', sessionId: target.id, name, busy: why }
    }
    return null
  }

  /**
   * Whether this handoff needs no card (#1509): the successor runs under the original's preset (`succeed`), so it is never
   * above it, and it is within the Assistant's own, so the Assistant hands over no power it lacks. The target being
   * at rest is `assistantRefusal`'s, checked before and after. A caller that cannot be read asks
   */
  private covered(callerId: string, target: SessionInfo): boolean {
    const caller = this.host.meta.get(callerId)
    return caller !== undefined && presetWithin(target.permissionPreset, caller.permissionPreset)
  }

  /** Whether the caller's preset asks about handing `target` off (`PRESET_ASKS.handoff`; risky: a successor above the caller) */
  private asks(callerId: string, target: SessionInfo, log?: string): boolean {
    return this.host.presetAsks(callerId, 'handoff', !this.covered(callerId, target), log)
  }

  async handoff(
    callerId: string,
    target: SessionInfo,
    opts: { tool?: ToolName; instructions?: string },
    signal?: AbortSignal,
  ): Promise<HandoffResult> {
    const tool = opts.tool ?? this.host.heirTool(target)
    const instructions = opts.instructions?.trim() || undefined
    const refused = this.assistantRefusal(callerId, target)
    if (refused) return loggedHandoffRefusal(callerId, target.id, refused)
    // The tool is checked before any card: a name that cannot start a session never reaches the person's eyes
    const problem = await this.host.toolProblem(tool)
    if (problem) return loggedHandoffRefusal(callerId, target.id, { why: 'failed', error: problem })

    let always = false
    /*
     * Read for the session as it is after the tool check awaited, without logging: an allowance is logged only once this
     * call holds the session (#797), as a burst of calls would log "allowed" for each before all but one were refused.
     * With no card (#1509), the table is read again where the successor starts, after the record is built
     */
    const uncarded = !this.asks(callerId, this.host.meta.get(target.id) ?? target)
    if (!uncarded && !this.always.has(callerId)) {
      const decision = await this.host.askHost(callerId, { kind: 'other', about: SESSION_HANDOFF, raw: this.host.sessionTexts.handoffCard({ name: target.name, tool, preset: target.permissionPreset, instructions }) }, signal)
      if (decision === 'deny') return loggedHandoffRefusal(callerId, target.id, { why: 'denied', name: target.name })
      if (decision === null) return loggedHandoffRefusal(callerId, target.id, { why: 'withdrawn' })
      always = decision === 'always'
    }
    // Read again: the target may have started a turn, gone, or been handed off while the card stood
    const now = this.host.meta.get(target.id)
    if (!now) return loggedHandoffRefusal(callerId, target.id, { why: 'gone', name: target.name })
    const again = this.assistantRefusal(callerId, now)
    if (again) return loggedHandoffRefusal(callerId, now.id, again)
    // "Always" counts only for a call that went through every check: a refused one grants nothing
    if (always) this.always.add(callerId)

    // Claimed before anything is awaited, and held until the whole handoff ends
    this.running.add(now.id)
    try {
      // Read again with the log: a caller the table asks now, its preset or the session's changed meanwhile, was never asked
      if (uncarded && this.asks(callerId, now, `${SESSION_HANDOFF} of ${now.id} (to ${tool})`)) {
        return loggedHandoffRefusal(callerId, now.id, { why: 'presetChanged', name: now.name })
      }
      const note = await this.host.exportHandoffRecord(now.id, tool)
      return await this.succeed(callerId, now, tool, note, instructions, uncarded)
    } catch (e) {
      return { ok: false, refused: { why: 'failed', error: errorMessage(e) } }
    } finally {
      this.running.delete(now.id)
    }
  }

  /**
   * Starts the successor as the window does (`heirSettings`), with the original's name and the note as a marker (`createSession`'s
   * `handoff`, which moves the children before the first message is sent). The original stays and is told.
   */
  private async succeed(
    callerId: string,
    target: SessionInfo,
    tool: ToolName,
    note: { text: string; path: string },
    instructions: string | undefined,
    uncarded: boolean,
  ): Promise<HandoffResult> {
    // No card stood for this call, so the table must still ask nothing: the original may have been raised while its record was built
    if (uncarded && this.asks(callerId, target)) {
      return { ok: false, refused: { why: 'presetChanged', name: target.name } }
    }
    const callerName = this.host.meta.get(callerId)?.name ?? 'Assistant'
    const projectId = target.projectId!
    const info = await this.host.createSession({
      projectId,
      cwd: this.modules().projects.registry.cwdOf(projectId),
      ...heirSettings(target, tool, await this.remembered(projectId, tool)),
      initialPrompt: handoffOpening(target.name, note.text, note.path, instructions ? { from: this.host.sessionTexts.assistantFrom(callerName), text: instructions } : undefined),
      initialFrom: { sessionId: callerId, name: callerName },
      handoff: { from: target.name, note: note.text, fromSessionId: target.id },
      // The original's one line about it, with what moved (#2360)
      handedOffBy: (successorId) => ({ by: callerName, tool, successorId }),
    })
    this.host.rename(info.id, target.name)
    console.error(`[agent-host] assistant ${callerId.slice(0, 8)} handed off ${target.id.slice(0, 8)} -> ${info.id.slice(0, 8)} (${tool})`)
    return { ok: true, sessionId: info.id, sessionName: target.name, tool, from: target.id, path: note.path }
  }

  /**
   * The window's handoff (`agents.handoff`, R4): the steps the window took one by one, here in one call (`replace`), so a
   * window closed halfway leaves no half-done handoff. Who may call it is the method's rights ('asks').
   */
  async forWindow(sessionId: string, opts: { tool: ToolName; deleteOld: boolean }, personsPick: boolean): Promise<SessionInfo> {
    const target = this.host.sessionOf(sessionId)
    // The Assistant hands off too (#2783), and its successor takes the role, so the one before always goes
    const assistant = this.host.assistantSlot.assistantPeek()?.id === sessionId
    return this.replace(target, opts.tool, { assistant, keeps: true, deleteOld: assistant || opts.deleteOld, personsPick })
  }

  /**
   * The person's reset of the Assistant (`assistant.reset`, #2784): a new, empty Assistant with the same settings takes its
   * place, what the one before had (its children and open mail) moves along, and the one before is archived
   */
  async resetAssistant(): Promise<SessionInfo> {
    const target = this.host.assistantSlot.assistantPeek()
    if (!target) throw rpcError('There is no Assistant to reset')
    return this.replace(target, target.tool, RESET)
  }

  /**
   * One path for a window's handoff and the Assistant's reset: the successor stands in the original's seat (its project, or the
   * Assistant's home), with the original's settings when the tool stays, else the project's remembered ones for the new tool
   * (`heirSettings`); `keeps` gives it the note of the conversation, else it starts empty.
   * Then its name, then `session_handed_off`, so a grid panel and the Assistant's screen move to it before the original goes;
   * then, with `deleteOld`, the star the successor took over is taken off the original and the original is archived, last, so a
   * failure leaves both standing. What no one may hand off (`refusal`) is refused in the words the Assistant gets, and a session
   * is replaced once at a time.
   */
  private async replace(
    target: SessionInfo,
    tool: ToolName,
    how: ReplaceHow,
  ): Promise<SessionInfo> {
    const sessionId = target.id
    const { projectId } = target
    const seat = how.assistant
      ? ({ projectId: null, kind: ASSISTANT_KIND, cwd: assistantHome() } as const)
      : projectId && { projectId, cwd: this.modules().projects.registry.cwdOf(projectId) }
    if (!seat) throw rpcError(HANDOFF_FROM_ELSEWHERE)
    const refused = this.refusal(target, how.assistant)
    if (refused) throw rpcError(this.host.sessionTexts.handoffRefused(refused))
    // Claimed before anything is awaited, and held until the whole handoff ends
    this.running.add(sessionId)
    try {
      const note = how.keeps ? await this.host.exportHandoffRecord(sessionId, tool) : null
      const info = await this.host.createSession({
        ...seat,
        ...heirSettings(target, tool, seat.projectId ? await this.remembered(seat.projectId, tool) : { model: null, effort: null }),
        ...(note
          ? {
              initialPrompt: handoffOpening(target.name, note.text, note.path),
              // The id tells the host's cleanup the note still has an owner (#106); an original that goes gives the successor all its children (#738)
              handoff: { from: target.name, note: note.text, fromSessionId: sessionId, ...(how.deleteOld ? { removesOriginal: true } : {}) },
            }
          : {}),
        ...(how.personsPick ? { personsPick: true as const } : {}),
      })
      this.host.rename(info.id, target.name)
      await this.retire(sessionId, info.id, how)
      return this.host.meta.get(info.id) ?? info
    } finally {
      this.running.delete(sessionId)
    }
  }

  /**
   * How a replace ends once the successor stands: without a note (a reset) the work moves to it here, it takes the original's
   * place on screen, the original goes with `deleteOld`, and an Assistant's role follows
   */
  private async retire(sessionId: string, heirId: string, how: ReplaceHow): Promise<void> {
    if (!how.keeps) this.children.moveChildren(sessionId, heirId, 'reset')
    // The stored grid every window reads, then the event each window moves the panel on its screen by
    this.host.layout.handedOff(sessionId, heirId)
    this.host.emit({ type: 'session_handed_off', sessionId, to: heirId })
    if (how.deleteOld) {
      // The person chose to replace it, so its star, which the successor took over, does not hold it (#2633); read now, after the record was built
      if (this.host.meta.get(sessionId)?.starred) this.host.setStarred(sessionId, false)
      await this.host.trash.trashSession(sessionId, false, true)
    }
    if (how.assistant) this.host.assistantSlot.roleFollows(heirId)
  }

  /**
   * A replace of the Assistant the last host left part way (#2798): the successor stood and the one before was not archived.
   * Ended as `retire` ends every replace, at this host's start, when no replace runs (#106). After a handoff, whose
   * successor took the children as it started, nothing is left to move
   */
  async finishAssistantReplace(): Promise<void> {
    const heir = this.host.assistantSlot.assistantPeek()
    if (!heir) return
    for (const m of [...this.host.meta.values()]) {
      if (m.id !== heir.id && isAssistantRow(m)) await this.retire(m.id, heir.id, RESET)
    }
  }

  private remembered(projectId: string, tool: ToolName): Promise<ToolDefaults> {
    return usableDefaults(this.host.store.projects.projectToolDefaults(projectId)[tool], () => this.host.listModels(tool))
  }

}
