import { STOP_NOT_CONFIRMED_LABEL, type NormalizedEvent } from '@cc/protocol'
import { INTERRUPTED_BY_TOOL } from '../adapters/contract.js'

/**
 * A wait on one turn of a session (a handoff's note, #693): decides the outcome of that turn from the session's events.
 * `turn_complete` ends it, except the end of a turn the person stopped, which fails as stopped; `error` fails it (a tool dying
 * included); `limit_reached` will not resolve however long it waits. Once the outcome is decided, later events are ignored.
 */
export class TurnWait {
  /** The person stopped that session's turn (`TurnInputs.interrupt`) */
  stoppedByPerson = false
  readonly done: Promise<void>
  private settle!: { resolve: () => void; reject: (e: Error) => void }
  private settled = false

  constructor() {
    this.done = new Promise((resolve, reject) => (this.settle = { resolve, reject }))
    // So a failure before anyone is waiting does not leak as an unhandled rejection
    this.done.catch(() => {})
  }

  onEvent(e: NormalizedEvent): void {
    if (this.settled) return
    /*
     * The person's Stop did not take effect (#1060): the tool refused it or did not confirm it, and the turn runs on.
     * Whatever it ends with is its own ending then, not the person's stop.
     */
    if (e.type === 'notice' && e.label === STOP_NOT_CONFIRMED_LABEL) {
      this.stoppedByPerson = false
      return
    }
    switch (e.type) {
      case 'turn_complete':
        if (this.stoppedByPerson) return this.fail(new Error('the person stopped the agent before it finished'))
        return this.finish()
      case 'error':
        return this.fail(new Error(this.stoppedByPerson ? 'the person stopped the agent before it finished' : `the agent's turn failed: ${e.error.message}`))
      case 'limit_reached':
        return this.fail(new Error(`the agent reached its usage limit${e.resumeAt ? ` (it resets at ${e.resumeAt})` : ''}`))
      /*
       * An interrupted turn ends here (#698) as a Stop does, with no `turn_complete` after it, so waiting for one would wait
       * for ever. A Stop of the person's still says so (`fail`).
       */
      case 'state_change':
        if (e.state !== 'waiting_input' || (e.reason !== 'interrupted' && e.reason !== INTERRUPTED_BY_TOOL)) return
        return this.fail(new Error(e.reason === INTERRUPTED_BY_TOOL ? 'its tool interrupted the turn before it finished' : 'the turn was stopped before it finished'))
    }
  }

  fail(err: Error): void {
    if (this.settled) return
    this.settled = true
    this.settle.reject(this.stoppedByPerson ? new Error('the person stopped the agent before it finished') : err)
  }

  private finish(): void {
    if (this.settled) return
    this.settled = true
    this.settle.resolve()
  }
}
