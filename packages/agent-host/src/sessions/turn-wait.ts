import { STOP_NOT_CONFIRMED_LABEL, type NormalizedEvent } from '@cc/protocol'
import { INTERRUPTED_BY_TOOL } from '../adapters/contract.js'

export class TurnWait {
  stoppedByPerson = false
  readonly done: Promise<void>
  private settle!: { resolve: () => void; reject: (e: Error) => void }
  private settled = false

  constructor() {
    this.done = new Promise((resolve, reject) => (this.settle = { resolve, reject }))
    this.done.catch(() => {})
  }

  onEvent(e: NormalizedEvent): void {
    if (this.settled) return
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
