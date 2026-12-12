import { isObj } from '../kernel/json-value.js'
import { rpcError } from '../kernel/rpc-error.js'
import { HostHandover, type HostLogon, type MachineInfo, type MachineSide, type MachineStatus, type NormalizedEvent } from '@cc/protocol'
import { CallReach } from './call-reach.js'
import type { LinkDeps, MachineRecord } from './link-deps.js'
import { PendingProjectDeletes } from './pending-project-deletes.js'
import { PendingSessionMarks } from './pending-session-marks.js'
import { Qualifier, type MailTerms } from './qualifier.js'
import { RemoteClient, type RemoteHello, type RemoteRefusal } from './remote-client.js'
import { dataDirError, shimNames, type Endpoint, type Tunnel } from './tunnel.js'
import { isNoAnswer } from './away.js'
import { reachOf } from './machine-reach.js'
import { SessionMirror } from './session-mirror.js'

/**
 * A linked machine's link: its transport and client, the backoff, a call's reach, and the events and lists it relays into
 * the mirror. It knows no machine: the machine's life (machines/linked-machine-life.ts) makes it, drives it, and is told
 * at its steps (`LinkSteps`)
 */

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

/** Statuses of a link that is away between attempts: turning Auto reconnect on tries again now */
const AWAY: ReadonlySet<MachineStatus> = new Set(['unreachable', 'away', 'not_running', 'refused', 'stopped'])

/** What the link says of a machine's row; the rest is the machine's life's (`LinkedMachineLife.info`) */
export type LinkInfo = Omit<MachineInfo, 'versions' | 'hostStarted' | 'install' | 'operation' | 'autostart' | 'switchNote' | 'otherCredentials' | 'otherCredentialsMore' | 'ownCredentialGone' | 'credentialFileUnreadable' | 'followHub'>

/** What the machine's life does at the link's steps (credentials, starting a host there, the offer, the version gate) */
export type LinkSteps = {
  /** The machine's row, said to whoever follows the machine at each change */
  info(): MachineInfo
  /** An install, update or other operation the person started is running: its retries are part of it (`retryLater`) */
  inOperation(): boolean
  /** Why the row stays `stopped` while the line is read again, or null */
  stoppedThere(): string | null
  /** The machine's side of an opening once its line is read: the endpoint to connect to, `again` to open anew, or null once it ended the opening */
  hostThere(endpoint: Endpoint, readsOnly: boolean): Promise<Endpoint | 'again' | null>
  /** The link opens with this endpoint */
  opensWith(endpoint: Endpoint): void
  /** The version gate: whether the link may connect to a host of these versions; one it refuses is held (`holdAtVersions`) */
  admits(remote: Omit<MachineSide, 'version'> & { version?: string }): boolean
  /** The machine did not answer ssh */
  notReached(): void
  /** A token refusal (4001) the machine's host said why of, worded for the row; null for the token's own */
  refusedHere(refusal: RemoteRefusal & { code: 4001 }, client: RemoteClient): string | null
  /** The host said hello */
  hello(): void
  /** The host that said hello stayed up `STABLE_MS` */
  stayedUp(): void
  /** The link is up, its lists read */
  linkUp(client: RemoteClient): void
  /** The link has just connected and the windows were told to read the machine again */
  connected(): void
  /** An event of the machine's own, passed on to no one: true when it took it */
  heard(raw: Record<string, unknown>): boolean
}

export class LinkedMachineConnection {
  readonly q: Qualifier
  /** The projects the person deleted while this machine could not be asked, deleted there at its next hello (#2330) */
  readonly pendingDeletes: PendingProjectDeletes
  /** Done the person gave its rows while it was away (#2815) */
  readonly sessionMarks: PendingSessionMarks
  /** The machine's sessions and projects as its lists and events say them */
  readonly mirror: SessionMirror
  /** An agent's call that needs the machine; only the link marks a change or a connect on it */
  private readonly reach: CallReach
  /** What the life's port reads of a call's reach (the same object): waiting for an attempt, a call's attempt, its window, why down */
  readonly calls: Pick<CallReach, 'settled' | 'reachForCall' | 'callWindowMs' | 'whyDown'>
  private state: MachineStatus = 'connecting'
  private error: string | null = null
  private lastConnectedAt: number | null = null
  private forward: Endpoint | null = null
  private socket: RemoteClient | null = null
  /** The client when it stopped redialling (`gaveUp`, #1143) and is waiting, idle, for the next opening */
  private gaveUp: RemoteClient | null = null
  private retryTimer: ReturnType<typeof setTimeout> | undefined
  private attempt = 0
  /** Starts the backoff over once the host that last said hello has stayed up `STABLE_MS` */
  private stableTimer: ReturnType<typeof setTimeout> | undefined
  /** The next try of a delete the machine failed (`readLists`) */
  private deleteRetryTimer: ReturnType<typeof setTimeout> | undefined
  /** Counts the retries set (`retryLater`), so `reconnect` can tell whether an opening under way set its own */
  private retriesSet = 0
  private ended = false
  private opening: Promise<void> | null = null
  /** A refusal was already answered by asking the remote again; the next one is reported and backed off */
  private refusedOnce = false
  /**
   * While an update stops, switches and starts the host there, the link neither reconnects nor
   * starts a host of its own: it would start the old version between the stop and the switch
   */
  private holding = false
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

  constructor(
    private entry: Omit<MachineRecord, 'acceptedVersions'>,
    private readonly tunnel: Tunnel,
    private readonly deps: LinkDeps,
    private readonly steps: LinkSteps,
  ) {
    this.q = new Qualifier(entry.id, entry.slot, deps.ownerOf, () => deps.hubSelf?.().id)
    this.pendingDeletes = new PendingProjectDeletes({
      machine: this,
      list: deps.projectDeletes,
      mirror: deps.mirror,
      heard: (event) => this.onEvent(event),
      tell: deps.tellPerson,
      log: (line) => deps.log?.(line),
    })
    this.sessionMarks = new PendingSessionMarks({
      machine: this,
      list: deps.sessionMarks,
      mirror: deps.mirror,
      heard: (event) => this.onEvent(event),
      log: (line) => deps.log?.(line),
    })
    this.mirror = new SessionMirror(entry.id, deps.mirror)
    this.reach = new CallReach(this, deps)
    this.calls = this.reach
    // When it was last up, kept across restarts (#1398)
    this.lastConnectedAt = entry.lastConnectedAt ?? null
    tunnel.onDown((reason) => this.transportDown(reason))
  }

  get id(): string {
    return this.entry.id
  }
  get name(): string {
    return this.entry.name
  }
  get status(): MachineStatus {
    return this.state
  }
  get record(): Omit<MachineRecord, 'acceptedVersions'> {
    return this.entry
  }
  /** The endpoint the link last opened with */
  get endpoint(): Endpoint | null {
    return this.forward
  }
  get client(): RemoteClient | null {
    return this.socket
  }
  get stopped(): boolean {
    return this.ended
  }
  /** An operation holds the link (`hold`) */
  get held(): boolean {
    return this.holding
  }
  get reachable(): boolean {
    return this.status === 'connected' && this.socket?.connected === true
  }
  /** Auto reconnect (#1341), on unless the person turned it off */
  get autoReconnect(): boolean {
    return this.entry.autoReconnect !== false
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
    if (this.reachable || this.ended) return false
    return this.opening !== null || this.status === 'connecting' || this.status === 'starting'
  }

  /**
   * The client is dialling the forward again after a drop, or shaking hands: it has not given up (`gaveUp`). Not an attempt a
   * call waits for (it is answered as not reachable right now, as before), but not the person's to connect either
   */
  get redialing(): boolean {
    return this.socket !== null && this.socket !== this.gaveUp
  }

  /** Nothing a call may start (`CallReach`): the link was stopped or disconnected, an operation holds it, or Auto reconnect is off */
  get closedToCalls(): boolean {
    return this.ended || this.parked || this.holding || this.inOperation() || !this.autoReconnect
  }

  /** Why the link is down, in the machine's own words, without what comes next (`NEXT_STEP`) */
  get reason(): string | null {
    return this.error?.replace(NEXT_STEP, '') ?? null
  }

  private inOperation(): boolean {
    return this.steps.inOperation()
  }

  /** Whether the remote host continues the turns an update's stop cuts (#1618): its last hello said which it continues */
  continuesCutTurns(): boolean {
    return this.updateContinued !== null
  }

  /** The link's part of the machine's row (`MachineInfo`) */
  linkInfo(): LinkInfo {
    return {
      id: this.entry.id,
      name: this.entry.name,
      sshTarget: this.entry.sshTarget,
      shell: this.entry.remote.shell,
      wslDistro: this.entry.remote.wslDistro ?? null,
      command: this.entry.remote.command ?? null,
      status: this.status,
      error: this.error,
      lastConnectedAt: this.lastConnectedAt,
      nextAttemptAt: this.status === 'away' ? this.nextAttemptAt : null,
      localPort: this.forward && this.forward.localPort > 0 ? this.forward.localPort : null,
      sameLocalPort: this.forward ? this.forward.localPort === this.forward.line.port : false,
      elevated: this.elevated,
      logon: this.logon,
      handover: this.handover,
      autoReconnect: this.autoReconnect,
      reach: reachOf(this),
    }
  }

  // ── RoutedMachine ───────────────────────────────────────────────────────────────────────

  call(method: string, params: unknown, timeoutMs?: number, signal?: AbortSignal): Promise<unknown> {
    if (!this.socket) return Promise.reject(rpcError(`${this.name} is not reachable right now`, 'internal', { retryable: true }))
    // A card the hub could not read is never allowed for good from here, whatever the window offered (#844, `unreadCard`)
    if (method === 'agents.respondApproval' && isObj(params) && params.decision === 'always' && this.q.unreadCard(params.sessionId, params.requestId)) {
      return Promise.reject(
        rpcError(`This question from ${this.name} could not be read in full here, so it cannot be allowed always. Allow it once or deny it.`, 'internal', { retryable: false }),
      )
    }
    return this.socket.call(method, params, timeoutMs, signal)
  }

  // ── Lifecycle ───────────────────────────────────────────────────────────────────────────

  start(): void {
    this.ended = false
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
    this.ended = true
    this.clearRetry()
    this.socket?.close()
    this.socket = null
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
    this.entry = { ...this.entry, autoReconnect: on }
    // An operation's retries stand: the switch takes effect once it ends (cancelling them rolled an update back)
    if (!on && this.status !== 'versions_differ' && !this.inOperation()) this.clearRetry()
    // A swap's hold was waiting on the retry just cancelled: the row would say updating for good
    if (!on && this.status === 'updating' && !this.inOperation()) this.setStatus('unreachable', `The host on ${this.name} was being swapped; ${WAITS_FOR_PERSON}`)
    this.noteNextStep()
    if (on && !this.parked && !this.ended && !this.holding && AWAY.has(this.status)) this.reconnect()
    // Said to whoever follows the machine: a link that was waiting to retry now waits for the person (the reports of a child there)
    this.deps.broadcast({ type: 'machine_status', machine: this.steps.info() })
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
        if (this.ended || this.holding || this.opening || this.retriesSet !== set) return
        if (this.socket === null || this.socket === this.gaveUp) this.retryLater(0, 'within')
      })
      return
    }
    void this.open()
  }

  /**
   * An operation stops, switches and starts the host there (update.ts `HostControl.hold`): the link neither reconnects nor
   * starts a host of its own until `release`. An opening already under way finishes first: it may be about to start a host of its own
   */
  async hold(): Promise<void> {
    this.holding = true
    this.clearRetry()
    await this.opening?.catch(() => undefined)
    this.clearRetry()
    this.socket?.close()
    this.socket = null
    this.setStatus('updating', null)
  }

  /** The operation ended: true when it held the link (`hold`) */
  release(): boolean {
    const was = this.holding
    this.holding = false
    return was
  }

  /**
   * The version gate refused the host there (`LinkSteps.admits`): no client, the row says why, and the line is read again
   * after `retryMs`, so a later update on either side is noticed (§4: the prompt comes again)
   */
  holdAtVersions(error: string, retryMs: number): void {
    this.socket?.close()
    this.socket = null
    this.setStatus('versions_differ', error)
    this.retryLater(retryMs, 'reads')
  }

  async stop(): Promise<void> {
    this.ended = true
    this.clearRetry()
    this.socket?.close()
    this.socket = null
    this.reach.changed()
    await this.tunnel.close()
  }

  private open(): Promise<void> {
    if (this.holding) return Promise.resolve()
    this.opening ??= this.doOpen().finally(() => {
      this.opening = null
      this.reach.changed()
      // An attempt that failed set its status while it was still under way: the machine waits for the person only from here,
      // and whoever reads `waitsForPerson` on a status event is told again
      if (this.waitsForPerson) this.deps.broadcast({ type: 'machine_status', machine: this.steps.info() })
    })
    return this.opening
  }

  private async doOpen(): Promise<void> {
    if (this.ended) return
    // Looking again at the versions with Auto reconnect off (#1341): reads the line, opens no link and starts no host
    const readsOnly = this.readsOnly
    this.readsOnly = false
    const quiet = this.quietRetry
    this.quietRetry = false
    // A data folder this build does not take (#1903, kept by another): every command there would be refused, so it is said once and not retried
    const { dataDir, shell } = this.entry.remote
    const badDir = dataDir ? dataDirError(dataDir, shell) : null
    if (badDir) return this.setStatus('unreachable', `${badDir}; remove ${this.name} and add it again with another`)
    // Kept only when it gave up redialling: `connectClient` points it at what the connection line says
    if (this.socket !== this.gaveUp) {
      this.socket?.close()
      this.socket = null
    }
    // Held back (#1143): the row stays `stopped` while the line is read again, rather than flicker to `connecting`
    const stopped = this.steps.stoppedThere()
    if (stopped) this.setStatus('stopped', stopped)
    // A machine that is away stays so between the backoff's attempts, instead of flipping to `connecting` and back at each (#1398)
    else if (!(quiet && this.status === 'away')) this.setStatus('connecting', null)
    let endpoint = await this.openTunnel()
    if (!endpoint) return
    // ssh got an answer: the machine is not away any more, whatever comes of the rest of the attempt
    if (this.status === 'away') this.setStatus('connecting', null)
    const there = await this.steps.hostThere(endpoint, readsOnly)
    if (there === 'again') return this.doOpen()
    if (!there) return
    endpoint = there
    if (this.holding) return
    this.forward = endpoint
    this.steps.opensWith(endpoint)
    if (!endpoint.line.hostRunning) {
      this.setStatus('not_running', `Centralu is installed on ${this.name}, but no \`${shimNames(this.entry.remote).centralu} serve\` is running there`)
      return this.retryLater()
    }
    // The versions are checked before the link is opened (plan §4)
    if (!this.steps.admits({ version: endpoint.line.version, protocolVersion: endpoint.line.protocolVersion, dev: false })) return
    if (readsOnly) {
      this.setStatus('unreachable', `The versions on ${this.name} agree now; Auto reconnect is off, so ${WAITS_FOR_PERSON}`)
      return
    }
    this.connectClient(endpoint)
  }

  /** No host could be started there (`LinkSteps.hostThere`): the row says why, and the line is read again on the backoff */
  cannotStart(why: string): void {
    this.setStatus('not_running', why)
    this.retryLater()
  }

  /** The host there is held back (#1143): the row stays `stopped` with why, and the line is read again on the backoff */
  heldBack(why: string): void {
    this.setStatus('stopped', why)
    this.retryLater()
  }

  /** The host there is gone while only its line was read (#1341): the row says so, and nothing asks again */
  goneThere(why: string): void {
    this.setStatus('unreachable', why)
  }

  /** A host is being started there */
  startingThere(): void {
    this.setStatus('starting', null)
  }

  /** A host was started there: the tunnel opens again to it, or null after reporting why not */
  reopenToStarted(): Promise<Endpoint | null> {
    this.setStatus('starting', null)
    return this.openTunnel()
  }

  /**
   * The host there is not ready yet (a version switch, the work on its store; #2334): the row says `status` with `note`, and
   * the link asks again after `retryMs`. With Auto reconnect off nothing asks again (#1341): the row says `off` instead
   */
  waitThere(status: 'updating' | 'starting', note: string | null, off: string, retryMs: number): void {
    this.setStatus(status, note)
    if (!this.autoReconnect) return this.setStatus('unreachable', off)
    this.retryLater(retryMs)
  }

  /** The machine answered this connection's offer (#2268): its mail reads in the hub's terms from now on; an answer on a connection since gone changes nothing */
  mailTermsAnswered(client: RemoteClient, terms: MailTerms): void {
    if (this.socket === client) this.q.mail = terms
  }

  /** The tunnel's `open`, or null after reporting why not (and when the link was stopped meanwhile) */
  private async openTunnel(): Promise<Endpoint | null> {
    let endpoint: Endpoint
    try {
      endpoint = await this.tunnel.open()
    } catch (err) {
      if (this.ended) return null
      this.steps.notReached()
      const message = (err as Error).message
      // The machine does not answer at all (asleep, off, off the network): a state, not an error (#1398)
      this.setStatus(isNoAnswer(message) ? 'away' : 'unreachable', message)
      this.retryLater()
      return null
    }
    if (this.ended) {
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
     * client nulls `this.socket`, so one still held here was never closed
     */
    const idle = this.socket !== null && this.socket === this.gaveUp ? this.socket : null
    this.gaveUp = null
    if (idle && idle.provesHost === (endpoint.line.proof === true)) {
      idle.updateEndpoint(endpoint.url, endpoint.token, endpoint.line.credential)
      return
    }
    this.socket?.close()
    this.socket = null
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
          if (this.socket !== client) return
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
          if (this.socket !== client) return
          if (this.holding) {
            client.close()
            this.socket = null
            return
          }
          this.gaveUp = client
          // Nothing will use the forward before the person's Connect, which opens it again (#1341)
          if (!this.autoReconnect) void this.tunnel.close().catch(() => {})
          this.setStatus('unreachable', `${this.name}'s host did not answer on the link (${reason}); ${this.autoReconnect ? 'asking the machine again' : WAITS_FOR_PERSON}`)
          this.retryLater()
        },
        refused: (r) => {
          if (this.socket !== client) return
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
          const serve = `${shimNames(this.entry.remote).centralu} serve`
          const why = r.code === 4002 ? (r.error?.message ?? 'The remote host speaks another protocol') : (this.steps.refusedHere({ ...r, code: r.code }, client) ?? `${this.name} refused the link's token`)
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
    this.socket = client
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
      await this.sessionMarks.apply((method, params) => client.call(method, params), () => client.connected)
      try {
        /*
         * Each list is written as soon as its own answer comes (#2288): events after that answer reach the mirror on top of it
         * (`followState`). Written only once both had answered, a turn that ended while the projects were still being read
         * would be undone by the older sessions list
         */
        await Promise.all(
          (['sessions', 'projects'] as const).map(async (kind) => {
            const list = await client.call(kind === 'sessions' ? 'sessions.list' : 'projects.list', {})
            if (Array.isArray(list)) this.mirror.observe(kind, list)
          }),
        )
        await this.mirror.stampFromList((method, params) => client.call(method, params))
      } catch (err) {
        this.deps.log?.(`[links] ${this.name}: could not read its lists after connecting: ${(err as Error).message}`)
      }
    } while (this.socket === client && client.connected && (this.pendingDeletes.unasked || this.sessionMarks.unasked))
    if (this.socket !== client || !client.connected || !this.pendingDeletes.any) return
    clearTimeout(this.deleteRetryTimer)
    this.deleteRetryTimer = setTimeout(() => {
      if (this.socket === client && client.connected) void this.readLists(client)
    }, this.deps.deleteRetryMs ?? DELETE_RETRY_MS)
    this.deleteRetryTimer.unref?.()
  }

  private async onHello(client: RemoteClient, h: RemoteHello): Promise<void> {
    if (this.socket !== client) return
    if (h.build && !this.steps.admits({ version: h.build.version, protocolVersion: h.build.protocolVersion, dev: h.build.commit === 'dev' })) return
    await this.readLists(client)
    // A link that dropped while the lists were read is not said connected: its close redials and says so
    if (this.socket !== client || !client.connected) return
    /*
     * The backoff starts over once this host has stayed up a while (#1143), not at its hello: a host that answers and
     * stops again at once reset it every time, and was started again every 10 s for good
     */
    clearTimeout(this.stableTimer)
    this.stableTimer = setTimeout(() => {
      if (this.socket !== client || !client.connected) return
      this.attempt = 0
      this.steps.stayedUp()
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
    this.steps.hello()
    this.seen()
    this.setStatus('connected', null)
    this.steps.linkUp(client)
    /*
     * The UI re-reads this machine's sessions and projects, and wakes the ones that were live
     * before and are not now (a remote host that restarted without a keeper). Sent on every
     * connect, replay or not: the UI read the mirror while the link was away, marked unreachable.
     */
    this.deps.broadcast({ type: 'machine_resync', machineId: this.id })
    // A machine on an older release follows the hub's version when its automatic updates are on (#1508)
    this.steps.connected()
  }

  private onEvent(raw: unknown): void {
    if (!isObj(raw)) return
    // The machine's own hand-over into its sign-in (#1224): kept on its row, passed on to no one
    if (raw.type === 'host_handover') {
      const h = HostHandover.nullable().safeParse(raw.handover)
      this.handover = h.success ? h.data : null
      this.deps.broadcast({ type: 'machine_status', machine: this.steps.info() })
      return
    }
    if (this.steps.heard(raw)) return
    const sid = typeof raw.sessionId === 'string' ? raw.sessionId : null
    if (sid !== null && !this.mirror.follow(sid, raw)) return
    const out = this.q.event(raw)
    if (out) this.deps.broadcast(out as NormalizedEvent)
  }

  private transportDown(reason: string): void {
    if (this.ended) return
    this.socket?.close()
    this.socket = null
    // The update stopped the host on purpose; it reconnects when it is done
    if (this.holding) return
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
  private clearRetry(): void {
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
  private retryLater(fixedMs?: number, mode: 'backoff' | 'within' | 'reads' = 'backoff'): void {
    if (this.ended || this.holding) return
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
    if (this.status === 'away') this.deps.broadcast({ type: 'machine_status', machine: this.steps.info() })
  }

  private setStatus(status: MachineStatus, error: string | null): void {
    // The link was up until now (#1398): that is when the machine was last seen, not when it said hello
    if (this.status === 'connected' && status !== 'connected') this.seen()
    const changed = status !== this.state || error !== this.error
    if (status === 'connected') this.reach.connected()
    this.state = status
    this.error = error
    if (changed) {
      if (error) this.deps.log?.(`[links] ${this.name}: ${status}: ${error}`)
      this.deps.broadcast({ type: 'machine_status', machine: this.steps.info() })
      this.reach.changed()
    }
  }
}
