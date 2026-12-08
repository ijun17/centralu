import { isObj } from '../kernel/json-value.js'
import { rpcError } from '../kernel/rpc-error.js'
import {
  HostHandover,
  NormalizedEvent,
  LiveStateFields,
  HostSessionRow,
  applySessionState,
  nextStateFor,
  type HostLogon,
  type MachineInfo,
  type MachineSide,
  type MachineStatus,
  isAssistantOrCoordinator,
} from '@cc/protocol'
import type { LinkDeps, MachineRecord } from './link-deps.js'
import { PendingProjectDeletes } from './pending-project-deletes.js'
import { Qualifier } from './qualifier.js'
import { RemoteClient, type RemoteHello, type RemoteRefusal } from './remote-client.js'
import { dataDirError, shimNames, type Endpoint, type Tunnel } from './tunnel.js'
import type { RoutedMachine } from './router.js'
import { isNoAnswer } from './away.js'
import { reachOf } from './machine-reach.js'

/**
 * A linked machine's link: its transport and client, the backoff, a call's reach, and the events and lists it relays into
 * the mirror. It knows no machine: what the machine's life does at its steps (credentials, starting a host there, the offer,
 * the version gate) is `LinkedMachineLife` (linked-machine-life.ts), which extends this
 */

/** A session the hub does not show: the remote's Assistant (under either of its kind values, #2133), or a session an older build kept as a coordinator (§3.4) */
export function hiddenKind(s: unknown): boolean {
  return isObj(s) && isAssistantOrCoordinator(s.kind)
}

/**
 * The backoff while a machine is away: from 2 s, doubling, up to 5 minutes (#1134). A laptop that is often closed, or
 * a server used once a week, cost an ssh attempt every minute at the earlier 1-minute cap for as long as the hub ran;
 * a machine that comes back waits at most 5 minutes, or none at all with Reconnect
 */
const RETRY_MS: [number, number] = [2_000, 5 * 60_000]

/**
 * How many times the client dials the forward again after a drop before the link reads the connection line instead
 * (`RemoteClientOptions.redials`, #1143). From 200 ms, doubling, about 6 s in all: a blip, or a host swapped in place
 * there (about 1 s, docs/agent-host/remote/link-states.md), is back within them and keeps the event cursor. Past them the question is
 * whether a host still runs there, which costs an ssh command, and its answer may start one
 */
const LINK_REDIALS = 5

/**
 * How long a host has to stay up before the backoff starts over (#1143). One that answers its hello and then stops
 * again at once (a crash in a resume, a migration, an agent install) reset it at every hello and was started again
 * every 10 s for good
 */
const STABLE_MS = 60_000

/** How long after a delete a machine failed it is asked again (#2330): past a store that was busy, and five of them (`TRIES`) within about a minute */
const DELETE_RETRY_MS = 15_000

/**
 * What a row of an unreachable machine says comes next (#1341): the hub tries again on its backoff while Auto reconnect
 * is on, and waits for the person's Connect while it is off. A row already showing one is changed when the switch moves
 */
const KEEPS_TRYING = 'reconnecting'
export const WAITS_FOR_PERSON = 'press Connect to try again'
const NEXT_STEP = new RegExp(`; (${KEEPS_TRYING}|asking the machine again|${WAITS_FOR_PERSON})$`)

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
/** Statuses of a link that is away between attempts: turning Auto reconnect on tries again now */
const AWAY: ReadonlySet<MachineStatus> = new Set(['unreachable', 'away', 'not_running', 'refused', 'stopped'])
/** Statuses a call's attempt can help (#1532): a host the person stopped there, a version gate or an operation need more than a try */
const CALL_RETRIES: ReadonlySet<MachineStatus> = new Set(['unreachable', 'away', 'not_running', 'refused'])

/** What the link says of a machine's row; the rest is the machine's life's (`LinkedMachineLife.info`) */
type LinkInfo = Omit<MachineInfo, 'versions' | 'hostStarted' | 'install' | 'operation' | 'autostart' | 'switchNote' | 'otherCredentials' | 'otherCredentialsMore' | 'ownCredentialGone' | 'credentialFileUnreadable' | 'followHub'>

export abstract class LinkedMachineConnection implements RoutedMachine {
  readonly q: Qualifier
  /** The projects the person deleted while this machine could not be asked, deleted there at its next hello (#2330) */
  readonly pendingDeletes: PendingProjectDeletes
  protected status: MachineStatus = 'connecting'
  private error: string | null = null
  private lastConnectedAt: number | null = null
  protected endpoint: Endpoint | null = null
  protected client: RemoteClient | null = null
  /** The client when it stopped redialling (`gaveUp`, #1143) and is waiting, idle, for the next opening */
  private gaveUp: RemoteClient | null = null
  /** Sessions of the remote the hub shows, by the remote's id. Events of any other session are not passed on */
  private shown = new Set<string>()
  /** The remote's coordinators as it last gave them: not shown, but read by a reader (#1941, `unshown`) */
  private readonly coordinators = new Map<string, Record<string, unknown>>()
  protected retryTimer: ReturnType<typeof setTimeout> | undefined
  private attempt = 0
  /** Starts the backoff over once the host that last said hello has stayed up `STABLE_MS` */
  private stableTimer: ReturnType<typeof setTimeout> | undefined
  /** The next try of a delete the machine failed (`readLists`) */
  private deleteRetryTimer: ReturnType<typeof setTimeout> | undefined
  /** Counts the retries set (`retryLater`), so `reconnect` can tell whether an opening under way set its own */
  private retriesSet = 0
  protected stopped = false
  protected opening: Promise<void> | null = null
  /** A refusal was already answered by asking the remote again; the next one is reported and backed off */
  private refusedOnce = false
  /**
   * While an update stops, switches and starts the host there, the link neither reconnects nor
   * starts a host of its own: it would start the old version between the stop and the switch
   */
  protected held = false
  /** Whether the remote host said in its last hello that it runs with administrator rights (#702); null: it did not say */
  private elevated: boolean | null = null
  /** Which Windows logon the remote host said in its last hello it runs in (#1224); null: it did not say */
  private logon: HostLogon | null = null
  /** A sign-in's serve waiting to take over from the remote host, as its hello or `host_handover` last said (#1224) */
  private handover: HostHandover | null = null
  /**
   * The turns the remote host said in its last hello it continues after an update cut them, with when its start took each
   * up, on its clock (#1618); null: a host from before that, which continues none
   */
  private updateContinued: ReadonlyMap<string, number> | null = null
  /**
   * The link was closed on purpose and none is tried (#1134, status `disconnected`): the person disconnected it.
   * `stopped` is set with it, so every path that opens or retries ends as after a removal; `connect` and `start` open it
   * again
   */
  private parked = false
  /**
   * The next retry is only to read (#1341): Auto reconnect is off, and the versions check looks again for a change on
   * either side (`check`). It refreshes the row and connects nothing
   */
  private readsOnly = false
  /** The retry that is opening now is the backoff's own: a machine that is `away` stays so while it is tried (#1398), the person's Connect shows `connecting` */
  private quietRetry = false
  /** When the next attempt is due while the machine is `away` (#1398); null when none is scheduled */
  private nextAttemptAt: number | null = null
  /** Calls waiting for an attempt to connect to end (`settled`) */
  private statusWaiters = new Set<() => void>()
  /** When a call last started an attempt (`reachForCall`), and how the attempt a call waited on ended, with when */
  private lastCallAttemptAt = 0
  private callFailure: string | null = null
  private callFailureAt = 0

  constructor(
    protected record: MachineRecord,
    protected readonly tunnel: Tunnel,
    protected readonly deps: LinkDeps,
  ) {
    this.q = new Qualifier(record.id, record.slot, deps.ownerOf)
    this.pendingDeletes = new PendingProjectDeletes({
      machine: this,
      list: deps.projectDeletes,
      mirror: deps.mirror,
      heard: (event) => this.onEvent(event),
      tell: deps.tellPerson,
      log: (line) => deps.log?.(line),
    })
    for (const s of deps.mirror.read(record.id, 'sessions') ?? []) this.classify(s)
    // When it was last up, kept across restarts (#1398)
    this.lastConnectedAt = record.lastConnectedAt ?? null
    tunnel.onDown((reason) => this.transportDown(reason))
  }

  get id(): string {
    return this.record.id
  }
  get name(): string {
    return this.record.name
  }
  get reachable(): boolean {
    return this.status === 'connected' && this.client?.connected === true
  }
  /** Auto reconnect (#1341), on unless the person turned it off */
  get autoReconnect(): boolean {
    return this.record.autoReconnect !== false
  }
  /**
   * Not connected now, and nothing here will connect it until the person presses Connect (#1341): they disconnected it,
   * or Auto reconnect is off and the attempt it makes at the hub's start is over. An agent's call that needs it is
   * answered as such at once. Not while an attempt is under way, or an operation holds it
   */
  get waitsForPerson(): boolean {
    if (this.reachable || this.opening || this.inOperation()) return false
    // Connecting is an attempt under way (the handshake and its few redials outlast `opening`); a link held at
    // versions_differ or updating waits for something Connect does not give
    if (this.status === 'connecting' || this.status === 'starting' || this.status === 'versions_differ' || this.status === 'updating') return false
    if (this.redialing) return false
    return this.parked || !this.autoReconnect
  }

  /**
   * An attempt to connect is under way (#1341): the tunnel is opening, or the link is shaking hands with the host. A call
   * that needs the machine waits for it (`settled`); with nothing trying it is answered at once
   */
  get attemptUnderWay(): boolean {
    if (this.reachable || this.stopped) return false
    return this.opening !== null || this.status === 'connecting' || this.status === 'starting'
  }

  /**
   * The client is dialling the forward again after a drop, or shaking hands: it has not given up (`gaveUp`). Not an attempt a
   * call waits for (it is answered as not reachable right now, as before), but not the person's to connect either
   */
  private get redialing(): boolean {
    return this.client !== null && this.client !== this.gaveUp
  }

  /** Resolves once no attempt is under way, or after `waitMs` (a minute): connecting took 2 to 4 s on a LAN, a host started there adds its start */
  settled(waitMs = this.deps.attemptWaitMs ?? ATTEMPT_WAIT_MS): Promise<void> {
    return this.waitUntil(() => !this.attemptUnderWay, waitMs)
  }

  /** Resolves once `ready()` holds (checked at every change of status and at the end of every opening), or after `waitMs` */
  private waitUntil(ready: () => boolean, waitMs: number): Promise<void> {
    if (ready()) return Promise.resolve()
    return new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer)
        this.statusWaiters.delete(waiter)
        resolve()
      }
      const waiter = () => {
        if (ready()) done()
      }
      const timer = setTimeout(done, waitMs)
      timer.unref?.()
      this.statusWaiters.add(waiter)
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
    if (this.reachable) return
    const until = Date.now() + (this.deps.callWaitMs ?? CALL_WAIT_MS)
    const left = (): number => Math.max(0, until - Date.now())
    // The client dials the same forward again after a drop, about 6 s and no ssh (`LINK_REDIALS`): let it, it may be back
    await this.waitUntil(() => this.reachable || !this.redialing, left())
    if (this.reachable) return
    // An attempt under way is joined, whoever started it, and waited for to this call's own bound
    if (this.attemptUnderWay) {
      await this.settled(Math.min(left(), this.deps.attemptWaitMs ?? ATTEMPT_WAIT_MS))
      return this.noteCallFailure()
    }
    if (this.stopped || this.parked || this.held || this.inOperation() || !this.autoReconnect || this.redialing) return
    if (!CALL_RETRIES.has(this.status)) return
    const now = Date.now()
    if (now - this.lastCallAttemptAt < (this.deps.callWindowMs ?? CALL_WINDOW_MS)) return
    this.lastCallAttemptAt = now
    // Not the person's Start: it starts no host the link would not start by itself
    this.connect({ start: false, keepBackoff: true })
    await this.settled(Math.min(left(), this.deps.attemptWaitMs ?? ATTEMPT_WAIT_MS))
    this.noteCallFailure()
  }

  /** The window in which a call starts at most one attempt (`reachForCall`) */
  get callWindowMs(): number {
    return this.deps.callWindowMs ?? CALL_WINDOW_MS
  }

  /** How the attempt a call waited on ended when it did not connect: the machine's own words. One still going is told as it is (`whyDown`) */
  private noteCallFailure(): void {
    if (this.reachable || this.attemptUnderWay) return
    this.callFailure = this.error?.replace(NEXT_STEP, '') ?? null
    this.callFailureAt = Date.now()
  }

  /**
   * What the answer to a call that could not take it says of the attempt to connect the machine (#1532), as a clause: that
   * one is still under way, or that the one a call made last failed, with the machine's own words. Null once the link is
   * up, and when no attempt was made or told of
   */
  get whyDown(): string | null {
    if (this.reachable) return null
    if (this.attemptUnderWay) return 'an attempt to connect it is still under way'
    if (!this.callFailure || Date.now() - this.callFailureAt > CALL_FAILURE_KEPT_MS) return null
    return `the attempt to connect it just now failed: ${this.callFailure}`
  }

  /** An install, update or other operation the person started is running: its retries are part of it (`retryLater`) */
  protected inOperation(): boolean {
    return this.held
  }

  /** The link has just connected, its hello and lists read; `LinkedMachine` looks at the versions then (#1508) */
  protected connectedNow(): void {}

  /** The link has just been held at `versions_differ` (`check`); `LinkedMachine` looks at the versions then (#1143) */
  protected heldNow(): void {}

  // ── The machine's life at the link's steps (`LinkedMachineLife`) ────────────────────────────

  /** Why the row stays `stopped` while the line is read again, or null */
  protected abstract stoppedThere(): string | null
  /** The machine's side of an opening once its line is read: the endpoint to connect to, or null once it ended the opening */
  protected abstract hostThere(endpoint: Endpoint, readsOnly: boolean): Promise<Endpoint | null>
  /** The link opens with this endpoint */
  protected abstract opensWith(endpoint: Endpoint): void
  /** The version gate: whether the link may connect to a host of these versions */
  protected abstract admits(remote: Omit<MachineSide, 'version'> & { version?: string }): boolean
  /** The machine did not answer ssh */
  protected abstract notReached(): void
  /** The host refused the link's credential (4001): why, in the row's words, or null for a token it does not take */
  /** A token refusal (4001) the machine's host said why of, worded for the row; null for the token's own */
  protected abstract refusedHere(refusal: RemoteRefusal & { code: 4001 }, client: RemoteClient): string | null
  /** The host said hello */
  protected abstract hello(): void
  /** The host that said hello stayed up `STABLE_MS` */
  protected abstract stayedUp(): void
  /** The link is up, its lists read */
  protected abstract linkUp(client: RemoteClient): void
  /** An event of the machine's own, passed on to no one: true when it took it */
  protected abstract heard(raw: Record<string, unknown>): boolean

  /** Whether the remote host continues the turns an update's stop cuts (#1618): its last hello said which it continues */
  continuesCutTurns(): boolean {
    return this.updateContinued !== null
  }

  /** The machine's row (`MachineInfo`): the link's part (`linkInfo`) and the machine's life's */
  abstract info(): MachineInfo

  protected linkInfo(): LinkInfo {
    return {
      id: this.record.id,
      name: this.record.name,
      sshTarget: this.record.sshTarget,
      shell: this.record.remote.shell,
      wslDistro: this.record.remote.wslDistro ?? null,
      command: this.record.remote.command ?? null,
      status: this.status,
      error: this.error,
      lastConnectedAt: this.lastConnectedAt,
      nextAttemptAt: this.status === 'away' ? this.nextAttemptAt : null,
      localPort: this.endpoint && this.endpoint.localPort > 0 ? this.endpoint.localPort : null,
      sameLocalPort: this.endpoint ? this.endpoint.localPort === this.endpoint.line.port : false,
      elevated: this.elevated,
      logon: this.logon,
      handover: this.handover,
      autoReconnect: this.autoReconnect,
      reach: reachOf(this),
    }
  }

  // ── RoutedMachine ───────────────────────────────────────────────────────────────────────

  call(method: string, params: unknown, timeoutMs?: number, signal?: AbortSignal): Promise<unknown> {
    if (!this.client) return Promise.reject(rpcError(`${this.name} is not reachable right now`, 'internal', { retryable: true }))
    // A card the hub could not read is never allowed for good from here, whatever the window offered (#844, `unreadCard`)
    if (method === 'agents.respondApproval' && isObj(params) && params.decision === 'always' && this.q.unreadCard(params.sessionId, params.requestId)) {
      return Promise.reject(
        rpcError(`This question from ${this.name} could not be read in full here, so it cannot be allowed always. Allow it once or deny it.`, 'internal', { retryable: false }),
      )
    }
    return this.client.call(method, params, timeoutMs, signal)
  }

  lastKnown(kind: 'sessions' | 'projects'): unknown[] | null {
    return this.deps.mirror.read(this.id, kind)
  }

  observe(kind: 'sessions' | 'projects', list: unknown[]): void {
    if (kind === 'sessions') {
      this.shown.clear()
      this.coordinators.clear()
      for (const s of list) this.classify(s)
      this.deps.mirror.replace(this.id, 'sessions', list.filter((s) => !hiddenKind(s)))
    } else {
      this.deps.mirror.replace(this.id, 'projects', list)
    }
  }

  hides(session: unknown): boolean {
    return hiddenKind(session)
  }

  unshown(sessionId: string): unknown {
    return this.coordinators.get(sessionId)
  }

  /** Every session it does not show that a reader still reads: the remote's coordinators, sessions to the tools (#2633) */
  allUnshown(): unknown[] {
    return [...this.coordinators.values()]
  }

  // ── Lifecycle ───────────────────────────────────────────────────────────────────────────

  start(): void {
    this.stopped = false
    this.parked = false
    void this.open()
  }

  /**
   * The person's Connect (`machines.reconnect`, #1134): opens now, forgetting the backoff, also a disconnected link and
   * also with Auto reconnect off (#1341), where it is the only way to try again. It is also the person's Start
   * (#1143): a host is started there even where they stopped it or the link stopped starting them. `start: false` is
   * the Assistant's reconnect without its card, which opens the link and starts nothing the link would not.
   * `keepBackoff` is an agent's call that needs the machine (`reachForCall`, #1532): it opens now too, but the backoff
   * goes on from the step it was at instead of starting over, so calls cannot hold it at its short steps
   */
  connect(opts: { start?: boolean; keepBackoff?: boolean } = {}): void {
    if (this.parked) return this.start()
    this.reconnect(opts.keepBackoff === true)
  }

  /**
   * Closes the link and tries none until the person connects it again (#1134). The machine stays linked; its sessions
   * keep running there, and the mirror lists them as last known
   */
  async disconnect(why?: string): Promise<void> {
    this.parked = true
    this.stopped = true
    this.clearRetry()
    this.client?.close()
    this.client = null
    if (why) this.deps.log?.(`[links] ${this.name}: ${why}`)
    this.setStatus('disconnected', null)
    await this.tunnel.close()
  }

  /**
   * Auto reconnect on or off (#1341), as the registry now keeps it. Off while connected leaves the link up: the switch
   * says what happens after the next drop. Off while the link is away cancels the retry that was waiting, and the row
   * says it waits for Connect. On while the link is away tries again now, as at the hub's start
   */
  setAutoReconnect(on: boolean): void {
    this.record = { ...this.record, autoReconnect: on }
    // An operation's retries stand: the switch takes effect once it ends (cancelling them rolled an update back)
    if (!on && this.status !== 'versions_differ' && !this.inOperation()) this.clearRetry()
    // A swap's hold was waiting on the retry just cancelled: the row would say updating for good
    if (!on && this.status === 'updating' && !this.inOperation()) this.setStatus('unreachable', `The host on ${this.name} was being swapped; ${WAITS_FOR_PERSON}`)
    this.noteNextStep()
    if (on && !this.parked && !this.stopped && !this.held && AWAY.has(this.status)) this.reconnect()
    // Said to whoever follows the machine: a link that was waiting to retry now waits for the person (the reports of a child there)
    this.deps.broadcast({ type: 'machine_status', machine: this.info() })
  }

  /** An unreachable row says what comes next (`NEXT_STEP`); said again when the switch moves */
  private noteNextStep(): void {
    if (this.status !== 'unreachable' || !this.error) return
    const next = this.error.replace(NEXT_STEP, `; ${this.autoReconnect ? KEEPS_TRYING : WAITS_FOR_PERSON}`)
    if (next !== this.error) this.setStatus('unreachable', next)
  }

  /**
   * What the person asks of a disconnected machine runs over its link's ssh (#1134): it is opened for that. Nothing
   * closes a link on its own, so it stays up (the person's Disconnect closes it)
   */
  openForOperation(): void {
    if (!this.parked) return
    this.start()
  }

  /** Opens again now, forgetting the backoff (`machines.reconnect`, or the person accepted the versions) */
  reconnect(keepBackoff = false): void {
    this.clearRetry()
    if (!keepBackoff) this.attempt = 0
    /*
     * An opening already under way answers this one (`open`). Its retry, if it set one, was just cleared: once it ends
     * without a client of its own it opens again now, or the link would wait for nothing (#1293 re-review)
     */
    const under = this.opening
    if (under) {
      // The person's Connect joins the attempt under way, and says so: a quiet retry shows nothing of its own (#1398)
      if (this.status === 'away') this.setStatus('connecting', null)
      const set = this.retriesSet
      void under.finally(() => {
        // It set a retry of its own after this (a start that failed, a refusal): that backoff stands
        if (this.stopped || this.held || this.opening || this.retriesSet !== set) return
        if (this.client === null || this.client === this.gaveUp) this.retryLater(0, 'within')
      })
      return
    }
    void this.open()
  }

  async stop(): Promise<void> {
    this.stopped = true
    this.clearRetry()
    this.client?.close()
    this.client = null
    for (const w of [...this.statusWaiters]) w()
    await this.tunnel.close()
  }

  protected open(): Promise<void> {
    if (this.held) return Promise.resolve()
    this.opening ??= this.doOpen().finally(() => {
      this.opening = null
      for (const w of [...this.statusWaiters]) w()
      // An attempt that failed set its status while it was still under way: the machine waits for the person only from here,
      // and whoever reads `waitsForPerson` on a status event is told again
      if (this.waitsForPerson) this.deps.broadcast({ type: 'machine_status', machine: this.info() })
    })
    return this.opening
  }

  protected async doOpen(): Promise<void> {
    if (this.stopped) return
    // Looking again at the versions with Auto reconnect off (#1341): reads the line, opens no link and starts no host
    const readsOnly = this.readsOnly
    this.readsOnly = false
    const quiet = this.quietRetry
    this.quietRetry = false
    // A data folder this build does not take (#1903, kept by another): every command there would be refused, so it is said once and not retried
    const { dataDir, shell } = this.record.remote
    const badDir = dataDir ? dataDirError(dataDir, shell) : null
    if (badDir) return this.setStatus('unreachable', `${badDir}; remove ${this.name} and add it again with another`)
    // Kept only when it gave up redialling: `connectClient` points it at what the connection line says
    if (this.client !== this.gaveUp) {
      this.client?.close()
      this.client = null
    }
    // Held back (#1143): the row stays `stopped` while the line is read again, rather than flicker to `connecting`
    const stopped = this.stoppedThere()
    if (stopped) this.setStatus('stopped', stopped)
    // A machine that is away stays so between the backoff's attempts, instead of flipping to `connecting` and back at each (#1398)
    else if (!(quiet && this.status === 'away')) this.setStatus('connecting', null)
    let endpoint = await this.openTunnel()
    if (!endpoint) return
    // ssh got an answer: the machine is not away any more, whatever comes of the rest of the attempt
    if (this.status === 'away') this.setStatus('connecting', null)
    const there = await this.hostThere(endpoint, readsOnly)
    if (!there) return
    endpoint = there
    if (this.held) return
    this.endpoint = endpoint
    this.opensWith(endpoint)
    if (!endpoint.line.hostRunning) {
      this.setStatus('not_running', `Centralu is installed on ${this.name}, but no \`${shimNames(this.record.remote).centralu} serve\` is running there`)
      return this.retryLater()
    }
    // The versions are checked before the link is opened (plan §4)
    if (!this.admits({ version: endpoint.line.version, protocolVersion: endpoint.line.protocolVersion, dev: false })) return
    if (readsOnly) {
      this.setStatus('unreachable', `The versions on ${this.name} agree now; Auto reconnect is off, so ${WAITS_FOR_PERSON}`)
      return
    }
    this.connectClient(endpoint)
  }

  /** The tunnel's `open`, or null after reporting why not (and when the link was stopped meanwhile) */
  protected async openTunnel(): Promise<Endpoint | null> {
    let endpoint: Endpoint
    try {
      endpoint = await this.tunnel.open()
    } catch (err) {
      if (this.stopped) return null
      this.notReached()
      const message = (err as Error).message
      // The machine does not answer at all (asleep, off, off the network): a state, not an error (#1398)
      this.setStatus(isNoAnswer(message) ? 'away' : 'unreachable', message)
      this.retryLater()
      return null
    }
    if (this.stopped) {
      // Removed (or the hub stopping) while the tunnel opened: what it opened ends now, not with the host
      await this.tunnel.close()
      return null
    }
    return endpoint
  }

  private connectClient(endpoint: Endpoint): void {
    /*
     * The client that gave up redialling (#1143) is pointed at what the line names: at the same address it keeps its
     * cursor, so the host replays what it sent meanwhile (a new lifetime resyncs as ever). Every path that ends the
     * client nulls `this.client`, so one still held here was never closed
     */
    const idle = this.client !== null && this.client === this.gaveUp ? this.client : null
    this.gaveUp = null
    if (idle && idle.provesHost === (endpoint.line.proof === true)) {
      idle.updateEndpoint(endpoint.url, endpoint.token, endpoint.line.credential)
      return
    }
    this.client?.close()
    this.client = null
    const client = new RemoteClient(
      // A host that can prove it holds the token is asked to, before the token goes out (#838)
      {
        redials: LINK_REDIALS,
        stableMs: this.deps.stableMs ?? STABLE_MS,
        ...this.deps.client,
        url: endpoint.url,
        token: endpoint.token,
        proveHost: endpoint.line.proof === true,
        // The credential paired for this hub at this link (#1405): the host proves under its verifier
        ...(endpoint.line.credential ? { credential: endpoint.line.credential } : {}),
      },
      {
        hello: (h) => void this.onHello(client, h),
        event: (e) => this.onEvent(e),
        // The machine's calls to this hub (#550): answered as this machine, whatever they say, by the hub's allowlist
        ...(this.deps.reverse ? { call: (method: string, params: unknown, signal: AbortSignal) => this.deps.reverse!({ id: this.id, name: this.name }, method, params, signal) } : {}),
        terminal: (f) => this.deps.terminal({ ...f, terminalId: this.q.id(f.terminalId) }),
        down: (reason, detail) => {
          if (this.client !== client) return
          this.deps.log?.(`[links] ${this.name}: the link dropped: ${detail}`)
          /*
           * A short drop is dialled again at once, with the switch off too (#1341, owner decision): the client redials the
           * same forward a few times (`LINK_REDIALS`, about 6 s, no ssh), and a blip or a host swapped in place is back
           * within them. Only when they fail (`gaveUp`) does an off machine stay down until the person's Connect
           */
          this.setStatus('unreachable', `The link to ${this.name} dropped (${reason}); ${KEEPS_TRYING}`)
        },
        /*
         * A few redials of the same forward did not reach a host (#1143). A detached host that died leaves `ssh -N` up,
         * and redialling it went on for good: the host was started again only when ssh died or the person pressed
         * reconnect. Now the link does what reconnect does: reads the connection line again, which starts a host there
         * when none runs, on the link's own backoff. The client is kept, idle, for the host the line names next: a host
         * that was there all along (a laptop waking, a network change) replays what it sent meanwhile (`connectClient`)
         */
        gaveUp: (reason) => {
          if (this.client !== client) return
          if (this.held) {
            client.close()
            this.client = null
            return
          }
          this.gaveUp = client
          // Nothing will use the forward before the person's Connect, which opens it again (#1341)
          if (!this.autoReconnect) void this.tunnel.close().catch(() => {})
          this.setStatus('unreachable', `${this.name}'s host did not answer on the link (${reason}); ${this.autoReconnect ? 'asking the machine again' : WAITS_FOR_PERSON}`)
          this.retryLater()
        },
        refused: (r) => {
          if (this.client !== client) return
          /*
           * 4002: another protocol after all (the remote restarted on another build). 4001: a token
           * the remote no longer takes (`--rotate-token`). Either way the connection line is read
           * again at once, which carries the running host's versions and the current token. A
           * second refusal in a row is reported and backed off: a running `serve` keeps its old
           * token until it restarts, while `--connection` already prints the new one, and asking
           * again at once would loop.
           */
          /*
           * Refused the proof itself (#838): the installed Centralu there proves its token, the host still running is
           * from before it (updated without a restart, or rolled back). Said as that, not as a token problem.
           */
          const serve = `${shimNames(this.record.remote).centralu} serve`
          const why = r.code === 4002 ? (r.error?.message ?? 'The remote host speaks another protocol') : (this.refusedHere({ ...r, code: r.code }, client) ?? `${this.name} refused the link's token`)
          if (!this.refusedOnce) {
            this.refusedOnce = true
            this.setStatus('connecting', why)
            return this.retryLater(0, 'within')
          }
          this.setStatus('refused', `${why}. If its token was rotated, restart \`${serve}\` there`)
          this.retryLater()
        },
      },
    )
    this.client = client
    client.connect()
  }

  /**
   * The machine's lists, into the mirror. What the person deleted here while it was away goes first (#2330), so the lists
   * read after are without it; and again at once when a delete was kept while they were being read. Nothing awaits
   * between the lists and `connected` (`onHello`), so no delete waits unasked for a machine that can be asked. A delete the
   * machine failed stays owed (pending-project-deletes.ts): it is asked again, and the lists read again, after a pause
   * for as long as this link holds; the next hello asks it otherwise
   */
  private async readLists(client: RemoteClient): Promise<void> {
    // One reader at a time: a hello on this link while a try waits takes its place
    clearTimeout(this.deleteRetryTimer)
    do {
      await this.pendingDeletes.apply((method, params) => client.call(method, params), () => client.connected)
      try {
        /*
         * Each list is written as soon as its own answer comes (#2288): events after that answer reach the mirror on top of it
         * (`followState`). Written only once both had answered, a turn that ended while the projects were still being read
         * would be undone by the older sessions list
         */
        await Promise.all(
          (['sessions', 'projects'] as const).map(async (kind) => {
            const list = await client.call(kind === 'sessions' ? 'sessions.list' : 'projects.list', {})
            if (Array.isArray(list)) this.observe(kind, list)
          }),
        )
        await this.stampFromList(client)
      } catch (err) {
        this.deps.log?.(`[links] ${this.name}: could not read its lists after connecting: ${(err as Error).message}`)
      }
    } while (this.client === client && client.connected && this.pendingDeletes.unasked)
    if (this.client !== client || !client.connected || !this.pendingDeletes.any) return
    clearTimeout(this.deleteRetryTimer)
    this.deleteRetryTimer = setTimeout(() => {
      if (this.client === client && client.connected) void this.readLists(client)
    }, this.deps.deleteRetryMs ?? DELETE_RETRY_MS)
    this.deleteRetryTimer.unref?.()
  }

  private async onHello(client: RemoteClient, h: RemoteHello): Promise<void> {
    if (this.client !== client) return
    if (h.build && !this.admits({ version: h.build.version, protocolVersion: h.build.protocolVersion, dev: h.build.commit === 'dev' })) return
    await this.readLists(client)
    // A link that dropped while the lists were read is not said connected: its close redials and says so
    if (this.client !== client || !client.connected) return
    /*
     * The backoff starts over once this host has stayed up a while (#1143), not at its hello: a host that answers and
     * stops again at once reset it every time, and was started again every 10 s for good
     */
    clearTimeout(this.stableTimer)
    this.stableTimer = setTimeout(() => {
      if (this.client !== client || !client.connected) return
      this.attempt = 0
      this.stayedUp()
    }, this.deps.stableMs ?? STABLE_MS)
    this.stableTimer.unref?.()
    this.refusedOnce = false
    // Said by every hello: a host restarted unelevated (through a standard account) clears it. Logged when it changes
    const elevated = h.elevated ?? null
    if (elevated && !this.elevated) this.deps.log?.(`[links] ${this.name}: its host runs with administrator rights, and so does every agent it starts`)
    this.elevated = elevated
    // Said by every hello too: a host that moved into the person's sign-in clears it (#1224)
    const logon = h.logon ?? null
    if (logon === 'network' && this.logon !== 'network') {
      this.deps.log?.(`[links] ${this.name}: its host runs in a network logon (started over ssh), so Git there cannot use a sign-in saved in Windows`)
    }
    this.logon = logon
    this.handover = h.handover ?? null
    this.updateContinued = h.updateContinued ? new Map(h.updateContinued.map((c) => [c.sessionId, c.at])) : null
    this.hello()
    this.seen()
    this.setStatus('connected', null)
    this.linkUp(client)
    /*
     * The UI re-reads this machine's sessions and projects, and wakes the ones that were live
     * before and are not now (a remote host that restarted without a keeper). Sent on every
     * connect, replay or not: the UI read the mirror while the link was away, marked unreachable.
     */
    this.deps.broadcast({ type: 'machine_resync', machineId: this.id })
    // A machine on an older release follows the hub's version when its automatic updates are on (#1508)
    this.connectedNow()
  }

  private onEvent(raw: unknown): void {
    if (!isObj(raw)) return
    // The machine's own hand-over into its sign-in (#1224): kept on its row, passed on to no one
    if (raw.type === 'host_handover') {
      const h = HostHandover.nullable().safeParse(raw.handover)
      this.handover = h.success ? h.data : null
      this.deps.broadcast({ type: 'machine_status', machine: this.info() })
      return
    }
    if (this.heard(raw)) return
    const sid = typeof raw.sessionId === 'string' ? raw.sessionId : null
    if (sid !== null) {
      if (raw.type === 'session_created') {
        this.classify(raw.session)
        if (isObj(raw.session) && !hiddenKind(raw.session)) this.deps.mirror.upsertSession(this.id, raw.session)
      }
      if (raw.type === 'session_deleted') this.coordinators.delete(sid)
      if (!this.shown.has(sid)) return
      if (raw.type === 'session_deleted') {
        this.shown.delete(sid)
        this.deps.mirror.removeSession(this.id, sid)
      } else if (raw.type === 'session_title' && typeof raw.title === 'string') {
        this.deps.mirror.patchSession(this.id, sid, { name: raw.title })
      } else if (raw.type === 'session_owner') {
        // A handoff there moved this session to the session that took over (#693)
        this.deps.mirror.patchSession(this.id, sid, { askedBy: raw.askedBy ?? null, parentSessionId: raw.parentSessionId ?? null })
      } else {
        this.followState(sid, raw)
      }
    }
    const out = this.q.event(raw)
    if (out) this.deps.broadcast(out as NormalizedEvent)
  }

  /**
   * The mirror's row follows every event that moves the session's state (#2288), by the one state rule the machine's host and
   * the windows run (`applySessionState`). Taking `state_change` alone would leave the row as it was at a turn's end
   * (`turn_complete`), a card, a limit or an error: a finished session would read as working to every reader of the mirror. An
   * `activity` (a compaction, a review, a retry: rare) is followed too, as the rule writes it. An event or a row this build
   * cannot read changes nothing; the machine's next list replaces the rows whole (`observe`).
   */
  private followState(sid: string, raw: Record<string, unknown>): void {
    const e = NormalizedEvent.safeParse(raw)
    if (!e.success || (nextStateFor(e.data) === null && e.data.type !== 'activity')) return
    const row = (this.deps.mirror.read(this.id, 'sessions') ?? []).find((s) => isObj(s) && s.id === sid)
    const live = LiveStateFields.safeParse(row)
    if (!live.success) return
    const now = Date.now()
    applySessionState(live.data, e.data, now)
    // The session did something now: its last activity, which `sessions find` orders by (owner 12-05, option B)
    this.deps.mirror.patchSession(this.id, sid, { ...live.data, lastActive: now })
  }

  /**
   * The last activity of each listed session, as the machine's own list of its sessions says it (`host.sessions`, its minute in UTC,
   * transcript-view.ts lastActiveOf), read once with the lists at each connect; a later stamp from an event stands. A machine
   * that cannot say (an older build, a failed answer) leaves the stamps as they were
   */
  private async stampFromList(client: RemoteClient): Promise<void> {
    const answer = await client.call('host.sessions', {}).catch(() => null)
    if (!Array.isArray(answer)) return
    const rows = this.lastKnown('sessions') ?? []
    for (const raw of answer) {
      const r = HostSessionRow.safeParse(raw)
      const at = r.success && r.data.lastActive ? Date.parse(`${r.data.lastActive.replace(' ', 'T')}:00Z`) : NaN
      if (!r.success || Number.isNaN(at)) continue
      const row = rows.find((s) => isObj(s) && s.id === r.data.sessionId)
      if (!isObj(row)) continue
      if (typeof row.lastActive !== 'number' || row.lastActive < at) this.deps.mirror.patchSession(this.id, r.data.sessionId, { lastActive: at })
    }
  }

  private classify(s: unknown): void {
    if (!isObj(s) || typeof s.id !== 'string') return
    if (!hiddenKind(s)) this.shown.add(s.id)
    if (s.kind === 'coordinator') this.coordinators.set(s.id, s)
  }

  private transportDown(reason: string): void {
    if (this.stopped) return
    this.client?.close()
    this.client = null
    // The update stopped the host on purpose; it reconnects when it is done
    if (this.held) return
    this.setStatus('unreachable', `The connection to ${this.name} ended (${reason}); ${this.nextStep()}`)
    this.retryLater()
  }

  /** What a row of an unreachable machine says comes next (`NEXT_STEP`) */
  private nextStep(): string {
    return this.autoReconnect ? KEEPS_TRYING : WAITS_FOR_PERSON
  }

  /** The link is up, or was just: remembers when, and keeps it for the next start of this host */
  private seen(): void {
    this.lastConnectedAt = Date.now()
    this.deps.registry.setLastConnected?.(this.id, this.lastConnectedAt)
  }

  /** Cancels the retry that waits, and the time it was due */
  protected clearRetry(): void {
    clearTimeout(this.retryTimer)
    this.nextAttemptAt = null
  }

  /**
   * Asks the machine again after a delay. `backoff` (the default): the next step of the backoff, and nothing at all
   * while Auto reconnect is off (#1341), where only the person's Connect tries again (after the client's quick redials,
   * which an off machine keeps). `within`: part of an attempt that
   * is under way or of the person's own request (a refusal asked again at once, a Connect that met an opening), so it
   * goes ahead either way. `reads`: the versions check looking again for a change on either side; with the switch off it
   * reads the line and connects nothing (`readsOnly`)
   */
  protected retryLater(fixedMs?: number, mode: 'backoff' | 'within' | 'reads' = 'backoff'): void {
    if (this.stopped || this.held) return
    if (mode === 'backoff' && !this.autoReconnect && !this.inOperation()) return
    clearTimeout(this.retryTimer)
    const [first, max] = this.deps.retryMs ?? RETRY_MS
    const delay = fixedMs ?? Math.min(max, first * 2 ** this.attempt++)
    this.retriesSet++
    this.nextAttemptAt = Date.now() + delay
    this.retryTimer = setTimeout(() => {
      this.readsOnly = mode === 'reads' && !this.autoReconnect
      // Not when an attempt is under way: the flag would wait for the person's next Connect
      this.quietRetry = mode === 'backoff' && !this.opening
      this.nextAttemptAt = null
      void this.open()
    }, delay)
    this.retryTimer.unref?.()
    // The status does not change between attempts that fail alike, so the new time is said here (#1398)
    if (this.status === 'away') this.deps.broadcast({ type: 'machine_status', machine: this.info() })
  }

  protected setStatus(status: MachineStatus, error: string | null): void {
    // The link was up until now (#1398): that is when the machine was last seen, not when it said hello
    if (this.status === 'connected' && status !== 'connected') this.seen()
    const changed = status !== this.status || error !== this.error
    if (status === 'connected') this.callFailure = null
    this.status = status
    this.error = error
    if (changed) {
      if (error) this.deps.log?.(`[links] ${this.name}: ${status}: ${error}`)
      this.deps.broadcast({ type: 'machine_status', machine: this.info() })
      for (const w of [...this.statusWaiters]) w()
    }
  }
}
