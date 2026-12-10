import type { Attachment, NormalizedEvent } from '@cc/protocol'
import { withStderrTail } from '../../kernel/stream-text.js'
import { INTERRUPTED_BY_TOOL, withAttachmentPaths, type AgentProcess, type EventSink, type InputObserver, type InputOrigin } from '../contract.js'
import { InputReceipts } from '../input-receipts.js'
import { stopNotEnded, stopUndelivered, undeliveredError } from '../session-kit.js'
import type { CoreIo, RunningTurn, ToolWire, TurnEnding, TurnInput } from './seam.js'
import { isMissingProgram, SessionProcess, toolNotInstalled, type ToolStart } from './tool-process.js'

/**
 * The ledger (docs/plans/session-core.md §3.1, §7.2 PR 5, #1654) for a tool that takes one input at a time (ACP, `agy`): what
 * every such session does the same way, once. The session's phase, the turn that runs and the input it took, the queue, the
 * input receipts, the Stop and its confirmation timer, "interrupted by the tool", undelivered input on an exit and on the close,
 * and the exit itself: a crash in a turn or while opening, asleep when idle (#1397). It runs the session's process through
 * `SessionProcess`, and starts it again on the same conversation for a tool whose Stop ends it (`agy`). The tool's frames
 * and their meaning stay in its `ToolWire`.
 */

/** How long a Stop waits for the tool to end the turn before the person hears it has not taken effect (§2.4) */
export const STOP_CONFIRM_MS = 10_000

/** What a session is doing; the queue drains only in `ready` */
type Phase = 'opening' | 'ready' | 'closed'

/** One input: its receipt's id, the name the host gave it (`turnInputs`), and what the wire writes; `mine`: the person typed it (#2696) */
type Queued = { input: TurnInput; named: string | null; mine?: true }

type Turn = {
  input: Queued
  stopAsked: boolean
  /** The process the turn runs on: its exit ends the turn */
  proc: AgentProcess
  stopTimer?: ReturnType<typeof setTimeout>
}

export type CoreSessionOpts = {
  sessionId: string
  /** The conversation to go on with, or null for a new one */
  resumeExternalId: string | null
  /** Where the process comes from (`startToolProcess`) */
  start: Omit<ToolStart, 'sessionId'>
  /** How long a Stop may wait for the tool's end of the turn (`STOP_CONFIRM_MS`) */
  stopConfirmMs?: number
}

export class CoreSession<W extends ToolWire = ToolWire> {
  readonly ready: Promise<void>
  private phase: Phase = 'opening'
  private turn: Turn | null = null
  private readonly queue: Queued[] = []
  private readonly receipts = new InputReceipts()
  private readonly process: SessionProcess
  /** The process the session runs on now: null before its start, and once it has ended */
  private live: AgentProcess | null = null
  /** Processes this side ended or asked to end (a Stop that ends the process, a replacement): their exit is no crash */
  private readonly expectedExits = new WeakSet<AgentProcess>()
  /** A new process is being started and opened for the next input: the queue waits for it */
  private launching = false
  private lastTurnInputs: string[] = []
  private readonly stopConfirmMs: number

  constructor(
    private readonly core: CoreSessionOpts,
    protected readonly emit: EventSink,
    protected readonly wire: W,
  ) {
    this.stopConfirmMs = core.stopConfirmMs ?? STOP_CONFIRM_MS
    this.process = new SessionProcess(wire.label, wire.launch, { ...core.start, sessionId: core.sessionId, onStart: (proc) => this.watch(proc), ...(wire.install === undefined ? {} : { install: wire.install }) }, core.resumeExternalId)
    this.ready = this.open()
    this.ready.catch(() => {})
  }

  get sessionId(): string {
    return this.core.sessionId
  }

  /** The conversation's id: the one resumed, opened, or said last by the process that runs now */
  get externalId(): string | null {
    return this.process.externalId
  }

  private async open(): Promise<void> {
    await this.openOn(await this.process.start())
    if (this.phase === 'opening') this.phase = 'ready'
    this.drain()
  }

  private async openOn(proc: AgentProcess): Promise<void> {
    const io = this.ioFor(proc)
    const id = this.process.externalId
    const opened = await this.wire.open(io, id === null ? null : { externalId: id })
    if (opened.externalId !== null) io.externalId(opened.externalId)
  }

  private ioFor(proc: AgentProcess): CoreIo {
    return {
      process: proc,
      emit: (e) => this.emit(e),
      inputAccepted: (id) => this.receipts.accept(id),
      externalId: (id) => this.process.noteExternalId(id, proc),
    }
  }

  /** Watched from its start, before the wire reads it: an exit or a failed start comes here once */
  private watch(proc: AgentProcess): void {
    this.live = proc
    let seen = false
    const gone = (code: number | null, err?: Error) => {
      if (seen) return
      seen = true
      this.exited(proc, code, err)
    }
    proc.once('exit', (code: number | null) => gone(code))
    proc.on('error', (err: Error) => gone(null, err))
  }

  send(text: string, opts?: { origin?: InputOrigin; id?: string; compact?: boolean; attachments?: readonly Attachment[] }): void {
    void this.enqueue(text, opts?.id ?? null, opts?.compact === true, undefined, opts?.origin, opts?.attachments)
  }

  sendTracked(text: string, observer?: InputObserver, opts?: { origin?: InputOrigin; id?: string }): Promise<void> {
    return this.enqueue(text, opts?.id ?? null, false, observer, opts?.origin)
  }

  private enqueue(text: string, named: string | null, compact: boolean, observer?: InputObserver, origin?: InputOrigin, attachments?: readonly Attachment[]): Promise<void> {
    const receipt = this.receipts.create(observer)
    if (this.phase === 'closed') {
      this.receipts.fail([receipt.id], new Error(`${this.wire.label} session is closed`))
      return receipt.done
    }
    this.queue.push({ input: { id: receipt.id, text, compact, ...(attachments?.length ? { attachments } : {}) }, named, ...(origin?.kind === 'human' ? { mine: true as const } : {}) })
    if (this.turn && this.wire.turns.interruptForInput && origin?.kind === 'human') {
      this.interruptForInput()
    } else {
      this.drain()
    }
    return receipt.done
  }

  /** The names of the inputs the last turn took (`SessionHandle.turnInputs`) */
  turnInputs(): readonly string[] {
    return this.lastTurnInputs
  }

  /** The next input goes to the tool when the session is ready and no turn runs */
  private drain(): void {
    if (this.phase !== 'ready' || this.launching || this.queue.length === 0 || this.turn) return
    if (this.needsProcess()) {
      void this.replaceProcess()
      return
    }
    const proc = this.live
    const next = proc ? this.queue.shift() : undefined
    if (!proc || !next) return
    const handle = this.handleOf(this.begin(next, proc))
    try {
      this.wire.startTurn(next.input, handle)
    } catch (err) {
      // A wire that could not write the input ends its turn as failed, so neither the input nor the queue waits forever
      const failure = err instanceof Error ? err : new Error(String(err))
      handle.end({ how: 'failed', error: { code: 'internal', message: `${this.wire.label}: ${failure.message}`, retryable: true }, inputError: failure })
    }
  }

  private begin(first: Queued, proc: AgentProcess): Turn {
    const turn: Turn = { input: first, stopAsked: false, proc }
    this.turn = turn
    // The input this turn runs for, read by the host while it handles the event (#1639): the one it starts with, or none named
    this.startInputs = first.named ? [first.named] : []
    try {
      this.emit({ type: 'state_change', sessionId: this.sessionId, state: 'working' })
    } finally {
      this.startInputs = null
    }
    return turn
  }

  private startInputs: readonly string[] | null = null
  /** The inputs the turn whose opening is being handled runs for (`SessionHandle.turnStartInputs`); null outside that event */
  turnStartInputs(): readonly string[] | null {
    return this.startInputs
  }

  private handleOf(turn: Turn): RunningTurn {
    return {
      get stopAsked() {
        return turn.stopAsked
      },
      end: (ending, events) => this.endTurn(turn, ending, events),
    }
  }

  /** A tool whose Stop ends its process starts a new one for the next input; any other tool's gone process closed the session */
  private needsProcess(): boolean {
    if (!this.wire.turns.interruptEndsProcess) return false
    return this.live === null || this.expectedExits.has(this.live)
  }

  /** The old process ended (or is ended now), a new one starts on the same conversation, and the queue goes on in it */
  private get closed(): boolean {
    return this.phase === 'closed'
  }

  private async replaceProcess(): Promise<void> {
    this.launching = true
    // Opening again: an exit now is a crash, as on the first open, and the queue waits
    this.phase = 'opening'
    try {
      const proc = this.process.current ? await this.process.relaunch() : await this.process.start()
      await this.openOn(proc)
    } catch (err) {
      this.launching = false
      // Read again: the close or an exit may have come while it awaited
      if (this.closed) return
      // The same rule as a failed first open: the session could not go on, which is a crash, and the input waiting fails.
      // The process that started and could not open is not left running
      const failure = err instanceof Error ? err : new Error(String(err))
      if (Reflect.get(failure, 'code') === 'tool_not_installed') return this.goneMissing()
      const proc = this.live
      this.phase = 'closed'
      this.dropQueue('were still queued when the agent could not start again')
      this.emit({ type: 'error', sessionId: this.sessionId, error: { code: 'adapter_crashed', message: withStderrTail(`${this.wire.label} could not start again: ${failure.message}`, proc), retryable: true } })
      await this.process.close()
      return
    }
    this.launching = false
    if (this.phase === 'opening') this.phase = 'ready'
    this.drain()
  }

  /**
   * A new process found the tool gone (its launch answered null, or the program is not there or cannot be run): the same
   * answer as at the first open, `tool_not_installed` with how to install it, not a crash
   */
  private async goneMissing(): Promise<void> {
    if (this.closed) return
    this.phase = 'closed'
    this.launching = false
    this.dropQueue('were still queued when the agent could not start again')
    const answer = toolNotInstalled(this.wire.label, this.wire.install)
    this.emit({ type: 'error', sessionId: this.sessionId, error: { code: 'tool_not_installed', message: answer.message, retryable: false } })
    await this.process.close()
  }

  interrupt(): void {
    const turn = this.turn
    if (!turn || this.phase !== 'ready') return
    turn.stopAsked = true
    // What waits behind the turn never runs after the person's Stop (#1640): said not delivered, as Claude and Codex say it
    const dropped = this.takeQueue('were still queued when the turn stopped')
    const said = stopUndelivered(this.sessionId, dropped.length, dropped.flatMap((q) => (q.mine ? [withAttachmentPaths(q.input.text, q.input.attachments)] : [])))
    if (said) this.emit(said)
    this.wire.interrupt?.()
    this.wire.releaseCards()
    if (!turn.stopTimer) {
      turn.stopTimer = setTimeout(() => {
        if (this.turn === turn) this.emit(stopNotEnded(this.sessionId, this.wire.label))
      }, this.stopConfirmMs)
      turn.stopTimer.unref?.()
    }
    if (this.wire.turns.interruptEndsProcess) {
      // Its exit is the Stop's confirmation (it may come at once, ending the turn), not a crash
      this.expectedExits.add(turn.proc)
      this.process.interrupt()
    }
  }

  /** A new human input interrupts the running turn so it can run immediately, without dropping the queue */
  protected interruptForInput(): void {
    const turn = this.turn
    if (!turn || this.phase !== 'ready' || turn.stopAsked) return
    turn.stopAsked = true
    this.wire.interrupt?.()
    this.wire.releaseCards()
    if (!turn.stopTimer) {
      turn.stopTimer = setTimeout(() => {
        if (this.turn === turn) this.emit(stopNotEnded(this.sessionId, this.wire.label))
      }, this.stopConfirmMs)
      turn.stopTimer.unref?.()
    }
    if (this.wire.turns.interruptEndsProcess) {
      this.expectedExits.add(turn.proc)
      this.process.interrupt()
    }
  }

  private endTurn(turn: Turn, ending: TurnEnding, events?: () => readonly NormalizedEvent[]): void {
    if (this.turn !== turn || this.phase === 'closed') return
    if (turn.stopTimer) clearTimeout(turn.stopTimer)
    this.wire.turnOver()
    this.wire.releaseCards()
    this.lastTurnInputs = turn.input.named ? [turn.input.named] : []
    this.turn = null
    for (const e of events?.() ?? []) this.emit(e)
    const ids = [turn.input.input.id]
    const sessionId = this.sessionId
    switch (ending.how) {
      case 'complete':
        this.emit({ type: 'turn_complete', sessionId })
        this.receipts.complete(ids)
        break
      case 'interrupted':
        this.emit({ type: 'state_change', sessionId, state: 'waiting_input', reason: turn.stopAsked ? 'interrupted' : INTERRUPTED_BY_TOOL })
        // A turn our Stop ended did not finish its input, as Claude and Codex fail it: a stopped delegation is not reported done (§2.3)
        if (turn.stopAsked) this.receipts.fail(ids, new Error('The parent note was stopped before it finished'))
        else this.receipts.complete(ids)
        break
      case 'failed':
        this.emit({ type: 'error', sessionId, error: ending.error })
        if (ending.inputError) this.receipts.fail(ids, ending.inputError)
        else this.receipts.complete(ids)
    }
    this.drain()
  }

  private exited(proc: AgentProcess, code: number | null, err?: Error): void {
    if (this.phase === 'closed' || proc !== this.live) return
    this.live = null
    // A relaunch whose program is gone: not installed, as at the first open (the open it was waiting on then ends quietly)
    if (this.launching && isMissingProgram(err)) {
      void this.goneMissing()
      return
    }
    const turn = this.turn
    if (this.expectedExits.has(proc)) {
      // A Stop that ends the process (`agy`): its exit ends the turn it stopped, if the tool did not say so first
      if (turn?.proc === proc) this.endTurn(turn, { how: 'interrupted' })
      else this.drain()
      return
    }
    const wasOpen = this.phase === 'ready'
    this.phase = 'closed'
    this.wire.releaseCards()
    this.turn = null
    if (turn?.stopTimer) clearTimeout(turn.stopTimer)
    this.dropQueue('were still queued when the agent exited')
    const failure = new Error(`${this.wire.label} exited${code === null ? '' : ` (code ${code})`}`)
    if (turn) {
      this.wire.turnOver()
      this.receipts.fail([turn.input.input.id], failure)
    }
    if (turn || !wasOpen) {
      this.emit({ type: 'error', sessionId: this.sessionId, error: { code: 'adapter_crashed', message: withStderrTail(failure.message, proc), retryable: true } })
    } else {
      // Idle when it ended: the conversation is kept by the tool, and the next message opens it again (#1397)
      this.emit({ type: 'session_live', sessionId: this.sessionId, live: false, reason: 'asleep' })
    }
  }

  private dropQueue(when: string): void {
    const count = this.takeQueue(when).length
    if (count > 0) this.emit(undeliveredError(this.sessionId, count, when))
  }

  /** Empties the queue, failing each input's receipt with why it did not run */
  private takeQueue(when: string): Queued[] {
    const taken = this.queue.splice(0)
    if (taken.length > 0) this.receipts.fail(taken.map((q) => q.input.id), new Error(`${taken.length} message(s) ${when}`))
    return taken
  }

  async dispose(): Promise<void> {
    if (this.phase === 'closed') return
    const turn = this.turn
    this.phase = 'closed'
    this.wire.releaseCards()
    this.dropQueue('were still queued when the session closed')
    this.turn = null
    if (turn) {
      // The calls it had open end with it, or a host stopped mid-command leaves the card spinning after its restart (#1562)
      this.wire.turnOver('Centralu stopped this session while the call ran')
      if (turn.stopTimer) clearTimeout(turn.stopTimer)
      this.receipts.fail([turn.input.input.id], new Error('the session closed'))
    }
    await this.wire.close({ turnRunning: turn !== null }).catch(() => {})
    await this.process.close()
  }
}
