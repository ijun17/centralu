import { busyWith, errorMessage, handoffOpening, presetWithin, SESSION_HANDOFF, type PresetAction, type SessionInfo, type ToolName } from '@cc/protocol'
import type { HandoffRefused, HandoffResult } from '../adapters/contract.js'
import type { HostAsk, HostAskAnswer } from './host-cards.js'
import type { HandedOffBy, SessionTexts } from './session-texts.js'
import { trustedJsonText } from '../kernel/json-value.js'
import { isOrdinary } from './session-facts.js'

/**
 * What the handoff flow reaches of the session manager (#428), each member read when used: the manager builds it with
 * getters for its fields, never a copy of them.
 */
export type HandoffFlowHost = {
  readonly sessionTexts: Pick<SessionTexts, 'assistantFrom'>
  readonly meta: ReadonlyMap<string, SessionInfo>
  askHost(sessionId: string, detail: HostAsk['detail'], signal?: AbortSignal): Promise<HostAskAnswer>
  /** Why this tool cannot start a session here (unknown, not installed, signed out), or null */
  toolProblem(tool: string): Promise<string | null>
  /** `HostCardsHost.presetAsks`, by the caller's own preset (#603); one let through is logged only when `log` is given */
  presetAsks(sessionId: string, action: PresetAction, risky: boolean, log?: string): boolean
  cwdFor(m: SessionInfo): string
  createSession(params: {
    projectId: string
    cwd: string
    tool: ToolName
    model?: string
    effort?: string
    verbosity?: string
    serviceTier?: string
    permissionPreset: SessionInfo['permissionPreset']
    initialPrompt: string
    /** Who sent the opening: the Assistant, so it is stored and shown as its words, never the person's (FR-11) */
    initialFrom: { sessionId: string; name: string }
    handoff: { from: string; note: string; fromSessionId: string }
    handedOffBy: (successorId: string) => HandedOffBy
  }): Promise<SessionInfo>
  rename(sessionId: string, name: string): void
  exportHandoffRecord(sessionId: string, toTool?: string): Promise<{ text: string; path: string }>
}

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

  constructor(private readonly host: HandoffFlowHost) {}

  /** Why `target` cannot be handed off by `callerId` now, or null */
  private refusal(callerId: string, target: SessionInfo): HandoffRefused | null {
    const name = target.name
    if (target.id === callerId) return { why: 'self' }
    if (this.running.has(target.id)) return { why: 'running', name }
    if (!isOrdinary(target)) return { why: 'notOrdinary', name }
    if (target.worktree) return { why: 'worktree', name }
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
   * at rest is `refusal`'s, checked before and after. A caller that cannot be read asks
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
    const tool = opts.tool ?? target.tool
    const instructions = opts.instructions?.trim() || undefined
    const refused = this.refusal(callerId, target)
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
      const decision = await this.host.askHost(callerId, { kind: 'other', about: SESSION_HANDOFF, raw: this.question(target, tool, instructions) }, signal)
      if (decision === 'deny') return loggedHandoffRefusal(callerId, target.id, { why: 'denied', name: target.name })
      if (decision === null) return loggedHandoffRefusal(callerId, target.id, { why: 'withdrawn' })
      always = decision === 'always'
    }
    // Read again: the target may have started a turn, gone, or been handed off while the card stood
    const now = this.host.meta.get(target.id)
    if (!now) return loggedHandoffRefusal(callerId, target.id, { why: 'gone', name: target.name })
    const again = this.refusal(callerId, now)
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
   * Starts the successor as the window does: every setting of the original when the tool stays, none of the
   * tool-specific ones when it changes, the original's preset and name, and the note as a marker (`createSession`'s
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
    const same = tool === target.tool
    const callerName = this.host.meta.get(callerId)?.name ?? 'Assistant'
    const info = await this.host.createSession({
      projectId: target.projectId!,
      cwd: this.host.cwdFor(target),
      tool,
      ...(same && target.model ? { model: target.model } : {}),
      ...(same && target.effort ? { effort: target.effort } : {}),
      ...(same && target.verbosity ? { verbosity: target.verbosity } : {}),
      ...(same && target.serviceTier ? { serviceTier: target.serviceTier } : {}),
      permissionPreset: target.permissionPreset,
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
   * The card's one question: what is handed off, to what, from which note, and what stays. Every name in it is someone
   * else's text (the target's name, the tool the model asked for, its words), so each is JSON-quoted on one line and
   * cannot read as the card's own sentence; the words are cut at 400 characters and say so.
   */
  private question(target: SessionInfo, tool: ToolName, instructions: string | undefined): string {
    const name = trustedJsonText(target.name)
    const words = instructions
      ? ` The Assistant adds, as JSON: ${trustedJsonText(instructions.slice(0, 400))}` +
        (instructions.length > 400 ? ` (cut here; ${instructions.length} characters in all, given whole to the new session).` : '')
      : ''
    return (
      `Allow the Assistant to hand off the session ${name} to a fresh session of the tool ${trustedJsonText(tool)}? ` +
      'The note is built from its stored conversation; the session is not asked. ' +
      `${name} stays, the sessions it started move to the new session, the apps it attached are copied to it (one it was allowed only once is not), and the new session runs under the ${target.permissionPreset} preset.` +
      words
    )
  }
}
