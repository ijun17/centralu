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
import { credentialsOf, HostWorksOnStore, shimNames, StartedNotServing, SwitchUnderWay, thisHubName, type ConnectionLine, type Endpoint, type HostStart, type RemoteAutostart, type RemoteCredential, type RemoteInstall, type Tunnel } from '../links/tunnel.js'
import { readSwitchStatus, switchResult, type SwitchState } from './update.js'
import { acceptanceKey, compareVersions, mayConnect } from '../links/versions.js'
import { DAY_MS } from '../kernel/time-constants.js'

/**
 * A linked machine's life over its link (linked-machine-connection.ts), which knows no machine: its credentials there, starting a host
 * there, this hub's offer, the switches of version there and the version gate. It makes the link and drives it, and the link tells it
 * of its steps (`LinkSteps`). `LinkedMachine` (linked-machine-ops.ts) extends this
 */

/** The connection line's `install`, as the row shows it; null when the remote did not say */
function installOf(i: RemoteInstall | undefined): MachineInfo['install'] {
  return i ? { managed: i.managed, current: i.current, previous: i.previous } : null
}

/** The connection line's `autostart`, as the row shows it; null when the remote did not say */
function autostartOf(a: RemoteAutostart | undefined): MachineInfo['autostart'] {
  return a ? { on: a.on, how: a.how, linger: a.linger } : null
}

/**
 * At most this many hosts started there by the link alone within `windowMs` (#1143); past it the row says `stopped`
 * and why, and the link starts no more until the person's Start. Three: serve.log keeps three earlier starts'
 * logs (serve-files.mjs `SERVE_LOGS_KEPT`), so the first failure's is still there to read
 */
const RESTARTS = { max: 3, windowMs: 10 * 60_000 }
/** How often a link asks again while the host there works on its store: a copy of a large store takes minutes */
const STORE_WORK_ASK_MS = 5_000
/** How often a connected link reads the machine's full credentials (`host.credentials`, #1405) */
const CREDENTIALS_MS = 30_000
/** How many of a machine's other full credentials its row lists; the rest are counted (`otherCredentialsMore`) */
const OTHER_CREDENTIALS_SHOWN = 32
/**
 * The longest a withdrawal from the row is remembered (#1712). It is forgotten sooner: once a read of the machine answers
 * that its host keeps no record of the credential any more (`usedIds`), which it does a week (`WITHDRAWN_KEPT_MS`) after
 * it first found the credential withdrawn, and that is the first report after the withdrawal, which may be long after
 * the person's act when no hub reads. This is for a host never read again, so that a withdrawal is not kept for good
 */
const REVOKED_KEPT_MS = 60 * DAY_MS

/** A credential as the row shows one that is held: without the mark of one withdrawn */
const withoutGone = ({ gone: _gone, ...c }: RemoteCredential): RemoteCredential => c
/** How many credentials the host told this hub of (`host_credential_used`) it keeps until a read answers for them (#1712) */
const REPORTED_USED_KEPT = 64
/**
 * How long a call that needs a machine which just connected waits for its answer to this hub's offer (`offerAnswered`): the answer says
 * whether it takes mail and apps from this hub and how its mail names its sessions, and comes in a round trip on a link that is up
 */
const OFFER_WAIT_MS = 10_000

/** What the linked machines take beyond their links (`LinkDeps`): the link takes none of them */
export type MachineDeps = LinkDeps & {
  hub: MachineSide
  /** Mail's rule that a rollback does not go back across the release its tables changed in (docs/plans/mailbox.md D28), and its refusal: the links know no mail */
  mailSwitch: { rollbackCrossesMailSwitch(current: string, previous: string): boolean; mailSwitchRollbackText(machine: string, previous: string, current: string): string }
  /** The reverse direction (#550): this hub's id and name, offered to every machine (`host.hubOffer`). Without them no machine is offered anything and its calls are dropped */
  hubSelf?: () => { id: string; name: string }
  /** Whether `reverse` takes mail from sessions this hub started on a machine (`hub.mail`, #2067); said to every machine in the offer */
  hubMail?: boolean
  /** Whether `reverse` answers `hub.apps` and `hub.appCall` (#1938, docs/plans/remote-hub.md §13.6); said in the offer so a machine never calls an older hub, which would leave the call unanswered */
  hubApps?: boolean
  /** A machine answered this hub's offer, whatever it said: mail that crossed while the link was down is told now, and mail owed to it is passed on or settled (`MailAcross.changed`) */
  onOfferAnswered?: (machineId: string) => void
  /** The settings this hub governs on its machines (`HUB_SETTINGS`) with their stamp (`hubOffer`), told to every machine at connect and on change */
  hubSettings?: () => { patch: HubSettings; stamp: HubSettingsStamp }
  /** Whether this hub's "Automatic updates" are on (`updates.autoApply`) and it may start work now (it is not handing over to another build): then a machine on an older release follows this hub's version itself (#1508, `LinkedMachine.followsHub`); without it every `machines.update` asks */
  autoUpdate?: () => boolean
  /** For tests: how long after a failed update of its own the hub tries once more (10 minutes when absent, #1508) */
  followRetryMs?: number
  /** For tests: how often an update that waits for the sessions there reads what is running (15 s when absent, #1399) */
  activityPollMs?: number
  /** For tests: how long the machine's "Allow auto from a linked computer" may take to read before the row says it did not answer (15 s when absent; the set is not bound) */
  hubAutoReadMs?: number
  /** For tests: how long a call waits for a machine's answer to this connection's offer before it reads it as still connecting (10 s when absent, #1948 step 6) */
  offerWaitMs?: number
  /** For tests: how long a link held at `versions_differ` waits before it looks at the versions again (60 s when absent) */
  versionsRetryMs?: number
  /** How often a connected link reads the machine's full credentials (`host.credentials`, #1405); 30 s */
  credentialsMs?: number
  /** For tests: at most `max` hosts the link starts by itself within `windowMs` (3 in 10 minutes when absent, #1143) */
  restarts?: { max: number; windowMs: number }
  /** What `machines.install` sends (install.ts). Without it this hub installs nothing */
  installer?: LinkInstaller
  /** For tests: how often an update's switch there is read (update.ts `HostControl.pollMs`; 2 s) */
  switchPollMs?: number
  /** For tests: how long it is followed before the update says it could not be (`HostControl.followMs`; 15 minutes) */
  switchFollowMs?: number
  /** For tests: the ssh binary, config file and home folder `machines.sshHosts` and `machines.probe` use in place of the person's own */
  ssh?: { ssh?: string; configFile?: string; home?: string; env?: NodeJS.ProcessEnv }
}

export type LinkInstaller = {
  /** The pinned Node (`remote-runtime.json`) */
  runtime: () => RemoteRuntime
  /** `remote-install.mjs`'s text */
  script: () => string
  registry?: RegistryOptions
  nodeDist?: string
}

export abstract class LinkedMachineLife implements RoutedMachine {
  /** The link this life drives */
  readonly link: LinkedMachineConnection
  /** The version pair the person accepted (`acceptVersions`), as the registry keeps it */
  private acceptedVersions: string | null
  protected versions: MachineVersions | null = null
  /** The host this link started there, if it did (owner decision 7, plan §10.9) */
  protected hostStarted: (HostStart & { at: number }) | null = null
  /**
   * The machine's host closed this hub's link because the credential it was paired with is gone there (#1405:
   * 4001 "credential withdrawn"), while it was still this hub's latest: something paired under its label or withdrew
   * it. Kept for as long as this hub runs, since the link pairs again at once and the poll would not see it
   */
  private ownCredentialTaken = false
  /**
   * The full credentials this hub withdrew on the machine (#1405): never listed again, whatever a line read before said.
   * Kept in the registry (#1712) until a read of the machine answers that its host holds no record of the credential
   * (`forgetRevoked`), and for `REVOKED_KEPT_MS` at most, so a hub that starts again does not list them as used and
   * withdrawn again: the machine's host keeps its record of a withdrawn credential for a week from its first report after
   */
  protected revokedHere = new Set<string>()
  private revokedAt = new Map<string, number>()
  /**
   * The machine's full credentials as this link last read them through `host.credentials` (#1405), the hub's own among
   * them; null until read, and on a machine that does not answer it (the connection line's `others` stand then)
   */
  private credentials: RemoteCredential[] | null = null
  /**
   * The ids of every credential this hub paired on the machine while it runs (#1405), and the ids the machine's
   * host says were used there under a hub's label (`host.credentials` `usedUnderHubLabels`): one under this hub's label
   * that this hub did not pair is something else's, shown as used and gone though its pairer re-paired after it
   */
  private pairedHere = new Map<string, string | null>()
  private usedUnderHubLabels: RemoteCredential[] = []
  /**
   * Full credentials the machine's host told this hub, over this link, were just used there (#1712,
   * `host_credential_used`), and that no `host.credentials` read has answered for since: shown as used and gone, since
   * a credential used and withdrawn before the next read (or a host stopped right after) is what they are for. A read
   * that succeeds replaces them with the host's own answer, which has them (its record is written before the event is
   * sent). `settled`: the read the event started has ended without an answer, so they may be shown while connected.
   * `answered`: a read that began after the event answered and does not list it, so it is withdrawn (shown "used, then
   * withdrawn"); until one has, nothing says it is not still held, and it is shown as held, as a listed one is
   */
  private reportedUsed: { key: string; seq: number; settled: boolean; answered: boolean; credential: RemoteCredential }[] = []
  private reportSeq = 0
  /** The read under way for what the host told (`readForReported`), and whether another was asked for while it ran */
  private reportRead: Promise<void> | null = null
  private reportReadAgain = false
  /** The machine's host says its serve.json cannot be read (#1405), or closed this link for that */
  private fileUnreadable = false
  /** Reads `credentials` again now, while the link that started it is up (`watchCredentials`) */
  protected readCredentials: (() => Promise<void>) | null = null
  private credentialsTimer: ReturnType<typeof setInterval> | undefined
  /** When the link started a host there by itself, within the last `RESTARTS.windowMs` (#1143) */
  private autoStarts: number[] = []
  /**
   * The link reached `RESTARTS` and starts no host there until the person's Start, or until a host it finds there has
   * stayed up `STABLE_MS` (#1143). Kept, not read off `autoStarts` again: those age out of the window, and a host that
   * kept stopping would be started three more times every ten minutes for good
   */
  private restartsSpent = false
  /**
   * Why the link last declined to start a host there (`startRefusal`), until a host is found running, says hello, or a
   * start goes through (#1143 re-review). Kept across the openings that read the line again and across a machine that
   * cannot be reached meanwhile: the row stays `stopped` through them, and the Assistant's `reconnect_machine` asks
   * with a card whenever this is set, not only when the status happens to say `stopped`
   */
  private heldBack: string | null = null
  /** What the last counted start said when its host never answered; null when it answered */
  private lastStartFailure: string | null = null
  /**
   * The person's Start (`connect`, the row's Connect/Start/Reconnect, or the Assistant's card): the next start
   * there goes ahead even when the person stopped it there or the link stopped starting them. Spent once a start went
   * through or a host is found running; a start that failed keeps it, so it is tried again on the backoff
   */
  private startAsked = false
  /** That operation and its step, for the row (`MachineInfo.operation`) */
  protected operation: MachineOperation | null = null
  /** What the hub installed there, from the last connection line (plan §10.5, S12) */
  protected installed: MachineInfo['install'] = null
  /** Whether it starts its host at boot, from the last connection line or `machines.autostart` (plan §10.4) */
  protected bootStart: MachineInfo['autostart'] = null
  /**
   * The hub switched this machine to its own Node since the link last connected, and says so in `note`
   * (#699). Once: a host that still fails under the Node it installed is reported as it is, not
   * installed over again
   */
  protected switched: { note: string } | null = null
  /**
   * The hub tried to switch this machine to its own Node since the link last connected, whether or not
   * the install worked: a failing install must not run again at every retry (each one is a download,
   * and `operate` resets the backoff)
   */
  protected switchTried = false
  /** Why the install that was tried failed, kept so the retries keep saying it */
  protected switchFailure: string | null = null
  /** The link waits for a switch there and said so once (plan §10.5a) */
  private switchSaid = false
  /**
   * The machine's last switch may have ended without this hub reading how (plan §10.5a), so the next open asks even when
   * a host runs there: at the first open, while a switch there was last seen under way, and after an operation of this
   * hub's that failed (an update it could not follow to its end, #1907). Otherwise a running host is not asked at every open
   */
  protected switchUnread = true
  /** Another hub's switch this hub showed `updating` for: how it ended is no news when it went through */
  private switchWatched: string | null = null
  /** How the machine's last switch ended, said once on its row when this hub did not follow it (plan §10.5a) */
  protected switchNote: string | null = null
  /** The floor could not be read from this host once already; said once in the log */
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
    // What the person withdrew from the row before this run (#1712), while the host there could still hold a record of it
    for (const [credential, at] of Object.entries(record.revoked ?? {})) {
      if (Date.now() - at >= REVOKED_KEPT_MS) continue
      this.revokedAt.set(credential, at)
      this.revokedHere.add(credential)
    }
  }

  // ── What the router and the readers ask of the link (`RoutedMachine`) ──────────────────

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
  observe(kind: 'sessions' | 'projects', list: unknown[]): void {
    this.link.mirror.observe(kind, list)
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

  // ── The link's life, as the registry runs it ───────────────────────────────────────────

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

  /** An install, update or other operation the person started is running: its retries are part of it */
  protected inOperation(): boolean {
    return this.link.held
  }

  /** No host could be started there: the row says why, in the machine's words, and the line is read again on the backoff */
  protected notStarted(why: string): void {
    this.link.cannotStart(`Centralu could not be started on ${this.name}: ${why}`)
  }

  /** The link has just connected, its hello and lists read; `LinkedMachine` looks at the versions then (#1508) */
  protected connectedNow(): void {}

  /** The link has just been held at `versions_differ` (`check`); `LinkedMachine` looks at the versions then (#1143) */
  protected heldNow(): void {}

  /**
   * Why the link starts no host there just now, or null (#1143): the person stopped it there, or the link reached its
   * limit of starts. Kept while the machine cannot be reached, and while the line is read again
   */
  get startHeldBack(): string | null {
    return this.heldBack
  }

  /** The machine's row: the link's part and this life's */
  info(): MachineInfo {
    return {
      ...this.link.linkInfo(),
      versions: this.versions,
      hostStarted: this.hostStarted,
      install: this.installed,
      operation: this.operation,
      autostart: this.bootStart,
      switchNote: this.switchNote,
      ...this.otherCredentials(),
    }
  }

  /**
   * The machine's other full credentials for its row (#1405): as `host.credentials` last said, else as the connection
   * line of this link named them, less this hub's own and any it withdrew since. None while not connected, so a list
   * from an earlier link is not taken for the present one. Each is marked when it carries this hub's own label, and the
   * row says when this hub's own is gone from the list (something paired under its label, or withdrew it)
   */
  private otherCredentials(): Pick<MachineInfo, 'otherCredentials' | 'otherCredentialsMore' | 'ownCredentialGone' | 'credentialFileUnreadable'> {
    const line = this.link.endpoint?.line
    const all = this.credentials ?? line?.others ?? null
    const credentialFileUnreadable = this.fileUnreadable
    const connected = this.link.status === 'connected'
    // Told by the host over this link; shown also while the link is away. Withdrawn once a read has answered and does not list it, held until then (#1712)
    const told = this.reportedUsed.filter((r) => (r.settled || !connected) && !this.revokedHere.has(r.credential.id)).map((r) => (r.answered ? r.credential : withoutGone(r.credential)))
    if (!connected || !line || !all) {
      const gone = told.slice(0, OTHER_CREDENTIALS_SHOWN).map(({ check: _check, own: _own, ...c }) => ({ ...c, hubsName: !!line?.pairedAs && c.label === line.pairedAs }))
      return { otherCredentials: gone.length ? gone : null, otherCredentialsMore: 0, ownCredentialGone: this.ownCredentialTaken, credentialFileUnreadable }
    }
    // Told of and also listed: listed (the list read last may be older than the news). The hub's own entry does not hide another secret's under its id
    const named = new Set(all.filter((c) => c.own !== true).map((c) => c.id))
    const others = [...all, ...this.notPairedHere(line, all), ...told.filter((c) => !named.has(c.id))].filter((c) => !this.isCurrent(c, line) && !this.revokedHere.has(c.id))
    const shown = others.slice(0, OTHER_CREDENTIALS_SHOWN).map(({ check: _check, own: _own, ...c }) => ({ ...c, hubsName: !!line.pairedAs && c.label === line.pairedAs }))
    // One listed as `gone` is no longer held: this hub's own among them is gone too, and none of them counts as more access
    const ownGone = this.credentials !== null && !!line.credential && !this.credentials.some((c) => this.isCurrent(c, line) && !c.gone)
    const more = others.slice(OTHER_CREDENTIALS_SHOWN).filter((c) => !c.gone).length
    return { otherCredentials: shown, otherCredentialsMore: more, ownCredentialGone: ownGone || this.ownCredentialTaken, credentialFileUnreadable }
  }

  /** The person withdrew `id` from the row: kept in the registry, so it is not listed again after this hub restarts (#1712) */
  protected rememberRevoked(id: string): void {
    this.revokedAt.set(id, Date.now())
    for (const [credential, at] of this.revokedAt) if (Date.now() - at >= REVOKED_KEPT_MS) this.revokedAt.delete(credential)
    this.deps.registry.setRevoked?.(this.id, Object.fromEntries(this.revokedAt))
  }

  /**
   * Forgets the withdrawals from the row (#1712) of credentials the machine's host holds no record of any more: it dropped
   * the record a week after it found the credential withdrawn, so it cannot list it as used again. Only from a read that
   * began after the person's act, which says `known` (its `usedIds`) without the id and `listed` without it too
   */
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

  /** An entry's id with its check, for telling two secrets under one id apart (`credentialCheck`) */
  private keyOf(c: RemoteCredential): string {
    return `${c.id}:${c.check ?? ''}`
  }

  /**
   * Whether `c` is a credential this hub paired on the machine in its present run (#1405): its id is one this hub
   * made and, when the host sent a `check` of this read's nonce, the check is of the secret this hub holds under that
   * id. An entry written into serve.json by hand under a reused id, with another secret, is not. A host that sent no
   * check (one from before it) is compared by id alone
   */
  private isPairedHere(c: RemoteCredential): boolean {
    if (!this.pairedHere.has(c.id)) return false
    return c.own ?? true
  }

  /** Whether `c` is the credential this link is open with, by its id and, as far as the host says, its secret */
  private isCurrent(c: RemoteCredential, line: ConnectionLine): boolean {
    return !!line.credential && c.id === line.credential && this.isPairedHere(c)
  }

  /**
   * Marks, in a list the host answered with `nonce`, the entries whose `check` is of the secret this hub holds under
   * their id (`own`). An entry without a check (a host from before it) or a credential this hub holds no secret of is not
   * marked, and is compared by id alone
   */
  private ownOf(list: RemoteCredential[] | null, nonce: string): RemoteCredential[] | null {
    return (
      list?.map((c) => {
        const verifier = this.pairedHere.get(c.id)
        return c.check === undefined || !verifier ? c : { ...c, own: c.check === credentialCheck(verifier, nonce) }
      }) ?? null
    )
  }

  /**
   * The credentials used on the machine under this hub's own label that this hub did not pair (#1405), and that
   * `listed` does not name already, as used and gone. The machine's host leaves out a credential whose label's next one
   * was paired the same way, taking it for its pairer again; under a hub's label only the hub can tell. Counted from the
   * first use there of one this hub paired in its present run, so the credentials of its own earlier runs, which it does
   * not remember, are not taken for another's
   */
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

  /**
   * The machine's host says a full credential said hello there (#1712, `host_credential_used`). Not this hub's own (the
   * host's `check` of the event's nonce is of the secret this hub holds under that id, as `host.credentials`' is), and
   * not one this hub withdrew: kept as used and gone until a read of `host.credentials` answers for it, and that read
   * is started now, not waited for. If the host is stopped before it answers, the use stays on the row. Fire and
   * forget: nothing here is waited on by the host or by anything of this hub's
   */
  private credentialUsed(raw: unknown): void {
    const o = asObj(raw)
    const nonce = typeof o.nonce === 'string' && o.nonce.length >= 8 && o.nonce.length <= 64 ? o.nonce : null
    const check = typeof o.check === 'string' && o.check.length <= 64 ? o.check : null
    const c = credentialsOf([{ ...o, gone: true }])?.[0]
    if (!c || !nonce || !check || this.link.stopped) return
    const mine = this.pairedHere.get(c.id)
    // Past this line it is not the secret this hub holds under that id, so not the credential this link is open with (`own: false`)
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
    // The read answers for this credential, which then leaves `reportedUsed` (`watchCredentials`); one that fails leaves it shown
    void this.readForReported(read).then(settle, settle)
  }

  /**
   * A read that began after the event that asks for it (`credentialUsed`). Events that come while one is under way ask
   * for one more after it, not one each: a burst of first uses costs the machine's host one read in flight and one
   * waiting, and no more
   */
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

  /**
   * Reads the machine's full credentials through `client` now and every `credentialsMs` while it is this link's and
   * connected (#1405, `host.credentials`): a pairing made there while the link is up shows on the row within that, not
   * only at the next link
   */
  private watchCredentials(client: RemoteClient): void {
    clearInterval(this.credentialsTimer)
    this.credentials = null
    // A link that came up paired, so the file was read there: what a closed link said of it is past
    this.fileUnreadable = false
    const stop = () => {
      clearInterval(this.credentialsTimer)
      if (this.readCredentials === read) this.readCredentials = null
    }
    const read = async (): Promise<void> => {
      if (this.link.client !== client || !client.connected) return stop()
      const startedAt = Date.now()
      // What the host told this hub of before this read was asked is in its answer (#1712)
      const told = this.reportSeq
      try {
        const nonce = randomBytes(16).toString('base64url')
        const r = asObj(await client.call('host.credentials', { nonce }))
        if (this.link.client !== client) return
        // Each entry's check read now, with this read's nonce: which are the secrets this hub holds (`own`), kept with the entry
        const listed = this.ownOf(credentialsOf(r.credentials), nonce)
        // Unreadable there (#1405): the last list stands, and the row says the file cannot be read
        const unreadable = typeof r.unreadable === 'string'
        if (listed === null && !unreadable) {
          // Not a file it cannot read (none there, or a host not run by serve): nothing to say about one
          if (this.fileUnreadable) {
            this.fileUnreadable = false
            this.deps.broadcast({ type: 'machine_status', machine: this.info() })
          }
          return stop()
        }
        const before = JSON.stringify(this.otherCredentials())
        /*
         * Answered: the host's own list has what it told of, if its record holds it. A host that started again with no
         * record of a credential (the file was removed or could not be written) says its ids (`usedIds`) without it, and
         * what the hub was told stays. A reply that cannot be read keeps them all
         */
        if (listed) {
          const known = new Set(Array.isArray(r.usedIds) ? r.usedIds : [])
          this.reportedUsed = this.reportedUsed.filter((u) => u.seq > told || !known.has(u.credential.id))
          this.forgetRevoked(known, listed, startedAt)
          // What stays from before this read was answered for by it, and is not listed: withdrawn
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

  // ── The reverse direction (#550) ──────────────────────────────────────────────────────────

  /**
   * Tells the machine who this hub is (`host.hubOffer`), so the machine knows the connection to call back on.
   * `mail`: every session there may mail every session this hub reaches (#2067); `you` is the machine's id here, by which
   * it reads this hub's names for its own sessions. The machine's answer says whether it takes mail back (`takesMail`)
   */
  protected offerAsks(client: RemoteClient): Promise<void> {
    const offered = this.offerOnce(client)
    // Every offer on this connection, a connect's or a switch's, is the one a call that needs the machine waits on (`offerAnswered`)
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
    // Not known on this connection until the machine answers: mail owed to it waits for the answer, never reads as a machine that takes none
    if (this.link.client === client) this.mailBack = undefined
    try {
      const answer = await client.call('host.hubOffer', { hub: { ...self, label }, ...(this.deps.hubMail ? { mail: true, mailKinds: true, you: this.id } : {}), ...(this.deps.hubApps ? { apps: true } : {}) })
      if (this.link.client === client) this.mailBack = isObj(answer) && answer.mail === true
      if (this.link.client === client) this.kindsBack = isObj(answer) && answer.mailKinds === true
      if (this.link.client === client) this.appsBack = isObj(answer) && answer.apps === true
      // How its mail names its own sessions, which the hub's Tasks reads in its own terms (#2268)
      this.link.mailTermsAnswered(client, { hub: self.id, own: isObj(answer) && typeof answer.host === 'string' ? answer.host : null, computer: () => this.name })
    } catch {
      // This connection was not told: neither side calls the other's mail or apps on it
      if (this.link.client === client) this.appsBack = false
      if (this.link.client === client) this.mailBack = false
      if (this.link.client === client) this.kindsBack = false
    }
    if (this.link.client !== client) return
    // Whatever it said: mail owed to it goes now, or is settled by its answer (one that takes no mail drops a notice), never left for a later change
    this.deps.onOfferAnswered?.(this.id)
  }

  /**
   * Tells the machine the settings this hub governs (`HUB_SETTINGS`), as a change of its own preferences: the machine starts,
   * wakes and judges its sessions from them. Said at every connect and when one changes here, so the machine applies what the
   * person set here. Best effort: the next connect tells it again
   */
  async offerHubSettings(client: RemoteClient | null = this.link.client): Promise<void> {
    const offer = this.deps.hubSettings?.()
    if (!offer || !client?.connected) return
    try {
      await client.call('prefs.set', offer)
    } catch (err) {
      this.deps.log?.(`[links] ${this.name}: could not tell it this hub's agent settings (${errorMessage(err)}); it is told again at the next connect`)
    }
  }

  /**
   * Tells the machine this hub no longer answers it (the machine is being removed while it is connected), so its
   * sessions stop seeing this hub at once. Best effort: a machine that cannot hear it forgets the hub when the link ends
   */
  async withdrawOffer(): Promise<void> {
    const self = this.deps.hubSelf?.()
    const client = this.link.client
    if (!self || !client || !this.reachable || (!this.deps.hubMail && !this.deps.hubApps)) return
    await client.call('host.hubOffer', { hub: self }).catch(() => {})
  }

  /** This connection's latest offer (`offerAsks`), until the machine answered it */
  private offering: Promise<void> = Promise.resolve()
  /** The one bounded wait for it that every call shares, so a machine whose answer is late holds each call up once at most */
  private offerWait: Promise<void> | null = null

  /**
   * Resolves once the machine answered this connection's offer (or it failed), or after a bound (`offerWaitMs`, `OFFER_WAIT_MS` when absent): a call that needs the machine
   * right after it connected, an agent's call that brought it up among them (`reachForCall`), goes on what that answer set up, never on a
   * connection not told yet. One wait per offer, shared: past the bound, the calls after it do not wait again
   */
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

  /** Whether the machine said, at this connection's offer, that it takes mail from this hub (`host.mail`, #2067 item 2) */
  private mailBack: boolean | undefined = undefined
  get takesMail(): boolean | undefined {
    return this.mailBack
  }

  /** Whether the machine said, at this connection's offer, that it reads mail kinds (docs/plans/mail-kinds.md §5 `mailKinds`) */
  private kindsBack = false
  get takesMailKinds(): boolean {
    return this.kindsBack
  }

  /** Whether the machine said, at this connection's offer, that it answers `host.apps` and `host.appCall` (#1938) */
  private appsBack = false

  get answersApps(): boolean {
    return this.appsBack
  }

  /** The person's Start: the next start there goes ahead even where they stopped it or the link stopped starting them */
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

  /** The person chose to connect without aligning versions (plan §4); only meaningful when compatible */
  acceptVersions(): void {
    if (!this.versions?.compatible) return
    const key = acceptanceKey(this.versions.hub, this.versions.remote)
    this.deps.registry.setAcceptedVersions(this.id, key)
    this.acceptedVersions = key
    this.versions = { ...this.versions, accepted: true }
    this.link.reconnect()
  }

  /** Installs the pinned Node there when the one there is too old (`LinkedMachine.switchNode`); true when it did */
  protected abstract switchNode(problem: NodeTooOld, floor: string | null, nodeThere?: string | null): Promise<boolean>

  // ── The link's steps ────────────────────────────────────────────────────────────────────

  private stoppedThere(): string | null {
    return this.startAsked ? null : this.heldBack
  }

  /**
   * No host there: start one, then open again (owner decision 7, plan §10.9). Adding the machine was
   * the consent (§3.2), so nobody is asked; the row and host.log say it happened. Once per opening:
   * a start that did not take is reported and retried with the backoff, not in a loop.
   */
  private async hostThere(found: Endpoint, readsOnly: boolean): Promise<Endpoint | 'again' | null> {
    let endpoint = found
    this.installed = installOf(endpoint.line.install)
    this.bootStart = autostartOf(endpoint.line.autostart)
    /*
     * The machine switches versions itself (plan §10.5a): a switch under way is waited for, and one that ended while no hub
     * followed it is said once. Asked where the hub manages an install (no other machine pays for the extra ssh), when no
     * host runs, and when one does only while there may be news: the connection line says the last switch there is under
     * way or ended unreported (#1907), however this hub missed it, across its restarts too. A launcher from before that
     * says nothing of it, and is asked while it may have ended unread here (`switchUnread`)
     */
    const managed = !!endpoint.line.install?.current && !this.link.held && this.operation === null
    const last = endpoint.line.install?.lastSwitch
    const news = last === undefined ? this.switchUnread : !!last && (!last.ended || !last.seen)
    const asked = managed && (!endpoint.line.hostRunning || news)
    const read = asked ? await this.switchThere() : null
    // Unread still while it is under way; a read that failed leaves it so
    if (asked && read !== undefined) this.switchUnread = !!read && !read.outcome
    if (read && !read.outcome && read.by !== thisHubName()) this.switchWatched = read.id
    const sw = read ?? null
    if (this.link.stopped) return null
    if (sw?.outcome && !sw.seen) this.noteSwitch(sw)
    // Found running: a Start has nothing left to start, and nothing is held back
    if (endpoint.line.hostRunning) {
      this.startAsked = false
      this.heldBack = null
    }
    if (readsOnly && !endpoint.line.hostRunning) {
      this.link.goneThere(`Centralu is no longer running on ${this.name}; ${WAITS_FOR_PERSON}`)
      return null
    }
    // A host there that works on its store is the start: waited for, never a second one beside it (#2334)
    if (!endpoint.line.hostRunning && endpoint.line.starting) {
      if (!this.link.held) this.waitForStoreWork(endpoint.line.starting)
      return null
    }
    // Only where the link can start one; elsewhere a host that is not running is `not_running`, as before
    const notStarted = endpoint.line.hostRunning || !this.tunnel.startHost ? null : this.startRefusal(endpoint.line)
    if (notStarted) {
      if (this.link.held) return null
      this.heldBack = notStarted
      // Asked again on the backoff: a host the person starts there themselves is connected to
      this.link.heldBack(notStarted)
      return null
    }
    if (!endpoint.line.hostRunning && this.tunnel.startHost) {
      if (this.link.held) return null
      // A switch there between its stop and its start: a host started now would be the old version; the switch starts one
      if (sw && !sw.outcome) {
        this.waitForSwitch(sw.by)
        return null
      }
      this.switchSaid = false
      // A Node below the floor crashes the host on its first database call; the connection line says which Node answered (#699)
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
        // `--detach` refused: a switch there began since the read above (another hub's, a boot entry's)
        if (err instanceof SwitchUnderWay) {
          this.waitForSwitch(err.by)
          return null
        }
        if (err instanceof HostWorksOnStore) {
          this.waitForStoreWork(err.work)
          return null
        }
        // A host that was started and never answered, one that crashes at boot (#1143 re-review): counted as one that
        // answered and then stopped, and the Start it answered is spent. A crash the Node there may explain too
        if (err instanceof StartedNotServing || (err instanceof NodeTooOld && err.kind === 'crashed')) this.countStart(err.message)
        if (err instanceof NodeTooOld) {
          return (await this.switchNode(err, this.floor(), endpoint.line.install?.node ?? null)) ? 'again' : null
        }
        this.notStarted(errorMessage(err))
        return null
      }
      if (this.link.stopped) return null
      /*
       * A start that went through counts against `RESTARTS` (#1143), the person's included, which it spends: a host it
       * starts that stops again before its hello is not started at every step for good. A start that failed does not
       * count: it is `not_running` with its reason, on the backoff, as before
       */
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
    // The host that answered may not be the one the connection line described (restarted since): a hello that names no version keeps the last one
    return mayConnect(this.check({ ...remote, version: remote.version ?? this.versions?.remote.version ?? 'unknown' }))
  }

  /** The machine could not be reached: a Start pressed now is spent, not kept for whenever it comes back (#1143), when the person may have stopped Centralu there since. They press Start again once it answers */
  private notReached(): void {
    this.startAsked = false
  }

  private refusedHere({ reason }: RemoteRefusal & { code: 4001 }, client: RemoteClient): string | null {
    /*
     * Its credential withdrawn there while the link held it (#1405): pairing again is the way on, and the row
     * keeps saying it happened. Not when this hub had already paired anew (its own earlier link, closed late)
     */
    if (reason === 'credential withdrawn') {
      if (client.credential !== undefined && client.credential === this.link.endpoint?.line.credential) {
        this.ownCredentialTaken = true
        this.deps.log?.(`[links] ${this.name}: its host closed the link, this computer's credential there was withdrawn; pairing again`)
      }
      return `${this.name} withdrew this computer's credential there`
    }
    /*
     * Its serve.json cannot be read there (#1405, transport/server.ts `CREDENTIAL_FILE_UNREADABLE`): nothing
     * withdrew this hub's credential, so its own is not marked gone, and the row says the file cannot be read
     */
    if (reason !== 'credential file unreadable') return null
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

  /** A host that stays up: the link may start one again by itself, should it stop */
  private stayedUp(): void {
    this.restartsSpent = false
  }

  private linkUp(client: RemoteClient): void {
    // Who this hub is (#550); said at every connect, its answer awaited by a call that needs it
    void this.offerAsks(client)
    // And the agent settings this hub governs: when agents compact and the agent depth (#1376, #2621)
    void this.offerHubSettings(client)
    // Who else holds full access there, kept current while the link is up (#1405)
    this.watchCredentials(client)
  }

  private heard(raw: Record<string, unknown>): boolean {
    // A full credential was just used on the machine (#1712): kept on its row, passed on to no one
    if (raw.type !== 'host_credential_used') return false
    this.credentialUsed(raw.credential)
    return true
  }

  /** Records the versions, and holds the link at `versions_differ` when the protocols differ (versions alone never hold it, #689) */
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

  /**
   * A start there went through, or started a host that never answered: it counts, and it spends the person's Start.
   * `failed`: what the start said when its host never answered, kept for the row should the link stop starting them
   */
  private countStart(failed: string | null = null): void {
    this.startAsked = false
    this.heldBack = null
    this.autoStarts.push(Date.now())
    this.lastStartFailure = failed
  }

  /**
   * Why no host is started there now, or null (#1143): the person stopped it there (the line's `stopped`), or the link
   * already started `RESTARTS.max` within its window. The person's Start overrides both. An older remote says no
   * `stopped`, and is started as before
   */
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

  /** The machine's last switch (plan §10.5a), asked over its shell; null where there is no shell or none ran, undefined with no answer */
  private async switchThere(): Promise<SwitchState | null | undefined> {
    const exec = this.tunnel.exec?.bind(this.tunnel)
    if (!exec) return null
    try {
      return await readSwitchStatus({ exec, spec: this.link.record.remote })
    } catch {
      return undefined
    }
  }

  /** The row says `updating` while a switch `by` runs there, and the link asks again shortly; it starts no host meanwhile */
  private waitForSwitch(by: string): void {
    if (!this.switchSaid) this.deps.log?.(`[links] ${this.name}: ${by} is switching the Centralu version there; this link starts no host until it is done`)
    this.switchSaid = true
    this.link.waitThere('updating', null, `${by} is switching the Centralu version on ${this.name}; ${WAITS_FOR_PERSON}`, this.deps.retryMs?.[0] ?? 2_000)
  }

  /**
   * The host there works on its store before it can answer (#2334): the row says `starting` with what it does, and the
   * link asks again later. No start is counted, and none is made beside it
   */
  private waitForStoreWork(work: StoreWork | null): void {
    const doing = work ? `is ${storeWorkWords(work)} (since ${timeOfDay(work.since)})` : 'is working on its data'
    this.link.waitThere('starting', `Centralu on ${this.name} ${doing}; it connects when that is done`, `Centralu on ${this.name} ${doing}; ${WAITS_FOR_PERSON}`, this.deps.retryMs?.[0] ?? STORE_WORK_ASK_MS)
  }

  /**
   * A switch that ended while this hub did not follow it, said once on the row and marked reported there. One that went
   * through while this hub showed it `updating` (another hub's) is no news: the row said so all along
   */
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

  /**
   * The Node floor, or null when this host's copy of it is missing or unreadable (a bundle built without it):
   * then no machine is judged by it, which is how links behaved before the floor existed
   */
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
