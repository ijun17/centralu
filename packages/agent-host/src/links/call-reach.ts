import type { MachineStatus } from '@cc/protocol'
import type { LinkDeps } from './link-deps.js'

/** How long a call waits for an attempt to connect that is under way before it is answered as not reachable */
const ATTEMPT_WAIT_MS = 60_000
/**
 * How long a call that needs a machine which is down waits for the attempt it starts (#1532): the ssh to a machine that is
 * up answers in 2 to 4 s, and one that does not answer would hold the agent for the whole timeout. Past it the call is
 * answered as not reachable and the attempt goes on
 */
const CALL_WAIT_MS = 10_000
/** How long the reason a call's attempt failed is still given to the calls that follow it: past it, a stale reason would be told of a new drop */
const CALL_FAILURE_KEPT_MS = 60_000
/** At most one attempt started by a call per machine within this window, so calls cannot defeat the backoff (#1532) */
const CALL_WINDOW_MS = 15_000
/** Statuses a call's attempt can help (#1532): a host the person stopped there, a version gate or an operation need more than a try */
const CALL_RETRIES: ReadonlySet<MachineStatus> = new Set(['unreachable', 'away', 'not_running', 'refused'])

/** What a call's reach reads of the link (linked-machine-connection.ts) */
export type ReachLink = {
  readonly reachable: boolean
  readonly attemptUnderWay: boolean
  /** The client is dialling the forward again after a drop: it has not given up */
  readonly redialing: boolean
  /** Nothing a call may start: the link was stopped or disconnected, an operation holds it, or Auto reconnect is off */
  readonly closedToCalls: boolean
  readonly status: MachineStatus
  /** Why the link is down, in the machine's own words, without what comes next */
  readonly reason: string | null
  connect(opts: { start: false; keepBackoff: true }): void
}

/** An agent's call that needs a linked machine (#1532): the attempt it starts or joins, and how that attempt ended */
export class CallReach {
  /** Calls waiting for an attempt to connect to end (`settled`) */
  private waiters = new Set<() => void>()
  /** When a call last started an attempt (`reachForCall`), and how the attempt a call waited on ended, with when */
  private lastCallAttemptAt = 0
  private callFailure: string | null = null
  private callFailureAt = 0

  constructor(
    private readonly link: ReachLink,
    private readonly deps: Pick<LinkDeps, 'attemptWaitMs' | 'callWaitMs' | 'callWindowMs'>,
  ) {}

  /** Resolves once no attempt is under way, or after `waitMs` (a minute): connecting took 2 to 4 s on a LAN, a host started there adds its start */
  settled(waitMs = this.deps.attemptWaitMs ?? ATTEMPT_WAIT_MS): Promise<void> {
    return this.waitUntil(() => !this.link.attemptUnderWay, waitMs)
  }

  /** The link's status changed, or an opening ended: the calls waiting on it look again */
  changed(): void {
    for (const w of [...this.waiters]) w()
  }

  /** The link connected: how an earlier attempt failed is past */
  connected(): void {
    this.callFailure = null
  }

  /** Resolves once `ready()` holds (checked at every change of status and at the end of every opening), or after `waitMs` */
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

  /**
   * An agent's call needs this machine (#1532): with Auto reconnect on and the link down, it does what the person's Connect does
   * (`connect`) instead of waiting out the backoff, and waits a short bound (`CALL_WAIT_MS`). The caller reads `reachable`: if
   * connected in time the call goes through, else it is answered as not reachable with `whyDown` and the backoff goes on from
   * where it was (`keepBackoff`).
   * - one attempt at a time: a call that finds one under way (the backoff's, the person's, another call's) waits on it and starts none, also for ten calls at once and a press at the same moment as a call;
   * - calls cannot defeat the backoff: at most one attempt started by a call per machine within `CALL_WINDOW_MS`; a call inside
   *   the window is answered at once;
   * - nothing is started with Auto reconnect off (#1341), when the person disconnected the machine, the host was stopped there,
   *   an operation holds the link or the versions differ: a Connect does not help those, or is the person's to press
   */
  async reachForCall(): Promise<void> {
    const link = this.link
    if (link.reachable) return
    const until = Date.now() + (this.deps.callWaitMs ?? CALL_WAIT_MS)
    const left = (): number => Math.max(0, until - Date.now())
    // The client dials the same forward again after a drop, about 6 s and no ssh (`LINK_REDIALS`): let it, it may be back
    await this.waitUntil(() => link.reachable || !link.redialing, left())
    if (link.reachable) return
    // An attempt under way is joined, whoever started it, and waited for to this call's own bound
    if (link.attemptUnderWay) {
      await this.settled(Math.min(left(), this.deps.attemptWaitMs ?? ATTEMPT_WAIT_MS))
      return this.noteCallFailure()
    }
    if (link.closedToCalls || link.redialing) return
    if (!CALL_RETRIES.has(link.status)) return
    const now = Date.now()
    if (now - this.lastCallAttemptAt < this.callWindowMs) return
    this.lastCallAttemptAt = now
    // Not the person's Start: it starts no host the link would not start by itself
    link.connect({ start: false, keepBackoff: true })
    await this.settled(Math.min(left(), this.deps.attemptWaitMs ?? ATTEMPT_WAIT_MS))
    this.noteCallFailure()
  }

  /** The window in which a call starts at most one attempt (`reachForCall`) */
  get callWindowMs(): number {
    return this.deps.callWindowMs ?? CALL_WINDOW_MS
  }

  /** How the attempt a call waited on ended when it did not connect: the machine's own words. One still going is told as it is (`whyDown`) */
  private noteCallFailure(): void {
    if (this.link.reachable || this.link.attemptUnderWay) return
    this.callFailure = this.link.reason
    this.callFailureAt = Date.now()
  }

  /**
   * What the answer to a call that could not take it says of the attempt to connect the machine (#1532), as a clause: that
   * one is still under way, or that the one a call made last failed, with the machine's own words. Null once the link is
   * up, and when no attempt was made or told of
   */
  get whyDown(): string | null {
    if (this.link.reachable) return null
    if (this.link.attemptUnderWay) return 'an attempt to connect it is still under way'
    if (!this.callFailure || Date.now() - this.callFailureAt > CALL_FAILURE_KEPT_MS) return null
    return `the attempt to connect it just now failed: ${this.callFailure}`
  }
}
