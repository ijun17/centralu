import type { NormalizedEvent } from '@cc/protocol'
import { INTERRUPTED_BY_TOOL, type EventSink, type InputObserver, type InputReports } from '../contract.js'
import { InputReceipts, type InputReceipt } from '../input-receipts.js'
import { isUuid } from '../../kernel/uuid.js'
import { NOTE_STOPPED, noTurnFrom, QUEUED_AT_CLOSE, QUEUED_AT_STOP, stopNotConfirmed, stopNotEnded, UNREAD_AT_END } from '../session-kit.js'
import type { MidTurnInput, MidTurnWire, ToolTurnEnding } from './seam.js'
import { STOP_CONFIRM_MS, StopWait } from './stop-wait.js'

const TURNS_KEPT = 8

const keep = (list: string[], id: string): void => {
  list.push(id)
  if (list.length > TURNS_KEPT) list.shift()
}

const trackedOf = (inputs: readonly MidTurnInput[]) => inputs.flatMap((i) => (i.receipt ? [i.receipt] : []))

export const inputIdsOf = (inputs: readonly MidTurnInput[]) => inputs.flatMap((i) => i.receipt?.id ?? i.name ?? [])

const PROCESS_ENDED = 'The session process ended before the parent note finished'

export class MidTurnLedger {
  readonly ready: Promise<void>
  private phase: 'opening' | 'ready' | 'closed'
  private queue: MidTurnInput[] = []
  private readonly receipts = new InputReceipts()
  private running: string | null = null
  private readonly ended: string[] = []
  private readonly stopped: string[] = []
  private readonly unread = new Map<readonly MidTurnInput[], string | null>()
  private blocking = false
  private stopWait: StopWait | null = null

  constructor(
    private readonly sessionId: string,
    private readonly emit: EventSink,
    private readonly wire: MidTurnWire,
    private readonly inputs?: InputReports,
  ) {
    this.phase = wire.open ? 'opening' : 'ready'
    this.ready = (wire.open?.() ?? Promise.resolve()).then(() => {
      if (this.phase === 'opening') this.phase = 'ready'
      this.drain()
    })
    this.ready
      .then(() => {})
      .catch((err: Error) => {
        if (this.receipts.size > 0) this.interrupt(err)
      })
  }

  get closed(): boolean {
    return this.phase === 'closed'
  }

  steerable(): string | null {
    return this.phase === 'ready' && !this.blocking ? this.running : null
  }

  send(text: string, id?: string): void {
    this.enqueue({ text, receipt: null, ...(id !== undefined && isUuid(id) ? { name: id } : {}) })
  }

  sendTracked(text: string, observer?: InputObserver, id?: string): Promise<void> {
    const receipt = this.track(observer, id)
    this.enqueue({ text, receipt })
    return receipt.done
  }

  track(observer?: InputObserver, id?: string): InputReceipt {
    return this.receipts.create(observer, id !== undefined && isUuid(id) ? id : undefined)
  }
  accept(id: string): void { this.receipts.accept(id) }
  read(ids: readonly string[]): void { for (const id of ids) this.receipts.read(id) }
  get tracking(): number { return this.receipts.size }
  get untaken(): number { return this.receipts.untaken(this.ending ?? []) }

  failTracked(reason: Error): string[] {
    const ids = this.receipts.ids
    this.receipts.failAll(reason)
    return ids
  }

  completeTracked(): void {
    this.receipts.complete(this.receipts.ids)
  }

  get quiet(): boolean {
    return this.phase === 'ready' && this.running === null && this.unread.size === 0 && this.queue.length === 0 && !this.blocking
  }

  get waiting(): number { return this.queue.length + this.unread.size }

  get turnRunning(): boolean { return this.running !== null }

  get stopping(): boolean { return this.stopWait !== null }

  private enqueue(input: MidTurnInput): void {
    this.queue.push(input)
    if (this.phase !== 'opening') queueMicrotask(() => this.drain())
  }

  private drain(): void {
    if (this.closed) return this.receipts.fail(inputIdsOf(this.queue.splice(0)), new Error(PROCESS_ENDED))
    while (this.phase !== 'opening' && !this.blocking) {
      const next = this.queue.shift()
      if (!next) return
      this.write([next], false)
    }
  }

  private unblock(): void {
    this.blocking = false
    if (this.queue.length > 0) this.write(this.queue.splice(0), true)
  }

  private write(inputs: MidTurnInput[], queued: boolean): void {
    this.unread.set(inputs, null)
    let written: ReturnType<NonNullable<MidTurnWire['write']>>
    try {
      if (!this.wire.write) throw new Error(`${this.wire.label} writes its own inputs`)
      written = this.wire.write(inputs, queued)
    } catch (err) {
      written = { answer: Promise.reject(err instanceof Error ? err : new Error(String(err))) }
    }
    const { answer, blocking } = written
    if (blocking) this.blocking = true
    answer
      .then(() => {
        if (this.unread.get(inputs) === null) this.took(inputs)
      })
      .catch((err: Error) => {
        this.unread.delete(inputs)
        if (blocking) this.unblock()
        this.refused(inputs, err, queued)
      })
  }

  private took(inputs: readonly MidTurnInput[]): void {
    this.unread.delete(inputs)
    this.inputs?.took(inputIdsOf(inputs))
  }

  private refused(inputs: readonly MidTurnInput[], err: Error, queued: boolean): void {
    if (this.closed) return
    this.inputs?.dropped(inputIdsOf(inputs), noTurnFrom(this.wire.label))
    const tracked = trackedOf(inputs)
    if (tracked.length > 0 && tracked.every((r) => r.cancelled || r.completed)) return
    if (queued ? this.receipts.size > 0 : tracked.length > 0) this.interrupt(err)
    this.emit({ type: 'error', sessionId: this.sessionId, error: this.wire.refusal?.(err) ?? { code: 'internal', message: err.message, retryable: true } })
  }

  turnStarted(id: string | null): void {
    this.running = id
  }

  handed(inputs: readonly MidTurnInput[], turn: string | null): void {
    if (!this.unread.has(inputs)) return
    if (!turn) return void this.taken(inputs, null)
    this.unread.set(inputs, turn)
    if (this.ended.includes(turn)) this.settleUnread(turn)
    else if (trackedOf(inputs).some((r) => r.cancelled)) this.stop(turn, false, true)
    else this.running ??= turn
  }

  named(inputId: string): readonly MidTurnInput[] | undefined {
    return [...this.unread.keys()].find((inputs) => inputIdsOf(inputs).includes(inputId))
  }

  private settleUnread(turn: string): void {
    for (const [inputs, handedTo] of this.unread) {
      if (handedTo !== turn) continue
      this.unread.delete(inputs)
      if (this.stopped.includes(turn)) {
        this.inputs?.dropped(inputIdsOf(inputs), QUEUED_AT_STOP)
        this.receipts.fail(inputIdsOf(inputs), new Error(NOTE_STOPPED))
        continue
      }
      this.inputs?.dropped(inputIdsOf(inputs.filter((i) => !i.receipt)), UNREAD_AT_END)
      this.taken(inputs.filter((i) => i.receipt), turn)
    }
  }

  taken(inputs: readonly MidTurnInput[], id: string | null): boolean {
    if (id) this.took(inputs)
    const tracked = trackedOf(inputs)
    if (tracked.length > 0) {
      if (tracked.every((r) => r.completed)) return false
      if (!id) {
        this.interrupt(new Error(`${this.wire.label} did not identify the turn accepting the parent note`))
        return false
      }
      if (tracked.some((r) => r.cancelled)) {
        if (!this.ended.includes(id)) this.stop(id, false, true)
        return false
      }
    }
    if (!id) return true
    if (!this.ended.includes(id)) this.running ??= id
    for (const r of tracked) this.receipts.bind(r, id)
    if (this.ended.includes(id)) this.receipts.complete(tracked.map((r) => r.id))
    return true
  }

  turnEnded(id: string | null, ending: ToolTurnEnding | null): void {
    const was = this.running
    this.running = null
    this.wire.turnOver?.()
    if (id) {
      keep(this.ended, id)
      this.settleUnread(id)
    }
    if (id ? id === was : ending) this.endStopWait()
    if (!ending) return
    if (this.blocking) this.unblock()
    const sessionId = this.sessionId
    switch (ending.how) {
      case 'complete':
        this.emit({ type: 'turn_complete', sessionId })
        break
      case 'interrupted':
        this.emit({ type: 'state_change', sessionId, state: 'waiting_input', reason: id && this.stopped.includes(id) ? 'interrupted' : INTERRUPTED_BY_TOOL })
        break
      case 'failed':
        if (this.receipts.size > 0) this.interrupt(new Error(ending.error.message))
        this.emit({ type: 'error', sessionId, error: ending.error })
        return
    }
    if (id) this.receipts.endTurn(id)
  }

  endSaid(events: readonly NormalizedEvent[], completes: readonly string[] | undefined, took: readonly string[] | null): void {
    this.turnEnded(null, null)
    this.ending = took
    try {
      this.said(events, completes)
    } finally {
      this.ending = null
      this.confirmStop()
    }
  }

  get endingInputs(): readonly string[] | null { return this.ending }
  private ending: readonly string[] | null = null

  said(events: readonly NormalizedEvent[], completes?: readonly string[]): void {
    for (const e of events) {
      this.emit(e)
      if (e.type === 'turn_complete' && completes) this.receipts.complete(completes)
      if (e.type === 'error' || e.type === 'limit_reached') this.endStopWait()
    }
  }

  stopSent(turnId: string): boolean {
    return this.stopped.includes(turnId)
  }

  failed(reason: Error): void {
    if (this.receipts.size > 0) this.interrupt(reason)
  }

  private stop(turnId: string, running: boolean, tracked: boolean): void {
    if (!this.stopped.includes(turnId)) keep(this.stopped, turnId)
    const wait = running ? this.awaitStop() : null
    if (wait) wait.asks++
    void this.wire.interrupt(turnId, tracked).catch((err: Error) => {
      if (!wait) return
      wait.asks--
      if (this.stopWait !== wait || this.closed || wait.asks > 0) return
      this.endStopWait()
      this.wire.stopRefused?.()
      if (!wait.late) this.emit(stopNotConfirmed(this.sessionId, `Could not stop: ${err.message}. The turn is still running.`))
    })
  }

  private awaitStop(): StopWait {
    this.stopWait ??= new StopWait(this.wire.stopConfirmMs ?? STOP_CONFIRM_MS, () => {
      if (!this.closed) this.emit(stopNotEnded(this.sessionId, this.wire.label))
    })
    return this.stopWait.arm()
  }

  private endStopWait(): void {
    this.stopWait?.end()
    this.stopWait = null
  }

  private confirmStop(wait = this.stopWait): void {
    if (!wait || this.stopWait !== wait) return
    this.endStopWait()
    if (!this.closed) this.emit({ type: 'state_change', sessionId: this.sessionId, state: 'waiting_input', reason: 'interrupted' })
  }

  interrupt(reason = new Error(NOTE_STOPPED), tracked = this.receipts.size > 0): void {
    const waking = this.phase === 'opening' && !this.wire.hasConversation?.() && this.queue.length > 0
    for (const turn of this.receipts.failAll(reason)) {
      if (turn !== this.running && !this.ended.includes(turn)) this.stop(turn, false, tracked)
    }
    this.queue = this.queue.filter((q) => !q.receipt)
    this.wire.releaseCards(tracked)
    if (waking) {
      this.inputs?.dropped(inputIdsOf(this.queue.splice(0)), 'were sent while it was opening')
      this.emit({ type: 'state_change', sessionId: this.sessionId, state: 'waiting_input', reason: 'interrupted' })
      return
    }
    if (this.running !== null) this.stop(this.running, true, tracked)
  }

  stopByPerson(): void {
    const tracked = this.receipts.size > 0
    this.interrupt(undefined, tracked)
    if (this.phase !== 'opening') this.inputs?.dropped(inputIdsOf(this.queue.splice(0)), QUEUED_AT_STOP)
    if (this.phase === 'ready' && this.running === null && this.unread.size === 0 && this.queue.length === 0) {
      this.wire.idleStop?.(tracked)
      this.emit({ type: 'state_change', sessionId: this.sessionId, state: 'waiting_input', reason: 'interrupted' })
    }
  }

  exited(expected: boolean, crash: string): void {
    const held = !expected && !!this.wire.inFlight?.()
    this.endStopWait()
    this.lose()
    this.wire.turnOver?.()
    this.wire.connectionEnded()
    if (expected) return
    const busy = held || this.phase !== 'ready' || this.running !== null || this.unread.size > 0 || this.queue.length > 0 || this.blocking
    this.emit(
      busy
        ? { type: 'error', sessionId: this.sessionId, error: { code: 'adapter_crashed', message: crash, retryable: true } }
        :
          { type: 'session_live', sessionId: this.sessionId, live: false, reason: 'asleep' },
    )
  }

  close(): void {
    this.phase = 'closed'
  }

  lose(why = new Error(this.wire.exitWords ?? PROCESS_ENDED)): void {
    this.receipts.failAll(why, true)
  }

  async dispose(): Promise<void> {
    this.close()
    this.wire.connectionEnded()
    this.inputs?.dropped(inputIdsOf(this.queue.splice(0)), QUEUED_AT_CLOSE, true)
    await (this.wire.close?.() ?? Promise.resolve()).finally(() => this.lose())
  }

}
