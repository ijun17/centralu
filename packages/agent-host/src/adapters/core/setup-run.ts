import { errorMessage, type ToolSetup } from '@cc/protocol'
import { unrefTimer } from '../../timing.js'
import { SetupFailure } from './setup-failure.js'

export const SETUP_STOP_MS = 5_000

export class SetupRun {
  failure: ToolSetup['failure'] = undefined
  private running: { abort: AbortController; done: Promise<void> } | null = null

  constructor(
    private readonly what: 'install' | 'sign-in',
    private readonly o: { changed: () => void; ended?: (failure: SetupFailure) => void; stopMs?: number },
  ) {}

  get on(): boolean {
    return this.running !== null
  }

  start(run: (signal: AbortSignal) => Promise<void>, limitMs?: number): Promise<void> {
    const abort = new AbortController()
    const { signal } = abort
    this.failure = undefined
    const { stopMs } = this.o
    const limit = limitMs === undefined ? undefined : unrefTimer(() => abort.abort(new SetupFailure('timed_out', `The ${this.what} timed out`)), limitMs)
    const work = stopMs === undefined ? run(signal) : Promise.race([run(signal), givesUpAfterAbort(signal, stopMs)])
    const done = work.catch((err: unknown) => {
      const said: unknown = signal.aborted ? signal.reason : err
      const why = said instanceof SetupFailure ? said : new SetupFailure('failed', `The ${this.what} failed: ${errorMessage(said)}`)
      this.failure = { reason: why.reason, message: why.message, ...(why.verifyUri ? { verifyUri: why.verifyUri } : {}) }
      this.o.ended?.(why)
    })
    const mine = { abort, done }
    this.running = mine
    const ended = done.finally(() => {
      clearTimeout(limit)
      if (this.running === mine) this.running = null
      this.o.changed()
    })
    this.o.changed()
    return ended
  }

  async stop(): Promise<void> {
    const running = this.running
    if (!running) return
    running.abort.abort(new SetupFailure('cancelled', `The ${this.what} was cancelled`))
    await running.done
  }
}

function givesUpAfterAbort(signal: AbortSignal, ms: number): Promise<never> {
  return new Promise((_, reject) => {
    signal.addEventListener('abort', () => unrefTimer(() => reject(new Error('it did not stop')), ms), { once: true })
  })
}
