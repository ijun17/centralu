import { randomBytes } from 'node:crypto'
import { errorMessage, storeWorkWords, type HubSettingsStamp, type MachineInfo, type MachineOperation, type MachineSide, type MachineVersions, type StoreWork } from '@cc/protocol'
import { asObj, isObj } from '../kernel/json-value.js'
import { credentialCheck, verifierOf } from '../lifecycle/serve-credentials.js'
import { durationText, timeOfDay } from '../timing.js'
import type { HubSettings } from '../preferences/port.js'
import { nodeFloor, type RemoteRuntime } from './install.js'
import type { LinkDeps, MachineRecord } from '../links/link-deps.js'
import { LinkedMachineConnection, WAITS_FOR_PERSON } from '../links/linked-machine-connection.js'
import type { PendingProjectDeletes } from '../links/pending-project-deletes.js'
import type { PendingSessionMarks } from '../links/pending-session-marks.js'
import type { Qualifier } from '../links/qualifier.js'
import type { RoutedMachine } from '../links/router.js'
import { ownHubLabel } from '../links/machine-ids.js'
import { belowFloor, NodeTooOld } from '../links/node-floor.js'
import type { RegistryOptions } from '../links/registry.js'
import type { RemoteClient, RemoteRefusal } from '../links/remote-client.js'
import { CREDENTIAL_FILE_UNREADABLE } from '../transport/host-proof.js'
import { credentialsOf, HostWorksOnStore, shimNames, StartedNotServing, SwitchUnderWay, thisHubName, type ConnectionLine, type Endpoint, type HostStart, type RemoteAutostart, type RemoteCredential, type RemoteInstall, type Tunnel } from '../links/tunnel.js'
import { readSwitchStatus, switchResult, type SwitchState } from './update.js'
import { acceptanceKey, compareVersions, mayConnect } from '../links/versions.js'
import { DAY_MS } from '../kernel/time-constants.js'

function installOf(i: RemoteInstall | undefined): MachineInfo['install'] {
  return i ? { managed: i.managed, current: i.current, previous: i.previous } : null
}

function autostartOf(a: RemoteAutostart | undefined): MachineInfo['autostart'] {
  return a ? { on: a.on, how: a.how, linger: a.linger } : null
}

const RESTARTS = { max: 3, windowMs: 10 * 60_000 }
const STORE_WORK_ASK_MS = 5_000
const CREDENTIALS_MS = 30_000
const OTHER_CREDENTIALS_SHOWN = 32
const REVOKED_KEPT_MS = 60 * DAY_MS

const withoutGone = ({ gone: _gone, ...c }: RemoteCredential): RemoteCredential => c
const REPORTED_USED_KEPT = 64
const OFFER_WAIT_MS = 10_000

export type MachineDeps = LinkDeps & {
  hub: MachineSide
  mailSwitch: { rollbackCrossesMailSwitch(current: string, previous: string): boolean; mailSwitchRollbackText(machine: string, previous: string, current: string): string }
  hubMail?: boolean
  hubApps?: boolean
  onOfferAnswered?: (machineId: string) => void
  hubSettings?: () => { patch: HubSettings; stamp: HubSettingsStamp }
  autoUpdate?: () => boolean
  followRetryMs?: number
  activityPollMs?: number
  hubAutoReadMs?: number
  offerWaitMs?: number
  versionsRetryMs?: number
  credentialsMs?: number
  restarts?: { max: number; windowMs: number }
  installer?: LinkInstaller
  switchPollMs?: number
  switchFollowMs?: number
  ssh?: { ssh?: string; configFile?: string; home?: string; env?: NodeJS.ProcessEnv }
}

export type LinkInstaller = {
  runtime: () => RemoteRuntime
  script: () => string
  registry?: RegistryOptions
  nodeDist?: string
}

export abstract class LinkedMachineLife implements RoutedMachine {
  readonly link: LinkedMachineConnection
  private acceptedVersions: string | null
  protected versions: MachineVersions | null = null
  protected hostStarted: (HostStart & { at: number }) | null = null
  private ownCredentialTaken = false
  protected revokedHere = new Set<string>()
  private revokedAt = new Map<string, number>()
  private credentials: RemoteCredential[] | null = null
  private pairedHere = new Map<string, string | null>()
  private usedUnderHubLabels: RemoteCredential[] = []
  private reportedUsed: { key: string; seq: number; settled: boolean; answered: boolean; credential: RemoteCredential }[] = []
  private reportSeq = 0
  private reportRead: Promise<void> | null = null
  private reportReadAgain = false
  private fileUnreadable = false
  protected readCredentials: (() => Promise<void>) | null = null
  private credentialsTimer: ReturnType<typeof setInterval> | undefined
  private autoStarts: number[] = []
  private restartsSpent = false
  private heldBack: string | null = null
  private lastStartFailure: string | null = null
  private startAsked = false
  protected operation: MachineOperation | null = null
  protected installed: MachineInfo['install'] = null
  protected bootStart: MachineInfo['autostart'] = null
  protected switched: { note: string } | null = null
  protected switchTried = false
  protected switchFailure: string | null = null
  private switchSaid = false
  protected switchUnread = true
  private switchWatched: string | null = null
  protected switchNote: string | null = null
  private floorUnreadable = false

  constructor(
    { acceptedVersions, ...record }: MachineRecord,
    protected readonly tunnel: Tunnel,
    protected readonly deps: MachineDeps,
  ) {
    this.link = new LinkedMachineConnection(record, tunnel, deps, {
      info: () => this.info(),
      inOperation: () => this.inOperation(),
      stoppedThere: () => this.stoppedThere(),
      hostThere: (endpoint, readsOnly) => this.hostThere(endpoint, readsOnly),
      opensWith: (endpoint) => this.opensWith(endpoint),
      admits: (remote) => this.admits(remote),
      notReached: () => this.notReached(),
      refusedHere: (refusal, client) => this.refusedHere(refusal, client),
      hello: () => this.hello(),
      stayedUp: () => this.stayedUp(),
      linkUp: (client) => this.linkUp(client),
      connected: () => this.connectedNow(),
      heard: (raw) => this.heard(raw),
    })
    this.acceptedVersions = acceptedVersions
    for (const [credential, at] of Object.entries(record.revoked ?? {})) {
      if (Date.now() - at >= REVOKED_KEPT_MS) continue
      this.revokedAt.set(credential, at)
      this.revokedHere.add(credential)
    }
  }

  get id(): string {
    return this.link.id
  }
  get name(): string {
    return this.link.name
  }
  get q(): Qualifier {
    return this.link.q
  }
  get pendingDeletes(): PendingProjectDeletes {
    return this.link.pendingDeletes
  }
  get sessionMarks(): PendingSessionMarks {
    return this.link.sessionMarks
  }
  get reachable(): boolean {
    return this.link.reachable
  }
  get waitsForPerson(): boolean {
    return this.link.waitsForPerson
  }
  get attemptUnderWay(): boolean {
    return this.link.attemptUnderWay
  }
  get callWindowMs(): number {
    return this.link.calls.callWindowMs
  }
  get whyDown(): string | null {
    return this.link.calls.whyDown
  }
  call(method: string, params: unknown, timeoutMs?: number, signal?: AbortSignal): Promise<unknown> {
    return this.link.call(method, params, timeoutMs, signal)
  }
  lastKnown(kind: 'sessions' | 'projects'): unknown[] | null {
    return this.link.mirror.lastKnown(kind)
  }
  askList(kind: 'sessions' | 'projects', ask: () => Promise<unknown>): Promise<unknown> {
    return this.link.mirror.askList(kind, ask)
  }
  hides(session: unknown): boolean {
    return this.link.mirror.hides(session)
  }
  unshown(sessionId: string): unknown {
    return this.link.mirror.unshown(sessionId)
  }
  allUnshown(): unknown[] {
    return this.link.mirror.allUnshown()
  }
  settled(): Promise<void> {
    return this.link.calls.settled()
  }
  reachForCall(): Promise<void> {
    return this.link.calls.reachForCall()
  }
  continuesCutTurns(): boolean {
    return this.link.continuesCutTurns()
  }

  start(): void {
    this.link.start()
  }
  setAutoReconnect(on: boolean): void {
    this.link.setAutoReconnect(on)
  }
  openForOperation(): void {
    this.link.openForOperation()
  }
  async stop(): Promise<void> {
    await this.link.stop()
  }

  protected inOperation(): boolean {
    return this.link.held
  }

  protected notStarted(why: string): void {
    this.link.cannotStart(`Centralu could not be started on ${this.name}: ${why}`)
  }

  protected connectedNow(): void {}

  protected heldNow(): void {}

  get startHeldBack(): string | null {
    return this.heldBack
  }

  info(): MachineInfo {
    return {
      ...this.link.linkInfo(),
      versions: this.versions,
      hostStarted: this.hostStarted,
      install: this.installed,
      operation: this.operation,
      autostart: this.bootStart,
      switchNote: this.switchNote,
      trashesFolders: this.trashesFolders,
      ...this.otherCredentials(),
    }
  }

  private otherCredentials(): Pick<MachineInfo, 'otherCredentials' | 'otherCredentialsMore' | 'ownCredentialGone' | 'credentialFileUnreadable'> {
    const line = this.link.endpoint?.line
    const all = this.credentials ?? line?.others ?? null
    const credentialFileUnreadable = this.fileUnreadable
    const connected = this.link.status === 'connected'
    const told = this.reportedUsed.filter((r) => (r.settled || !connected) && !this.revokedHere.has(r.credential.id)).map((r) => (r.answered ? r.credential : withoutGone(r.credential)))
    if (!connected || !line || !all) {
      const gone = told.slice(0, OTHER_CREDENTIALS_SHOWN).map(({ check: _check, own: _own, ...c }) => ({ ...c, hubsName: !!line?.pairedAs && c.label === line.pairedAs }))
      return { otherCredentials: gone.length ? gone : null, otherCredentialsMore: 0, ownCredentialGone: this.ownCredentialTaken, credentialFileUnreadable }
    }
    const named = new Set(all.filter((c) => c.own !== true).map((c) => c.id))
    const others = [...all, ...this.notPairedHere(line, all), ...told.filter((c) => !named.has(c.id))].filter((c) => !this.isCurrent(c, line) && !this.revokedHere.has(c.id))
    const shown = others.slice(0, OTHER_CREDENTIALS_SHOWN).map(({ check: _check, own: _own, ...c }) => ({ ...c, hubsName: !!line.pairedAs && c.label === line.pairedAs }))
    const ownGone = this.credentials !== null && !!line.credential && !this.credentials.some((c) => this.isCurrent(c, line) && !c.gone)
    const more = others.slice(OTHER_CREDENTIALS_SHOWN).filter((c) => !c.gone).length
    return { otherCredentials: shown, otherCredentialsMore: more, ownCredentialGone: ownGone || this.ownCredentialTaken, credentialFileUnreadable }
  }

  protected rememberRevoked(id: string): void {
    this.revokedAt.set(id, Date.now())
    for (const [credential, at] of this.revokedAt) if (Date.now() - at >= REVOKED_KEPT_MS) this.revokedAt.delete(credential)
    this.deps.registry.setRevoked?.(this.id, Object.fromEntries(this.revokedAt))
  }

  private forgetRevoked(known: ReadonlySet<unknown>, listed: readonly RemoteCredential[], readStartedAt: number): void {
    let changed = false
    for (const [credential, at] of this.revokedAt) {
      if (at >= readStartedAt || known.has(credential) || listed.some((c) => c.id === credential) || this.link.endpoint?.line.others?.some((c) => c.id === credential)) continue
      this.revokedAt.delete(credential)
      this.revokedHere.delete(credential)
      changed = true
    }
    if (changed) this.deps.registry.setRevoked?.(this.id, Object.fromEntries(this.revokedAt))
  }

  private keyOf(c: RemoteCredential): string {
    return `${c.id}:${c.check ?? ''}`
  }

  private isPairedHere(c: RemoteCredential): boolean {
    if (!this.pairedHere.has(c.id)) return false
    return c.own ?? true
  }

  private isCurrent(c: RemoteCredential, line: ConnectionLine): boolean {
    return !!line.credential && c.id === line.credential && this.isPairedHere(c)
  }

  private ownOf(list: RemoteCredential[] | null, nonce: string): RemoteCredential[] | null {
    return (
      list?.map((c) => {
        const verifier = this.pairedHere.get(c.id)
        return c.check === undefined || !verifier ? c : { ...c, own: c.check === credentialCheck(verifier, nonce) }
      }) ?? null
    )
  }

  private notPairedHere(line: ConnectionLine, listed: readonly RemoteCredential[]): RemoteCredential[] {
    if (!line.pairedAs) return []
    const first = this.usedUnderHubLabels.findIndex((u) => this.isPairedHere(u))
    if (first < 0) return []
    const named = new Set(listed.map((c) => this.keyOf(c)))
    return this.usedUnderHubLabels
      .slice(first)
      .filter((u) => u.label === line.pairedAs && !this.isPairedHere(u) && !named.has(this.keyOf(u)))
      .map((u) => ({ id: u.id, label: u.label, created: u.created, replaced: false, gone: true, ...(u.check ? { check: u.check } : {}), ...(u.own !== undefined ? { own: u.own } : {}) }))
  }

  private credentialUsed(raw: unknown): void {
    const o = asObj(raw)
    const nonce = typeof o.nonce === 'string' && o.nonce.length >= 8 && o.nonce.length <= 64 ? o.nonce : null
    const check = typeof o.check === 'string' && o.check.length <= 64 ? o.check : null
    const c = credentialsOf([{ ...o, gone: true }])?.[0]
    if (!c || !nonce || !check || this.link.stopped) return
    const mine = this.pairedHere.get(c.id)
    if (mine && check === credentialCheck(mine, nonce)) return
    if (this.revokedHere.has(c.id)) return
    const key = `${c.id}:${nonce}`
    if (this.reportedUsed.some((r) => r.key === key)) return
    const seq = ++this.reportSeq
    this.reportedUsed = [...this.reportedUsed, { key, seq, settled: false, answered: false, credential: { id: c.id, label: c.label, created: c.created, replaced: c.replaced, gone: true, own: false } }].slice(-REPORTED_USED_KEPT)
    const read = this.readCredentials
    const settle = () => {
      const entry = this.reportedUsed.find((r) => r.seq === seq)
      if (!entry) return
      entry.settled = true
      this.deps.broadcast({ type: 'machine_status', machine: this.info() })
    }
    if (!read) return settle()
    void this.readForReported(read).then(settle, settle)
  }

  private readForReported(read: () => Promise<void>): Promise<void> {
    if (this.reportRead) {
      this.reportReadAgain = true
      return this.reportRead
    }
    const run = async () => {
      do {
        this.reportReadAgain = false
        await read()
      } while (this.reportReadAgain)
    }
    const p = run().finally(() => {
      this.reportRead = null
    })
    this.reportRead = p
    return p
  }

  private watchCredentials(client: RemoteClient): void {
    clearInterval(this.credentialsTimer)
    this.credentials = null
    this.fileUnreadable = false
    const stop = () => {
      clearInterval(this.credentialsTimer)
      if (this.readCredentials === read) this.readCredentials = null
    }
    const read = async (): Promise<void> => {
      if (this.link.client !== client || !client.connected) return stop()
      const startedAt = Date.now()
      const told = this.reportSeq
      try {
        const nonce = randomBytes(16).toString('base64url')
        const r = asObj(await client.call('host.credentials', { nonce }))
        if (this.link.client !== client) return
        const listed = this.ownOf(credentialsOf(r.credentials), nonce)
        const unreadable = typeof r.unreadable === 'string'
        if (listed === null && !unreadable) {
          if (this.fileUnreadable) {
            this.fileUnreadable = false
            this.deps.broadcast({ type: 'machine_status', machine: this.info() })
          }
          return stop()
        }
        const before = JSON.stringify(this.otherCredentials())
        if (listed) {
          const known = new Set(Array.isArray(r.usedIds) ? r.usedIds : [])
          this.reportedUsed = this.reportedUsed.filter((u) => u.seq > told || !known.has(u.credential.id))
          this.forgetRevoked(known, listed, startedAt)
          for (const u of this.reportedUsed) if (u.seq <= told) u.answered = true
        }
        if (listed) this.credentials = listed
        this.fileUnreadable = unreadable
        this.usedUnderHubLabels = this.ownOf(credentialsOf(r.usedUnderHubLabels), nonce) ?? []
        if (JSON.stringify(this.otherCredentials()) !== before) this.deps.broadcast({ type: 'machine_status', machine: this.info() })
      } catch (err) {
        this.deps.log?.(`[links] ${this.name}: could not read its full credentials: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
    this.readCredentials = read
    void read()
    this.credentialsTimer = setInterval(() => void read(), this.deps.credentialsMs ?? CREDENTIALS_MS)
    this.credentialsTimer.unref?.()
  }

  protected offerAsks(client: RemoteClient): Promise<void> {
    const offered = this.offerOnce(client)
    if (this.link.client === client) {
      this.offering = offered
      this.offerWait = null
    }
    return offered
  }

  private async offerOnce(client: RemoteClient): Promise<void> {
    const self = this.deps.hubSelf?.()
    const label = ownHubLabel(this.deps)
    if (!self || !label) return
    if (this.link.client === client) this.mailBack = undefined
    try {
      const answer = await client.call('host.hubOffer', { hub: { ...self, label }, ...(this.deps.hubMail ? { mail: true, mailKinds: true, you: this.id } : {}), ...(this.deps.hubApps ? { apps: true } : {}) })
      if (this.link.client === client) this.mailBack = isObj(answer) && answer.mail === true
      if (this.link.client === client) this.kindsBack = isObj(answer) && answer.mailKinds === true
      if (this.link.client === client) this.appsBack = isObj(answer) && answer.apps === true
      if (this.link.client === client) this.trashBack(isObj(answer) && answer.trash === true)
      this.link.mailTermsAnswered(client, { hub: self.id, own: isObj(answer) && typeof answer.host === 'string' ? answer.host : null, computer: () => this.name })
    } catch {
      if (this.link.client === client) this.appsBack = false
      if (this.link.client === client) this.trashBack(false)
      if (this.link.client === client) this.mailBack = false
      if (this.link.client === client) this.kindsBack = false
    }
    if (this.link.client !== client) return
    this.deps.onOfferAnswered?.(this.id)
  }

  async offerHubSettings(client: RemoteClient | null = this.link.client): Promise<void> {
    const offer = this.deps.hubSettings?.()
    if (!offer || !client?.connected) return
    try {
      await client.call('prefs.set', offer)
    } catch (err) {
      this.deps.log?.(`[links] ${this.name}: could not tell it this hub's agent settings (${errorMessage(err)}); it is told again at the next connect`)
    }
  }

  async withdrawOffer(): Promise<void> {
    const self = this.deps.hubSelf?.()
    const client = this.link.client
    if (!self || !client || !this.reachable || (!this.deps.hubMail && !this.deps.hubApps)) return
    await client.call('host.hubOffer', { hub: self }).catch(() => {})
  }

  private offering: Promise<void> = Promise.resolve()
  private offerWait: Promise<void> | null = null

  offerAnswered(): Promise<void> {
    if (this.offerWait) return this.offerWait
    let timer: ReturnType<typeof setTimeout> | undefined
    const bound = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, this.deps.offerWaitMs ?? OFFER_WAIT_MS)
      timer.unref?.()
    })
    this.offerWait = Promise.race([this.offering, bound]).finally(() => clearTimeout(timer))
    return this.offerWait
  }

  private mailBack: boolean | undefined = undefined
  get takesMail(): boolean | undefined {
    return this.mailBack
  }

  private kindsBack = false
  get takesMailKinds(): boolean {
    return this.kindsBack
  }

  private appsBack = false

  get answersApps(): boolean {
    return this.appsBack
  }

  private trashesFolders = false

  private trashBack(can: boolean): void {
    if (this.trashesFolders === can) return
    this.trashesFolders = can
    this.deps.broadcast({ type: 'machine_status', machine: this.info() })
  }

  connect(opts: { start?: boolean; keepBackoff?: boolean } = {}): void {
    if (opts.start !== false) {
      this.startAsked = true
      this.autoStarts = []
      this.restartsSpent = false
    }
    this.link.connect(opts)
  }

  async disconnect(why?: string): Promise<void> {
    this.startAsked = false
    await this.link.disconnect(why)
  }

  acceptVersions(): void {
    if (!this.versions?.compatible) return
    const key = acceptanceKey(this.versions.hub, this.versions.remote)
    this.deps.registry.setAcceptedVersions(this.id, key)
    this.acceptedVersions = key
    this.versions = { ...this.versions, accepted: true }
    this.link.reconnect()
  }

  protected abstract switchNode(problem: NodeTooOld, floor: string | null, nodeThere?: string | null): Promise<boolean>

  private stoppedThere(): string | null {
    return this.startAsked ? null : this.heldBack
  }

  private async hostThere(found: Endpoint, readsOnly: boolean): Promise<Endpoint | 'again' | null> {
    let endpoint = found
    this.installed = installOf(endpoint.line.install)
    this.bootStart = autostartOf(endpoint.line.autostart)
    const managed = !!endpoint.line.install?.current && !this.link.held && this.operation === null
    const last = endpoint.line.install?.lastSwitch
    const news = last === undefined ? this.switchUnread : !!last && (!last.ended || !last.seen)
    const asked = managed && (!endpoint.line.hostRunning || news)
    const read = asked ? await this.switchThere() : null
    if (asked && read !== undefined) this.switchUnread = !!read && !read.outcome
    if (read && !read.outcome && read.by !== thisHubName()) this.switchWatched = read.id
    const sw = read ?? null
    if (this.link.stopped) return null
    if (sw?.outcome && !sw.seen) this.noteSwitch(sw)
    if (endpoint.line.hostRunning) {
      this.startAsked = false
      this.heldBack = null
    }
    if (readsOnly && !endpoint.line.hostRunning) {
      this.link.goneThere(`Centralu is no longer running on ${this.name}; ${WAITS_FOR_PERSON}`)
      return null
    }
    if (!endpoint.line.hostRunning && endpoint.line.starting) {
      if (!this.link.held) this.waitForStoreWork(endpoint.line.starting)
      return null
    }
    const notStarted = endpoint.line.hostRunning || !this.tunnel.startHost ? null : this.startRefusal(endpoint.line)
    if (notStarted) {
      if (this.link.held) return null
      this.heldBack = notStarted
      this.link.heldBack(notStarted)
      return null
    }
    if (!endpoint.line.hostRunning && this.tunnel.startHost) {
      if (this.link.held) return null
      if (sw && !sw.outcome) {
        this.waitForSwitch(sw.by)
        return null
      }
      this.switchSaid = false
      const there = endpoint.line.install
      const floor = this.floor()
      if (floor && there && !there.managed && belowFloor(there.node, floor)) {
        return (await this.switchNode(new NodeTooOld(`Node ${there.node} is below ${floor}`, 'refused', there.node), floor)) ? 'again' : null
      }
      this.link.startingThere()
      this.deps.log?.(`[links] ${this.name}: no Centralu host is running there; starting one (${shimNames(this.link.record.remote).centralu} serve --detach)`)
      let started: HostStart
      try {
        started = await this.tunnel.startHost()
      } catch (err) {
        if (this.link.stopped) return null
        if (err instanceof SwitchUnderWay) {
          this.waitForSwitch(err.by)
          return null
        }
        if (err instanceof HostWorksOnStore) {
          this.waitForStoreWork(err.work)
          return null
        }
        if (err instanceof StartedNotServing || (err instanceof NodeTooOld && err.kind === 'crashed')) this.countStart(err.message)
        if (err instanceof NodeTooOld) {
          return (await this.switchNode(err, this.floor(), endpoint.line.install?.node ?? null)) ? 'again' : null
        }
        this.notStarted(errorMessage(err))
        return null
      }
      if (this.link.stopped) return null
      this.countStart()
      const note = [started.note, this.switched?.note].filter(Boolean).join(' ') || null
      this.hostStarted = { ...started, note, at: Date.now() }
      this.deps.log?.(
        started.how === 'detached'
          ? `[links] ${this.name}: started its host; it keeps running after this link ends`
          : `[links] ${this.name}: its host runs only while this link is up: ${started.note ?? 'it cannot be started in the background there'}`,
      )
      const again = await this.link.reopenToStarted()
      if (!again) return null
      endpoint = again
      this.installed = installOf(endpoint.line.install)
      this.bootStart = autostartOf(endpoint.line.autostart)
    }
    return endpoint
  }

  private opensWith(endpoint: Endpoint): void {
    if (endpoint.line.credential) this.pairedHere.set(endpoint.line.credential, endpoint.token ? verifierOf(endpoint.token) : null)
  }

  private admits(remote: Omit<MachineSide, 'version'> & { version?: string }): boolean {
    return mayConnect(this.check({ ...remote, version: remote.version ?? this.versions?.remote.version ?? 'unknown' }))
  }

  private notReached(): void {
    this.startAsked = false
  }

  private refusedHere({ reason }: RemoteRefusal & { code: 4001 }, client: RemoteClient): string | null {
    if (reason === 'credential withdrawn') {
      if (client.credential !== undefined && client.credential === this.link.endpoint?.line.credential) {
        this.ownCredentialTaken = true
        this.deps.log?.(`[links] ${this.name}: its host closed the link, this computer's credential there was withdrawn; pairing again`)
      }
      return `${this.name} withdrew this computer's credential there`
    }
    if (reason !== CREDENTIAL_FILE_UNREADABLE) return null
    this.fileUnreadable = true
    return `${this.name} cannot read its credential file`
  }

  private hello(): void {
    this.startAsked = false
    this.heldBack = null
    this.switched = null
    this.switchTried = false
    this.switchFailure = null
  }

  private stayedUp(): void {
    this.restartsSpent = false
  }

  private linkUp(client: RemoteClient): void {
    void this.offerAsks(client)
    void this.offerHubSettings(client)
    this.watchCredentials(client)
  }

  private heard(raw: Record<string, unknown>): boolean {
    if (raw.type !== 'host_credential_used') return false
    this.credentialUsed(raw.credential)
    return true
  }

  private check(remote: MachineSide): MachineVersions {
    const pending = compareVersions(this.deps.hub, remote, false)
    const accepted = this.acceptedVersions === acceptanceKey(pending.hub, pending.remote)
    const v = compareVersions(this.deps.hub, remote, accepted)
    this.versions = v
    if (!mayConnect(v)) {
      const which = v.older === 'hub' ? 'this computer' : v.older === 'remote' ? this.name : null
      this.link.holdAtVersions(
        `${this.name} runs Centralu ${v.remote.version} (protocol ${v.remote.protocolVersion}); this computer runs ${v.hub.version} (protocol ${v.hub.protocolVersion}). Update ${which ?? 'one side'} to connect`,
        this.deps.versionsRetryMs ?? 60_000,
      )
      this.heldNow()
    }
    return v
  }

  private countStart(failed: string | null = null): void {
    this.startAsked = false
    this.heldBack = null
    this.autoStarts.push(Date.now())
    this.lastStartFailure = failed
  }

  private startRefusal(line: ConnectionLine): string | null {
    if (this.startAsked) return null
    if (line.stopped) {
      const how = line.stopped.by === 'quit' ? 'by quitting Centralu there' : 'with `centralu serve --stop`'
      return `Centralu was stopped on ${this.name} ${how}, so this computer does not start it by itself. Start starts it there`
    }
    const { max, windowMs } = this.deps.restarts ?? RESTARTS
    const now = Date.now()
    this.autoStarts = this.autoStarts.filter((t) => now - t < windowMs)
    if (this.autoStarts.length >= max) this.restartsSpent = true
    if (!this.restartsSpent) return null
    return (
      `The Centralu hosts this computer started on ${this.name} did not stay up (${max} starts within ${durationText(windowMs)}), ` +
      'so it starts no more by itself; serve.log and host.log in its data folder there say why' +
      (this.lastStartFailure ? ` (the last start: ${this.lastStartFailure})` : '') +
      '. Start tries again'
    )
  }

  private async switchThere(): Promise<SwitchState | null | undefined> {
    const exec = this.tunnel.exec?.bind(this.tunnel)
    if (!exec) return null
    try {
      return await readSwitchStatus({ exec, spec: this.link.record.remote })
    } catch {
      return undefined
    }
  }

  private waitForSwitch(by: string): void {
    if (!this.switchSaid) this.deps.log?.(`[links] ${this.name}: ${by} is switching the Centralu version there; this link starts no host until it is done`)
    this.switchSaid = true
    this.link.waitThere('updating', null, `${by} is switching the Centralu version on ${this.name}; ${WAITS_FOR_PERSON}`, this.deps.retryMs?.[0] ?? 2_000)
  }

  private waitForStoreWork(work: StoreWork | null): void {
    const doing = work ? `is ${storeWorkWords(work)} (since ${timeOfDay(work.since)})` : 'is working on its data'
    this.link.waitThere('starting', `Centralu on ${this.name} ${doing}; it connects when that is done`, `Centralu on ${this.name} ${doing}; ${WAITS_FOR_PERSON}`, this.deps.retryMs?.[0] ?? STORE_WORK_ASK_MS)
  }

  private noteSwitch(s: SwitchState): void {
    if (s.outcome === 'done') {
      if (s.id !== this.switchWatched) this.switchNote = `${this.name} was updated to Centralu ${s.to.version} while this computer was away`
    } else {
      try {
        switchResult(s, this.name)
      } catch (err) {
        this.switchNote = errorMessage(err)
      }
    }
    const exec = this.tunnel.exec?.bind(this.tunnel)
    if (exec) void readSwitchStatus({ exec, spec: this.link.record.remote }, s.id).catch(() => undefined)
  }

  private floor(): string | null {
    try {
      return nodeFloor()
    } catch (err) {
      if (!this.floorUnreadable) this.deps.log?.(`[links] ${this.name}: the Node floor could not be read, so no machine is checked against it: ${errorMessage(err)}`)
      this.floorUnreadable = true
      return null
    }
  }
}
