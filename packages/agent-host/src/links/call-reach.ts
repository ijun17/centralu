import type { MachineStatus } from '@cc/protocol'
import type { LinkDeps } from './link-deps.js'

const ATTEMPT_WAIT_MS = 60_000
const CALL_WAIT_MS = 10_000
const CALL_FAILURE_KEPT_MS = 60_000
const CALL_WINDOW_MS = 15_000
const CALL_RETRIES: ReadonlySet<MachineStatus> = new Set(['unreachable', 'away', 'not_running', 'refused'])

export type ReachLink = {
  readonly reachable: boolean
  readonly attemptUnderWay: boolean
  readonly redialing: boolean
  readonly closedToCalls: boolean
  readonly status: MachineStatus
  readonly reason: string | null
  connect(opts: { start: false; keepBackoff: true }): void
}

export class CallReach {
  private waiters = new Set<() => void>()
  private lastCallAttemptAt = 0
  private callFailure: string | null = null
  private callFailureAt = 0

  constructor(
    private readonly link: ReachLink,
    private readonly deps: Pick<LinkDeps, 'attemptWaitMs' | 'callWaitMs' | 'callWindowMs'>,
  ) {}

  settled(waitMs = this.deps.attemptWaitMs ?? ATTEMPT_WAIT_MS): Promise<void> {
    return this.waitUntil(() => !this.link.attemptUnderWay, waitMs)
  }

  changed(): void {
    for (const w of [...this.waiters]) w()
  }

  connected(): void {
    this.callFailure = null
  }

  private waitUntil(ready: () => boolean, waitMs: number): Promise<void> {
    if (ready()) return Promise.resolve()
    return new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer)
        this.waiters.delete(waiter)
        resolve()
      }
      const waiter = () => {
        if (ready()) done()
      }
      const timer = setTimeout(done, waitMs)
      timer.unref?.()
      this.waiters.add(waiter)
    })
  }

  async reachForCall(): Promise<void> {
    const link = this.link
    if (link.reachable) return
    const until = Date.now() + (this.deps.callWaitMs ?? CALL_WAIT_MS)
    const left = (): number => Math.max(0, until - Date.now())
    await this.waitUntil(() => link.reachable || !link.redialing, left())
    if (link.reachable) return
    if (link.attemptUnderWay) {
      await this.settled(Math.min(left(), this.deps.attemptWaitMs ?? ATTEMPT_WAIT_MS))
      return this.noteCallFailure()
    }
    if (link.closedToCalls || link.redialing) return
    if (!CALL_RETRIES.has(link.status)) return
    const now = Date.now()
    if (now - this.lastCallAttemptAt < this.callWindowMs) return
    this.lastCallAttemptAt = now
    link.connect({ start: false, keepBackoff: true })
    await this.settled(Math.min(left(), this.deps.attemptWaitMs ?? ATTEMPT_WAIT_MS))
    this.noteCallFailure()
  }

  get callWindowMs(): number {
    return this.deps.callWindowMs ?? CALL_WINDOW_MS
  }

  private noteCallFailure(): void {
    if (this.link.reachable || this.link.attemptUnderWay) return
    this.callFailure = this.link.reason
    this.callFailureAt = Date.now()
  }

  get whyDown(): string | null {
    if (this.link.reachable) return null
    if (this.link.attemptUnderWay) return 'an attempt to connect it is still under way'
    if (!this.callFailure || Date.now() - this.callFailureAt > CALL_FAILURE_KEPT_MS) return null
    return `the attempt to connect it just now failed: ${this.callFailure}`
  }
}
