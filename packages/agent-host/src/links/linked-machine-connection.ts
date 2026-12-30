import type { DownReason } from '../kernel/across-fact.js'
import { isObj } from '../kernel/json-value.js'
import { refusedWith, rpcError } from '../kernel/rpc-error.js'
import { HostHandover, secretCall, type HostLogon, type MachineInfo, type MachineSide, type MachineStatus, type NormalizedEvent, type SecretFlag } from '@cc/protocol'
import { CallReach } from './call-reach.js'
import type { LinkDeps, MachineRecord } from './link-deps.js'
import { PendingProjectDeletes } from './pending-project-deletes.js'
import { PendingSessionMarks } from './pending-session-marks.js'
import { Qualifier, type MailTerms } from './qualifier.js'
import { RemoteClient, linkAuth, type RemoteHello, type RemoteRefusal } from './remote-client.js'
import { dataDirError, shimNames, type Endpoint, type Tunnel } from './tunnel.js'
import { isNoAnswer } from './away.js'
import { AlreadyLinked, claimComputer } from './same-computer.js'
import { SessionMirror } from './session-mirror.js'

const RETRY_MS: [number, number] = [2_000, 5 * 60_000]

const LINK_REDIALS = 5

const STABLE_MS = 60_000

const DELETE_RETRY_MS = 15_000

const KEEPS_TRYING = 'reconnecting'
export const WAITS_FOR_PERSON = 'press Connect to try again'
const NEXT_STEP = new RegExp(`; (${KEEPS_TRYING}|asking the machine again|${WAITS_FOR_PERSON})$`)

const AWAY: ReadonlySet<MachineStatus> = new Set(['unreachable', 'away', 'not_running', 'refused', 'stopped'])

export type LinkInfo = Omit<MachineInfo, 'versions' | 'hostStarted' | 'install' | 'operation' | 'autostart' | 'switchNote' | 'otherCredentials' | 'otherCredentialsMore' | 'ownCredentialGone' | 'credentialFileUnreadable' | 'followHub'>

export type LinkSteps = {
  info(): MachineInfo
  inOperation(): boolean
  stoppedThere(): string | null
  hostThere(endpoint: Endpoint, readsOnly: boolean): Promise<Endpoint | 'again' | null>
  opensWith(endpoint: Endpoint): void
  admits(remote: Omit<MachineSide, 'version'> & { version?: string }): boolean
  notReached(): void
  refusedHere(refusal: RemoteRefusal & { code: 4001 }, client: RemoteClient): string | null
  hello(): void
  stayedUp(): void
  linkUp(client: RemoteClient): void
  connected(): void
  heard(raw: Record<string, unknown>): boolean
}

export class LinkedMachineConnection {
  readonly q: Qualifier
  readonly pendingDeletes: PendingProjectDeletes
  readonly sessionMarks: PendingSessionMarks
  readonly mirror: SessionMirror
  private readonly reach: CallReach
  readonly calls: Pick<CallReach, 'settled' | 'reachForCall' | 'callWindowMs'>
  private state: MachineStatus = 'connecting'
  private error: string | null = null
  private lastConnectedAt: number | null = null
  private forward: Endpoint | null = null
  private socket: RemoteClient | null = null
  private gaveUp: RemoteClient | null = null
  private retryTimer: ReturnType<typeof setTimeout> | undefined
  private attempt = 0
  private stableTimer: ReturnType<typeof setTimeout> | undefined
  private deleteRetryTimer: ReturnType<typeof setTimeout> | undefined
  private retriesSet = 0
  private ended = false
  private opening: Promise<void> | null = null
  private refusedOnce = false
  private holding = false
  private elevated: boolean | null = null
  private logon: HostLogon | null = null
  private handover: HostHandover | null = null
  private updateContinued: ReadonlyMap<string, number> | null = null
  private takes: readonly SecretFlag[] = []
  private parked = false
  private second: string | null = null
  private readsOnly = false
  private quietRetry = false
  private nextAttemptAt: number | null = null

  constructor(
    private entry: Omit<MachineRecord, 'acceptedVersions'>,
    private readonly tunnel: Tunnel,
    private readonly deps: LinkDeps,
    private readonly steps: LinkSteps,
  ) {
    this.q = new Qualifier(entry.id, deps.ownerOf, () => deps.hubSelf?.().id)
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
  get endpoint(): Endpoint | null {
    return this.forward
  }
  get client(): RemoteClient | null {
    return this.socket
  }
  get secondTo(): string | null {
    return this.second
  }
  get stopped(): boolean {
    return this.ended
  }
  get held(): boolean {
    return this.holding
  }
  get reachable(): boolean {
    return this.status === 'connected' && this.socket?.connected === true
  }
  get autoReconnect(): boolean {
    return this.entry.autoReconnect !== false
  }
  get waitsForPerson(): boolean {
    if (this.reachable || this.opening || this.inOperation()) return false
    if (this.status === 'connecting' || this.status === 'starting' || this.status === 'versions_differ' || this.status === 'updating') return false
    if (this.redialing) return false
    return this.parked || !this.autoReconnect
  }

  get down(): DownReason {
    if (this.waitsForPerson) return { waitsForPerson: true }
    const attempt = this.reach.whyDown
    return attempt ? { attempt } : {}
  }

  get attemptUnderWay(): boolean {
    if (this.reachable || this.ended) return false
    return this.opening !== null || this.status === 'connecting' || this.status === 'starting'
  }

  get redialing(): boolean {
    return this.socket !== null && this.socket !== this.gaveUp
  }

  get closedToCalls(): boolean {
    return this.ended || this.parked || this.holding || this.inOperation() || !this.autoReconnect
  }

  get reason(): string | null {
    return this.error?.replace(NEXT_STEP, '') ?? null
  }

  private get serveCommand(): string {
    return `${shimNames(this.entry.remote).centralu} serve`
  }

  private inOperation(): boolean {
    return this.steps.inOperation()
  }

  continuesCutTurns(): boolean {
    return this.updateContinued !== null
  }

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
      reach: this.reachable ? { reachable: true } : { reachable: false, ...this.down },
    }
  }

  call(method: string, params: unknown, timeoutMs?: number, signal?: AbortSignal): Promise<unknown> {
    if (!this.socket) return Promise.reject(rpcError(`${this.name} is not reachable right now`, 'internal', { retryable: true }))
    if (method === 'agents.respondApproval' && isObj(params) && params.decision === 'always' && this.q.unreadCard(params.sessionId, params.requestId)) {
      return Promise.reject(
        rpcError(`This question from ${this.name} could not be read in full here, so it cannot be allowed always. Allow it once or deny it.`, 'internal', { retryable: false }),
      )
    }
    const secret = secretCall(method)
    if (secret && !this.takes.includes(secret.flag)) {
      return Promise.reject(refusedWith(`${this.name} runs an older Centralu that cannot take ${secret.what}. Update it, then ${secret.again}. Nothing was sent.`, { reason: 'older_computer' }))
    }
    return this.socket.call(method, params, timeoutMs, signal)
  }

  start(): void {
    this.ended = false
    this.parked = false
    void this.open()
  }

  connect(opts: { start?: boolean; keepBackoff?: boolean } = {}): void {
    if (this.parked) return this.start()
    this.reconnect(opts.keepBackoff === true)
  }

  async disconnect(why?: string): Promise<void> {
    this.second = null
    this.parked = true
    this.ended = true
    this.clearRetry()
    this.socket?.close()
    this.socket = null
    if (why) this.deps.log?.(`[links] ${this.name}: ${why}`)
    this.setStatus('disconnected', null)
    await this.tunnel.close()
  }

  setAutoReconnect(on: boolean): void {
    this.entry = { ...this.entry, autoReconnect: on }
    if (!on && this.status !== 'versions_differ' && !this.inOperation()) this.clearRetry()
    if (!on && this.status === 'updating' && !this.inOperation()) this.setStatus('unreachable', `The host on ${this.name} was being swapped; ${WAITS_FOR_PERSON}`)
    this.noteNextStep()
    if (on && !this.parked && !this.ended && !this.holding && AWAY.has(this.status)) this.reconnect()
    this.deps.broadcast({ type: 'machine_status', machine: this.steps.info() })
  }

  private noteNextStep(): void {
    if (this.status !== 'unreachable' || !this.error) return
    const next = this.error.replace(NEXT_STEP, `; ${this.autoReconnect ? KEEPS_TRYING : WAITS_FOR_PERSON}`)
    if (next !== this.error) this.setStatus('unreachable', next)
  }

  openForOperation(): void {
    if (!this.parked) return
    this.start()
  }

  reconnect(keepBackoff = false): void {
    this.clearRetry()
    if (!keepBackoff) this.attempt = 0
    const under = this.opening
    if (under) {
      if (this.status === 'away') this.setStatus('connecting', null)
      const set = this.retriesSet
      void under.finally(() => {
        if (this.ended || this.holding || this.opening || this.retriesSet !== set) return
        if (this.socket === null || this.socket === this.gaveUp) this.retryLater(0, 'within')
      })
      return
    }
    void this.open()
  }

  async hold(): Promise<void> {
    this.holding = true
    this.clearRetry()
    await this.opening?.catch(() => undefined)
    this.clearRetry()
    this.socket?.close()
    this.socket = null
    this.setStatus('updating', null)
  }

  release(): boolean {
    const was = this.holding
    this.holding = false
    return was
  }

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
      if (this.waitsForPerson) this.deps.broadcast({ type: 'machine_status', machine: this.steps.info() })
    })
    return this.opening
  }

  private async doOpen(): Promise<void> {
    if (this.ended) return
    this.second = null
    const readsOnly = this.readsOnly
    this.readsOnly = false
    const quiet = this.quietRetry
    this.quietRetry = false
    const { dataDir, shell } = this.entry.remote
    const badDir = dataDir ? dataDirError(dataDir, shell) : null
    if (badDir) return this.setStatus('unreachable', `${badDir}; remove ${this.name} and add it again with another`)
    if (this.socket !== this.gaveUp) {
      this.socket?.close()
      this.socket = null
    }
    const stopped = this.steps.stoppedThere()
    if (stopped) this.setStatus('stopped', stopped)
    else if (!(quiet && this.status === 'away')) this.setStatus('connecting', null)
    let endpoint = await this.openTunnel()
    if (!endpoint) return
    if (this.status === 'away') this.setStatus('connecting', null)
    const there = await this.steps.hostThere(endpoint, readsOnly)
    if (there === 'again') return this.doOpen()
    if (!there) return
    endpoint = there
    if (this.holding) return
    this.forward = endpoint
    this.steps.opensWith(endpoint)
    if (!endpoint.line.hostRunning) {
      this.setStatus('not_running', `Centralu is installed on ${this.name}, but no \`${this.serveCommand}\` is running there`)
      return this.retryLater()
    }
    if (!this.steps.admits({ version: endpoint.line.version, protocolVersion: endpoint.line.protocolVersion, dev: false })) return
    if (readsOnly) {
      this.setStatus('unreachable', `The versions on ${this.name} agree now; Auto reconnect is off, so ${WAITS_FOR_PERSON}`)
      return
    }
    this.connectClient(endpoint)
  }

  cannotStart(why: string): void {
    this.setStatus('not_running', why)
    this.retryLater()
  }

  heldBack(why: string): void {
    this.setStatus('stopped', why)
    this.retryLater()
  }

  goneThere(why: string): void {
    this.setStatus('unreachable', why)
  }

  startingThere(): void {
    this.setStatus('starting', null)
  }

  reopenToStarted(): Promise<Endpoint | null> {
    this.setStatus('starting', null)
    return this.openTunnel()
  }

  waitThere(status: 'updating' | 'starting', note: string | null, off: string, retryMs: number): void {
    this.setStatus(status, note)
    if (!this.autoReconnect) return this.setStatus('unreachable', off)
    this.retryLater(retryMs)
  }

  mailTermsAnswered(client: RemoteClient, terms: MailTerms): void {
    if (this.socket === client) this.q.mail = terms
  }

  private async openTunnel(): Promise<Endpoint | null> {
    let endpoint: Endpoint
    try {
      endpoint = await this.tunnel.open({ known: !!this.entry.mark, claim: (mark) => this.claim(mark) })
    } catch (err) {
      if (this.ended) return null
      this.steps.notReached()
      if (err instanceof AlreadyLinked) {
        this.second = err.first.id
        this.parked = true
        this.setStatus('unreachable', err.message)
        return null
      }
      const message = (err as Error).message
      this.setStatus(isNoAnswer(message) ? 'away' : 'unreachable', message)
      this.retryLater()
      return null
    }
    if (this.ended) {
      await this.tunnel.close()
      return null
    }
    return endpoint
  }

  private claim(mark: string): void {
    if (mark === this.entry.mark) return
    this.entry = { ...this.entry, mark: null }
    claimComputer(this.deps.registry, this.id, mark)
    this.entry = { ...this.entry, mark }
  }

  private connectClient(endpoint: Endpoint): void {
    const idle = this.socket !== null && this.socket === this.gaveUp ? this.socket : null
    this.gaveUp = null
    if (idle) {
      idle.updateEndpoint(linkAuth(endpoint))
      return
    }
    this.socket?.close()
    this.socket = null
    const client = new RemoteClient(
      {
        redials: LINK_REDIALS,
        stableMs: this.deps.stableMs ?? STABLE_MS,
        ...this.deps.client,
        ...linkAuth(endpoint),
      },
      {
        hello: (h) => void this.onHello(client, h),
        event: (e) => this.onEvent(e),
        ...(this.deps.reverse ? { call: (method: string, params: unknown, signal: AbortSignal) => this.deps.reverse!({ id: this.id, name: this.name }, method, params, signal) } : {}),
        terminal: (f) => this.deps.terminal({ ...f, terminalId: this.q.id(f.terminalId) }),
        down: (reason, detail) => {
          if (this.socket !== client) return
          this.deps.log?.(`[links] ${this.name}: the link dropped: ${detail}`)
          this.setStatus('unreachable', `The link to ${this.name} dropped (${reason}); ${KEEPS_TRYING}`)
        },
        gaveUp: (reason, cause) => {
          if (this.socket !== client) return
          if (this.holding) {
            client.close()
            this.socket = null
            return
          }
          this.gaveUp = client
          if (!this.autoReconnect) void this.tunnel.close().catch(() => {})
          const what = cause === 'unproven' ? `did not prove it holds this computer's key: if its token was rotated, restart \`${this.serveCommand}\` there` : `did not answer on the link (${reason})`
          this.setStatus('unreachable', `${this.name}'s host ${what}; ${this.autoReconnect ? 'asking the machine again' : WAITS_FOR_PERSON}`)
          this.retryLater()
        },
        refused: (r) => {
          if (this.socket !== client) return
          const named = r.code === 4001 ? this.steps.refusedHere({ ...r, code: r.code }, client) : null
          const why = named ?? (r.code === 4002 ? (r.error?.message ?? 'The remote host speaks another protocol') : `${this.name} refused the link's token`)
          if (!this.refusedOnce) {
            this.refusedOnce = true
            this.setStatus('connecting', why)
            return this.retryLater(0, 'within')
          }
          this.setStatus('refused', named ?? `${why}. If its token was rotated, restart \`${this.serveCommand}\` there`)
          this.retryLater()
        },
      },
    )
    this.socket = client
    client.connect()
  }

  private async readLists(client: RemoteClient): Promise<void> {
    clearTimeout(this.deleteRetryTimer)
    do {
      await this.pendingDeletes.apply((method, params) => client.call(method, params), () => client.connected)
      await this.sessionMarks.apply((method, params) => client.call(method, params), () => client.connected)
      try {
        await Promise.all(
          (['sessions', 'projects'] as const).map((kind) => this.mirror.askList(kind, () => client.call(kind === 'sessions' ? 'sessions.list' : 'projects.list', {}))),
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
    if (h.build && !this.steps.admits({ version: h.build.version, protocolVersion: h.build.protocolVersion, oldest: h.build.oldest, dev: h.build.commit === 'dev' })) return
    await this.readLists(client)
    if (this.socket !== client || !client.connected) return
    clearTimeout(this.stableTimer)
    this.stableTimer = setTimeout(() => {
      if (this.socket !== client || !client.connected) return
      this.attempt = 0
      this.steps.stayedUp()
    }, this.deps.stableMs ?? STABLE_MS)
    this.stableTimer.unref?.()
    this.refusedOnce = false
    const elevated = h.elevated ?? null
    if (elevated && !this.elevated) this.deps.log?.(`[links] ${this.name}: its host runs with administrator rights, and so does every agent it starts`)
    this.elevated = elevated
    const logon = h.logon ?? null
    if (logon === 'network' && this.logon !== 'network') {
      this.deps.log?.(`[links] ${this.name}: its host runs in a network logon (started over ssh), so Git there cannot use a sign-in saved in Windows`)
    }
    this.logon = logon
    this.handover = h.handover ?? null
    this.updateContinued = h.updateContinued ? new Map(h.updateContinued.map((c) => [c.sessionId, c.at])) : null
    this.takes = h.takes ?? []
    this.steps.hello()
    this.seen()
    this.setStatus('connected', null)
    this.steps.linkUp(client)
    this.deps.broadcast({ type: 'machine_resync', machineId: this.id })
    this.steps.connected()
  }

  private onEvent(raw: unknown): void {
    if (!isObj(raw)) return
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
    if (this.holding) return
    this.setStatus('unreachable', `The connection to ${this.name} ended (${reason}); ${this.nextStep()}`)
    this.retryLater()
  }

  private nextStep(): string {
    return this.autoReconnect ? KEEPS_TRYING : WAITS_FOR_PERSON
  }

  private seen(): void {
    this.lastConnectedAt = Date.now()
    this.deps.registry.setLastConnected?.(this.id, this.lastConnectedAt)
  }

  private clearRetry(): void {
    clearTimeout(this.retryTimer)
    this.nextAttemptAt = null
  }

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
      this.quietRetry = mode === 'backoff' && !this.opening
      this.nextAttemptAt = null
      void this.open()
    }, delay)
    this.retryTimer.unref?.()
    if (this.status === 'away') this.deps.broadcast({ type: 'machine_status', machine: this.steps.info() })
  }

  private setStatus(status: MachineStatus, error: string | null): void {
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
