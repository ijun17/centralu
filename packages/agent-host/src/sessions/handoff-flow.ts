import { busyWith, errorMessage, handoffOpening, handoffPrompt, SESSION_HANDOFF, type SessionInfo, type ToolName } from '@cc/protocol'
import type { HandoffRefused, HandoffResult } from '../adapters/contract.js'
import type { Store } from '../dev-services/store.js'
import { TurnWait } from './turn-wait.js'
import type { HostAsk, HostAskAnswer } from './host-cards.js'
import type { HandedOffBy, SessionTexts } from './session-texts.js'
import { trustedJsonText } from '../json-value.js'
import { presetWithin } from './start-agent.js'
import { raceBound } from '../timing.js'
import { isOrdinary } from './session-facts.js'

/**
 * What the handoff flow reaches of the session manager (#428), each member read when used: the manager builds it with
 * getters for its fields, never a copy of them.
 */
export type HandoffFlowHost = {
  readonly sessionTexts: Pick<SessionTexts, 'assistantFrom'>
  readonly meta: ReadonlyMap<string, SessionInfo>
  readonly store: Store
  /** `log`: what the auto log line names instead of the card's kind */
  askHost(sessionId: string, detail: HostAsk['detail'], signal?: AbortSignal, card?: { log?: string }): Promise<HostAskAnswer>
  /** Why this tool cannot start a session here (unknown, not installed, signed out), or null */
  toolProblem(tool: string): Promise<string | null>
  /** The caller's own `auto` (#603): asked with no `boundary` it only answers; with one, it also logs the allowance */
  autoBoundaryOpen(sessionId: string, boundary?: string): boolean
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
  send(sessionId: string, text: string, attachments: undefined, from: { sessionId: string; name: string }): Promise<void>
  exportHandoffRecord(sessionId: string, toTool?: string): Promise<{ text: string; path: string }>
  exportHandoffNote(sessionId: string, afterSeq: number): Promise<{ text: string; path: string } | null>
  /** Waits that read a session's turn as it ends (`TurnWait`), as start_agent's observers do */
  readonly turnObservers: Map<string, Set<TurnWait>>
}

/** How the handoff waits (tests shorten them) */
export type HandoffTimings = {
  /** How long one call may wait for an agent's note before answering "still writing": under the Codex bridge's 280 s */
  callMs: number
  /** How long the note may take in all before the handoff gives up, as the window's own handoff does */
  noteMs: number
}

const TIMINGS: HandoffTimings = { callMs: 240_000, noteMs: 10 * 60_000 }

/**
 * One handoff the tool started. `done` is the whole of it (the record or the agent's note, then the successor), so a
 * second call that finds it waits on the same work and never starts another successor.
 */

type Run = {
  callerId: string
  targetId: string
  done: Promise<HandoffResult>
}

/** A handoff's refusal, logged with who asked and for which session (#694 review) */
export function loggedHandoffRefusal(callerId: string, targetId: string, refused: HandoffRefused): HandoffResult & { ok: false } {
  console.error(`[agent-host] handoff_session by ${callerId.slice(0, 8)} of ${targetId.slice(0, 8)} refused: ${JSON.stringify(refused)}`)
  return { ok: false, refused }
}

/**
 * The Assistant's handoff_session (#694): a session is handed to a fresh one, which starts from a note, as the window's session
 * menu does, with the same note, first message, move of the original's children (#693) and copy of its attached apps (#1638).
 * **Who may hand off what.** Only the Assistant has the tool (`profileAllows`). Its target is a session of its own view on this
 * computer, and of those only a project's ordinary session: never itself, an Assistant or coordinator, an app's session (whose
 * tie to the app the successor would not carry), a worktree session or a session mid-turn (both refused, never cut short). The
 * person's consent is a card in the Assistant's own session for each handoff, unless the Assistant runs under `auto` (#603,
 * logged), the person answered "always" on an earlier card (which lasts while this host serves that Assistant), or the handoff
 * guards nothing (`covered`, #1509, owner 2026-10-24). The checks run again after the card: the target may have started a turn
 * meanwhile. What moves is what the person's own handoff moves; `moveChildren` checks no authority itself, so every check above
 * precedes it. The original stays; the successor runs with the original's preset, which the card names.
 */
export class HandoffFlow {
  /** Handoffs running now, by the session being handed off: two at once would start two successors */
  private readonly running = new Map<string, Run>()
  /** Assistants the person told "always" on a handoff card, while this host serves them */
  private readonly always = new Set<string>()

  constructor(
    private readonly host: HandoffFlowHost,
    private readonly timings: HandoffTimings = TIMINGS,
  ) {}

  /** Why `target` cannot be handed off by `callerId` now, or null */
  private refusal(callerId: string, target: SessionInfo, mode: 'record' | 'agent'): HandoffRefused | null {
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
    if (mode === 'agent' && target.state === 'error') return { why: 'errorState', name }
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

  async handoff(
    callerId: string,
    target: SessionInfo,
    opts: { tool?: ToolName; mode?: 'record' | 'agent'; instructions?: string },
    signal?: AbortSignal,
  ): Promise<HandoffResult> {
    const started = Date.now()
    const mode = opts.mode ?? 'record'
    const tool = opts.tool ?? target.tool
    const instructions = opts.instructions?.trim() || undefined
    const refused = this.refusal(callerId, target, mode)
    if (refused) return loggedHandoffRefusal(callerId, target.id, refused)
    // The tool is checked before any card: a name that cannot start a session never reaches the person's eyes
    const problem = await this.host.toolProblem(tool)
    if (problem) return loggedHandoffRefusal(callerId, target.id, { why: 'failed', error: problem })

    let always = false
    // Whether no card stood for this call (#1509); the presets are then read once more where the successor starts, as an agent's note takes minutes
    let uncarded = false
    /*
     * Under `auto` no card is raised, and the allowance is logged only once this call holds the session (#797): a burst of
     * calls would log "allowed" for each before all but one were refused. Asked here without logging.
     */
    const viaAuto = this.host.autoBoundaryOpen(callerId)
    // The session as it is after the tool check awaited, not the object the call came with
    const covered = this.covered(callerId, this.host.meta.get(target.id) ?? target)
    uncarded = !viaAuto && covered && !this.always.has(callerId)
    if (!viaAuto && !covered && !this.always.has(callerId)) {
      const decision = await this.host.askHost(
        callerId,
        { kind: 'other', about: SESSION_HANDOFF, raw: this.question(target, tool, mode, instructions) },
        signal,
        { log: `${SESSION_HANDOFF} of ${target.id} (${mode}, to ${tool})` },
      )
      if (decision === 'deny') return loggedHandoffRefusal(callerId, target.id, { why: 'denied', name: target.name })
      if (decision === null) return loggedHandoffRefusal(callerId, target.id, { why: 'withdrawn' })
      always = decision === 'always' || decision === 'always_project'
    }
    // Read again: the target may have started a turn, gone, or been handed off while the card stood
    const now = this.host.meta.get(target.id)
    if (!now) return loggedHandoffRefusal(callerId, target.id, { why: 'gone', name: target.name })
    const again = this.refusal(callerId, now, mode)
    if (again) return loggedHandoffRefusal(callerId, now.id, again)
    // "Always" counts only for a call that went through every check: a refused one grants nothing
    if (always) this.always.add(callerId)

    // Claimed before anything is awaited, and held until the whole handoff ends
    const run: Run = { callerId, targetId: now.id, done: Promise.resolve({ ok: false, refused: { why: 'failed', error: '' } }) }
    this.running.set(now.id, run)
    // Read again with the log: an Assistant moved off `auto` meanwhile was never asked, so it gets nothing
    if (viaAuto && !this.host.autoBoundaryOpen(callerId, `${SESSION_HANDOFF} of ${now.id} (${mode}, to ${tool})`)) {
      this.running.delete(now.id)
      return loggedHandoffRefusal(callerId, now.id, { why: 'leftAuto' })
    }
    run.done = (mode === 'record' ? this.fromRecord(callerId, now, tool, instructions, uncarded) : this.fromAgent(callerId, now, tool, instructions, uncarded)).then((r) => {
      if (this.running.get(now.id) === run) this.running.delete(now.id)
      return r
    })
    return this.waitOn(run, started, signal)
  }

  private async fromRecord(callerId: string, target: SessionInfo, tool: ToolName, instructions: string | undefined, uncarded: boolean): Promise<HandoffResult> {
    try {
      const note = await this.host.exportHandoffRecord(target.id, tool)
      return await this.succeed(callerId, target, tool, note, 'record', instructions, uncarded)
    } catch (e) {
      return { ok: false, refused: { why: 'failed', error: errorMessage(e) } }
    }
  }

  /**
   * Agent mode: the session is asked, as the window asks it, with the Assistant named as the sender. The note is
   * read from the store once the turn ends (`exportHandoffNote`), never from the screen.
   */
  private async fromAgent(callerId: string, target: SessionInfo, tool: ToolName, instructions: string | undefined, uncarded: boolean): Promise<HandoffResult> {
    const before = this.host.store.messages.loadMessages(target.id, 1).at(-1)?.seq ?? 0
    // Watched before the send, since an adapter can emit the turn's events while sending
    const turn = new TurnWait()
    const readers = this.host.turnObservers.get(target.id) ?? new Set<TurnWait>()
    readers.add(turn)
    this.host.turnObservers.set(target.id, readers)
    try {
      try {
        await this.host.send(target.id, handoffPrompt(), undefined, { sessionId: callerId, name: this.host.meta.get(callerId)?.name ?? 'Assistant' })
      } catch (e) {
        return { ok: false, refused: { why: 'askFailed', name: target.name, error: errorMessage(e) } }
      }
      return await this.awaitNote(callerId, target, tool, before, instructions, turn, uncarded)
    } finally {
      readers.delete(turn)
      if (readers.size === 0 && this.host.turnObservers.get(target.id) === readers) this.host.turnObservers.delete(target.id)
    }
  }

  /** Waits on a run for what is left of the call's bound: its result, or "still running" while the run goes on by itself */
  private async waitOn(run: Run, started: number, signal?: AbortSignal): Promise<HandoffResult> {
    const left = Math.max(0, this.timings.callMs - (Date.now() - started))
    const r = await raceBound(run.done, left, signal)
    if (r !== 'bound' && r !== 'aborted') return r
    const target = this.host.meta.get(run.targetId)
    return { ok: true, state: 'writing', sessionId: run.targetId, sessionName: target?.name ?? run.targetId }
  }

  /**
   * Waits for the turn that writes the agent's note, then starts the successor. Never throws: a failure is the result.
   * The turn's end is read as start_agent reads a child's (`TurnWait`, #428): one that failed, hit a limit or was
   * stopped answers at once and says how, where polling the session's state waited out the whole bound and blamed it.
   */
  private async awaitNote(callerId: string, target: SessionInfo, tool: ToolName, before: number, instructions: string | undefined, turn: TurnWait, uncarded: boolean): Promise<HandoffResult> {
    const name = target.name
    try {
      const r = await raceBound(turn.done.then(() => null, (e: Error) => e), this.timings.noteMs)
      if (r === 'bound' || r === 'aborted') return { ok: false, refused: { why: 'noteTimeout', name, ms: this.timings.noteMs } }
      if (r) return { ok: false, refused: { why: 'noteFailed', name, error: r.message } }
      const cur = this.host.meta.get(target.id)
      if (!cur) return { ok: false, refused: { why: 'disappeared', name } }
      const got = await this.host.exportHandoffNote(target.id, before)
      if (!got) return { ok: false, refused: { why: 'noNote', name } }
      return await this.succeed(callerId, cur, tool, got, 'agent', instructions, uncarded)
    } catch (e) {
      return { ok: false, refused: { why: 'failed', error: errorMessage(e) } }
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
    mode: 'record' | 'agent',
    instructions: string | undefined,
    uncarded: boolean,
  ): Promise<HandoffResult> {
    // No card stood for this call, so the successor's preset must still be within the Assistant's: the original may have been raised while it wrote its note
    if (uncarded && !this.covered(callerId, target)) {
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
      handedOffBy: (successorId) => ({ by: callerName, tool, successorId, mode }),
    })
    this.host.rename(info.id, target.name)
    console.error(`[agent-host] assistant ${callerId.slice(0, 8)} handed off ${target.id.slice(0, 8)} -> ${info.id.slice(0, 8)} (${mode}, ${tool})`)
    return { ok: true, state: 'done', sessionId: info.id, sessionName: target.name, tool, mode, from: target.id, path: note.path }
  }

  /**
   * The card's one question: what is handed off, to what, from which note, and what stays. Every name in it is someone
   * else's text (the target's name, the tool the model asked for, its words), so each is JSON-quoted on one line and
   * cannot read as the card's own sentence; the words are cut at 400 characters and say so.
   */
  private question(target: SessionInfo, tool: ToolName, mode: 'record' | 'agent', instructions: string | undefined): string {
    const name = trustedJsonText(target.name)
    const words = instructions
      ? ` The Assistant adds, as JSON: ${trustedJsonText(instructions.slice(0, 400))}` +
        (instructions.length > 400 ? ` (cut here; ${instructions.length} characters in all, given whole to the new session).` : '')
      : ''
    return (
      `Allow the Assistant to hand off the session ${name} to a fresh session of the tool ${trustedJsonText(tool)}? ` +
      (mode === 'record' ? 'The note is built from its stored conversation; the session is not asked. ' : 'The session is asked to write the note first. ') +
      `${name} stays, the sessions it started move to the new session, the apps it attached are copied to it (one it was allowed only once is not), and the new session runs under the ${target.permissionPreset} preset.` +
      words
    )
  }
}
