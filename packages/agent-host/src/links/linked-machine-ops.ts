import { errorMessage, HostActivity, isLocalBuildVersion, isNewerVersion, releaseOf, turnsRunning } from '@cc/protocol'
import type { MachineAutostartResult, MachineInfo, MachineInstallResult, MachineOperation, MachineUninstallResult } from '@cc/protocol'
import { autostartRemote } from './autostart.js'
import { askHubAuto, type HubAuto } from './hub-auto.js'
import { installRemote, type InstallResult } from './install.js'
import type { LinkInstaller } from './link-deps.js'
import { LinkedMachineConnection } from './linked-machine-connection.js'
import { belowFloor, NodeTooOld, switchedSentence, updateNodeSentence } from './node-floor.js'
import { installVersion, type InstallVersion } from './registry.js'
import { mailSwitchRollbackText, rollbackCrossesMailSwitch } from './mail-switch.js'
import { RemoteClient } from './remote-client.js'
import { lastLine, npmInstall, sshFailure, parseRevoke, revokeCommand, type RemoteCommand, type RemoteRun } from './tunnel.js'
import { rollbackRemote, uninstallRemote, updateRemote, type HostControl, type UpdateStep } from './update.js'
import { heldOnMinimum } from './versions.js'
import { refusedWith, rpcError } from '../rpc-error.js'
import { asObj } from '../json-value.js'
import { machineFailureOf, machineRefusal, type MachineRefusal } from './machine-refusals.js'
import { durationText, raceTimeout, sleep } from '../timing.js'

/**
 * A linked machine (links.ts): its connection (linked-machine-connection.ts), and what the person
 * asks of it: install, update, rollback, uninstall, start at boot, and what would stop if it updated
 */

const linkError = (message: string) => rpcError(message)

/** A read of the machine's "Allow auto" past its bound (`hubAutoReadMs`) */
const NO_ANSWER = Symbol('no answer')

/** How often an update that waits for the sessions there to finish reads what is running (#1399) */
const ACTIVITY_POLL_MS = 15_000
/**
 * How long the machine's own "Allow auto" may take to read before the row says it did not answer. A person waits on the
 * row, not a model on a tool call (the Assistant's read is `LOOKUP_MS`, 4 s), so it is longer. The set is not bound: a
 * change the machine applies after the row said it did not would leave the row showing the old state
 */
const HUB_AUTO_READ_MS = 15_000
/** How long after a reading that says none is in a turn it is read once more, right before the host is stopped (#1399) */
const ACTIVITY_SETTLE_MS = 3_000
/** How many times a reading that failed is repeated before the update stops waiting for what it cannot see (#1399) */
const ACTIVITY_UNREAD_RETRIES = 2
/** How long after a failed update of its own the hub tries once more (#1508) */
const FOLLOW_RETRY_MS = 10 * 60_000
/** How many updates of its own the hub runs for one version of its own: the first, and one retry (#1508) */
const FOLLOW_TRIES = 2

/** The hub's own updates of a machine for one version of the hub's (#1508, `LinkedMachine.followHub`) */
type FollowState = {
  version: string
  tries: number
  failed: string | null
  retryAt: number | null
  due: boolean
  timer?: ReturnType<typeof setTimeout>
}

export class LinkedMachine extends LinkedMachineConnection {
  /** One install, update, rollback, uninstall or start-at-boot change at a time per machine (`begin`; the remote also holds `install.lock`) */
  private busy: MachineOperation['kind'] | null = null
  /** The person removed what the hub installed (`machines.uninstall`); it does not come back unasked, until they install again */
  private removedByPerson = false

  /** An operation the person started keeps retrying on the backoff while it runs, whatever the switch says (#1341) */
  protected override inOperation(): boolean {
    return this.held || this.busy !== null
  }

  /**
   * Installs the hub's version there (`machines.install`, install.ts, plan §10.2). A host running
   * there keeps running; a link that is not connected (nothing was installed, or nothing runs) opens
   * again at once, and finds the managed launcher first
   */
  async install(): Promise<MachineInstallResult> {
    const pick = await this.versionToInstall()
    return this.operate('install', pick.version, async (c, installer) => {
      if (pick.note) this.deps.log?.(`[links] ${this.name}: ${pick.note}`)
      const r = await installRemote({
        exec: c.exec,
        spec: c.spec,
        target: c.target,
        version: pick.version,
        runtime: installer.runtime(),
        script: c.script,
        registry: installer.registry,
        nodeDist: installer.nodeDist,
        onStep: c.step,
      })
      this.removedByPerson = false
      this.deps.log?.(`[links] ${this.name}: installed Centralu ${r.current.version} on Node ${r.current.node}${r.previous ? `; ${r.previous.version} kept to roll back to` : ''}`)
      return { ...this.installedNow(r), ...(pick.note ? { note: pick.note } : {}) }
    })
  }

  /**
   * `machines.update` (update.ts, plan §10.5): install beside, wait until no turn runs there (`when: 'idle'`, the default, #1399),
   * stop, switch, start, check, or put back. `when: 'now'`: no wait, the turns running are stopped, the answer says so, and the
   * next host continues each of them once (#1618, `stopAtOnce`). `unasked`: an update nobody approved, which automatic updates
   * cover (#1508): the hub's own catch-up (`followHub`), or an agent's call that went without a card (`followsHub`). It goes at
   * once too (owner, 2026-10-26, #1618: a machine always busy never updated), and stops no host it cannot ask what runs
   */
  update(opts: { when?: 'idle' | 'now'; unasked?: boolean } = {}): Promise<MachineInstallResult> {
    // Every update nobody approved counts against the hub's version (#1508): the hub's own and an agent's card-less one alike
    return opts.unasked === true ? this.unaskedRun(() => this.updateNow(opts)) : this.updateNow(opts)
  }

  private async updateNow(opts: { when?: 'idle' | 'now'; unasked?: boolean }): Promise<MachineInstallResult> {
    // An update nobody approved stops no host it cannot ask what runs: found out before anything is installed (#1508)
    if (opts.unasked === true) await this.probeActivity()
    const pick = await this.versionToInstall()
    // Never down: a local build whose base is unpublished may be handed an older release than the remote runs. A dev
    // build put there from a commit (`<base>.local.N`, `pnpm remote-dev`, #1036) going back to its own release is no downgrade
    const there = this.versions?.remote.version
    if (there && releaseOf(there) !== pick.version && isNewerVersion(there, pick.version)) {
      throw machineRefusal(`${this.name} runs Centralu ${there}, newer than ${pick.version}, the version this computer would install; updating would downgrade it, so nothing was changed`, {
        reason: 'downgrade',
        running: there,
        would: pick.version,
      })
    }
    return this.operate('update', pick.version, async (c, installer) => {
      if (pick.note) this.deps.log?.(`[links] ${this.name}: ${pick.note}`)
      c.beforeStop = () => this.beforeStop(c, opts.when ?? 'idle', opts.unasked === true)
      const r = await updateRemote(c, {
        version: pick.version,
        runtime: installer.runtime(),
        registry: installer.registry,
        nodeDist: installer.nodeDist,
      })
      this.deps.log?.(`[links] ${this.name}: updated to Centralu ${r.current.version}${r.previous ? `; ${r.previous.version} kept to roll back to` : ''}`)
      const note = [pick.note, r.note].filter(Boolean).join(' ')
      return { ...this.installedNow(r), ...(note ? { note } : {}) }
    })
  }

  /** The update waits for the sessions there to finish; `cancelUpdate`, a removed machine and the hub stopping end the wait */
  private idleWait: AbortController | null = null

  /** `machines.cancelUpdate` (#1399): ends the wait for the sessions there; the update fails and nothing was switched. False when none waits */
  cancelUpdate(): boolean {
    const wait = this.idleWait
    if (!wait) return false
    wait.abort(machineRefusal(`The update of ${this.name} was cancelled while it waited for the sessions there to finish; nothing was switched`, { reason: 'update_cancelled' }))
    return true
  }

  /** Removed, or the hub stopping: nothing waits for sessions of a machine that is gone */
  override async stop(): Promise<void> {
    clearTimeout(this.follow?.timer)
    this.idleWait?.abort(
      machineRefusal(`The update of ${this.name} ended while it waited for the sessions there to finish, since the machine was removed or the hub stopped; nothing was switched`, { reason: 'update_ended' }),
    )
    await super.stop()
  }

  /**
   * Before the running host is stopped (#1399). `idle`: waits until no session there is in a turn, reading what is running every
   * `ACTIVITY_POLL_MS` (the row says `wait_idle` meanwhile). Once a reading says none, it is read again a few seconds later, right
   * before the host is held and stopped: the stop takes seconds, and a turn that began in them would end with it. A machine that
   * cannot be asked at all (a host from before `host.activity`, a link held on another protocol) is not waited for, and one whose
   * every answer failed is read again twice, then not waited for either: waiting on what was never seen would never end. Once an
   * answer has come, though, the wait goes on through failed readings (the row says `wait_unread`) and the host is stopped only on
   * a successful reading of none in a turn, since a busy or dropped remote reads as failed too; Cancel or Update now are the ways
   * out. `now`, and every update nobody approved (`unasked`, #1508; at once since #1618): `stopAtOnce`.
   */
  private async beforeStop(c: HostControl, when: 'idle' | 'now', unasked = false): Promise<string | null> {
    if (when === 'now' || unasked) return this.stopAtOnce(unasked)
    const wait = new AbortController()
    this.idleWait = wait
    const poll = this.deps.activityPollMs ?? ACTIVITY_POLL_MS
    const settle = Math.min(poll, ACTIVITY_SETTLE_MS)
    /** Reads what runs; throws the reason when the wait was ended while the reading was out */
    const read = async () => {
      wait.signal.throwIfAborted()
      const r = await this.readActivity()
      wait.signal.throwIfAborted()
      return r
    }
    try {
      /** What the row shows now: null before the first, then `wait_idle`, `wait_open` (with how many) or `wait_unread` */
      let shown: string | null = null
      /** A reading has succeeded: from then on what runs there is known to be readable, so a failed one proves nothing */
      let seen = false
      let blind = 0
      const show = (step: 'wait_idle' | 'wait_unread', why: string, count?: number) => {
        const key = `${step}:${count ?? ''}`
        if (shown === key) return
        shown = key
        c.step(step, count)
        this.deps.log?.(`[links] ${this.name}: ${why}`)
      }
      const unread = () => show('wait_unread', 'what runs there cannot be read now; the update keeps waiting, since the sessions there may be in a turn (Cancel ends it)')
      const busy = (a: HostActivity) => {
        const turns = turnsRunning(a)
        show('wait_idle', `the update waits for ${turns} ${turns === 1 ? 'session' : 'sessions'} in a turn`, turns)
      }
      for (;;) {
        const r = await read()
        if (r.activity) {
          seen = true
          blind = 0
          if (turnsRunning(r.activity) === 0) {
            await sleep(settle, wait.signal, { unref: true })
            const again = await read()
            // Only a reading that succeeded and shows nobody in a turn lets the host be stopped: a failed one proves nothing
            if (again.activity && turnsRunning(again.activity) === 0) {
              if (shown) c.step('stop')
              return null
            }
            if (again.activity) busy(again.activity)
            else unread()
          } else busy(r.activity)
        } else if (seen) {
          unread()
        } else if (r.cannot || ++blind > ACTIVITY_UNREAD_RETRIES) {
          // Never read: there is nothing to wait for that could be seen, and waiting on it would never end
          this.deps.log?.(`[links] ${this.name}: it cannot be told what runs there, so the update does not wait for it`)
          return null
        }
        await sleep(poll, wait.signal, { unref: true })
      }
    } finally {
      if (this.idleWait === wait) this.idleWait = null
    }
  }

  /**
   * An update that does not wait (#1618): the person's `when: 'now'`, and every update nobody approved (owner, 2026-10-26:
   * waiting for the turns there, and for its terminals and project commands, would never update a machine that is always busy).
   * It reads what runs there once, for the answer's sentence, and the host is stopped: the turns running end, and terminals and
   * project commands close. Which turns that stop ends the stopping host lists itself, as it stops (`host.stop { forUpdate }`,
   * update.ts `stopRemoteHost`), and the host the update starts continues each of them once. An update nobody approved stops no
   * host it cannot ask what runs (#1508): a reading that fails is tried again as `probeActivity` does, then the update fails
   * before the hold, nothing switched. The person's `now` goes on unread
   */
  private async stopAtOnce(unasked: boolean): Promise<string | null> {
    const a = unasked ? await this.probeActivity() : await this.activity()
    const running = turnsRunning(a)
    const open = a ? a.terminals + a.commandRuns : 0
    // A host from before #1618 lists nothing as it stops, and its turns end as before
    const goesOn = this.continuesCutTurns()
    const after = goesOn ? 'Centralu continues each of those turns on the new version' : 'they resume on the new version, and a turn in progress was lost'
    if (unasked) this.deps.log?.(`[links] ${this.name}: updating it now, since automatic updates are on${running ? `; ${running} ${running === 1 ? 'session' : 'sessions'} in a turn there: ${after}` : ''}`)
    if (running === 0) return null
    const closed = open ? `, and ${open} open ${open === 1 ? 'terminal or project command' : 'terminals and project commands'} there closed` : ''
    const note = `Updating stopped Centralu on ${this.name} with ${running} ${running === 1 ? 'session' : 'sessions'} in a turn; ${after}${closed}`
    this.deps.log?.(`[links] ${this.name}: ${note}`)
    return note
  }

  /**
   * Before an update nobody approved installs anything (#1508), and again right before it stops the host (#1618): what
   * runs there must be readable. A failed reading is tried again twice, a poll apart, as the wait does
   * (`ACTIVITY_UNREAD_RETRIES`); a host that cannot be asked at all is not
   */
  private async probeActivity(): Promise<HostActivity> {
    const poll = this.deps.activityPollMs ?? ACTIVITY_POLL_MS
    for (let i = 0; ; i++) {
      const r = await this.readActivity()
      if (r.activity) return r.activity
      if (r.cannot || i >= ACTIVITY_UNREAD_RETRIES) throw machineRefusal(this.blindSentence(), { reason: 'activity_unknown' })
      await sleep(poll, undefined, { unref: true })
    }
  }

  /** Why an update nobody approved does not run on a machine that cannot say what runs there (#1508) */
  private blindSentence(): string {
    return `This computer cannot tell what runs on ${this.name}, so it does not update it by itself and stops no session there; nothing was switched. Update it from Settings, Machines`
  }

  // ── Following the hub's version (#1508) ─────────────────────────────────────────────────────

  /**
   * The hub's own updates of this machine for one version of the hub's: how many ran (at most `FOLLOW_TRIES`), why the last
   * failed, and the retry's timer. `due`: the retry's time has come, and it runs at the next chance (connected, not busy)
   */
  private follow: FollowState | null = null

  /**
   * Whether an idle update of this machine is the hub's catch-up that needs no one's approval (#1508): the hub's automatic
   * updates are on (`LinkDeps.autoUpdate`), this hub can update it (`operationRefusal`), the person did not remove what the
   * hub installed there, and the machine runs an older release of the hub's channel, which the update brings to this hub's
   * own version. A local build on either side never follows: the hub's is not what it would install, and the machine's was
   * put there on purpose. The one check for both the hub starting an update by itself (`followHub`) and an agent's
   * `machines.update` going without a card (transport/method-rights.ts, `RightsHost.followsHub`)
   */
  followsHub(): boolean {
    if (this.deps.autoUpdate?.() !== true || this.removedByPerson || this.operationRefusal('update') !== null) return false
    const v = this.versions
    const hub = this.deps.hub.version
    if (!v || v.hub.version !== hub || isLocalBuildVersion(hub) || isLocalBuildVersion(v.remote.version)) return false
    // Spent for this version: both tries failed. Nobody restarts it without a card (#1508)
    const f = this.follow
    if (f?.version === hub && f.tries >= FOLLOW_TRIES) return false
    return v.older === 'remote'
  }

  /** At every connect: a machine found on an older release follows the hub (#1508) */
  protected override connectedNow(): void {
    this.followHub()
  }

  /** Held only on the minimum (#1143): the machine follows the hub as it did when such a link still connected */
  protected override heldNow(): void {
    this.followHub()
  }

  /**
   * Starts the hub's own update of this machine (#1508) when it follows the hub (`followsHub`), the link is up (or held only on
   * the minimum supported version, #1143) and nothing
   * else runs there: once per version of the hub's, and once more `FOLLOW_RETRY_MS` after a failure. It does not wait for
   * what runs there (#1618, `stopAtOnce`): the turns it ends continue on the new version, and terminals and project
   * commands close. The steps show on the row as the person's do
   */
  followHub(): void {
    const reachable = this.status === 'connected' || (this.status === 'versions_differ' && this.versions !== null && heldOnMinimum(this.versions))
    if (this.stopped || this.busy || !reachable || !this.followsHub()) return
    const version = this.deps.hub.version
    if (this.follow?.version === version && !this.follow.due) return
    if (this.follow?.version !== version) {
      clearTimeout(this.follow?.timer)
      this.follow = { version, tries: 0, failed: null, retryAt: null, due: false }
    }
    this.deps.log?.(
      `[links] ${this.name}: runs Centralu ${this.versions?.remote.version ?? 'an older version'}, older than this computer's ${version}; updating it, since automatic updates are on`,
    )
    // How it ends is kept in `follow` (`unaskedRun`) and shown on the row
    void this.update({ when: 'now', unasked: true }).catch(() => undefined)
  }

  /**
   * Runs an update nobody approved as one try for this hub's version (#1508): the hub's own catch-up and an agent's
   * card-less `machines.update` or `install_machine` alike, so two failures spend the version for both
   * (`followsHub`). A failure shows on the row and, with a try left, is tried once more `FOLLOW_RETRY_MS` later. A call refused
   * because something else runs there spends nothing
   */
  private async unaskedRun<T>(run: () => Promise<T>): Promise<T> {
    if (this.busy) throw this.busyRefusal(this.busy)
    const version = this.deps.hub.version
    if (this.follow?.version !== version) {
      clearTimeout(this.follow?.timer)
      this.follow = { version, tries: 0, failed: null, retryAt: null, due: false }
    }
    const f = this.follow
    clearTimeout(f.timer)
    f.timer = undefined
    f.tries += 1
    f.due = false
    f.retryAt = null
    try {
      const r = await run()
      if (this.follow === f) {
        f.failed = null
        this.deps.broadcast({ type: 'machine_status', machine: this.info() })
      }
      return r
    } catch (err) {
      if (this.follow === f && !this.stopped) {
        f.failed = errorMessage(err)
        if (f.tries < FOLLOW_TRIES) {
          const ms = this.deps.followRetryMs ?? FOLLOW_RETRY_MS
          f.retryAt = Date.now() + ms
          f.timer = setTimeout(() => {
            f.timer = undefined
            // Run now, or at the next chance: the next connect, or the end of what keeps the machine busy (`begin`)
            f.due = true
            this.followHub()
          }, ms)
          f.timer.unref?.()
        }
        this.deps.broadcast({ type: 'machine_status', machine: this.info() })
      }
      throw err
    }
  }

  override info(): MachineInfo {
    const f = this.follow
    // Shown only while the machine is still behind: an update of the person's that brought it up ends the note
    return { ...super.info(), followHub: f?.failed && this.versions?.older === 'remote' ? { version: f.version, failed: f.failed, retryAt: f.retryAt } : null }
  }

  /**
   * The version `install` and `update` put on the remote: this hub's own, or for a local build the
   * release it was cut from (registry.ts `installVersion`, #689). Where this hub installs nothing
   * (no installer, a development build) its own version is returned and `operate` refuses
   */
  private async versionToInstall(): Promise<InstallVersion> {
    const hub = this.deps.hub
    if (!this.deps.installer || hub.dev) return { version: hub.version, note: null }
    try {
      return await installVersion(hub.version, hub.protocolVersion, this.deps.installer.registry)
    } catch (err) {
      throw linkError(errorMessage(err))
    }
  }

  /** `machines.rollback`: back to `previous`, one step */
  rollback(): Promise<MachineInstallResult> {
    const current = this.installed?.current
    const previous = this.installed?.previous
    if (!current || !previous) return Promise.reject(machineRefusal(`There is no earlier version installed on ${this.name} to go back to`, { reason: 'no_previous' }))
    // Across the mail switch it would strand the mail waiting there (docs/plans/mailbox.md D28): refused before anything runs
    if (rollbackCrossesMailSwitch(current.version, previous.version)) {
      return Promise.reject(machineRefusal(mailSwitchRollbackText(this.name, previous.version, current.version), { reason: 'crosses_mail_switch', from: current.version, to: previous.version }))
    }
    return this.operate('rollback', previous.version, async (c) => {
      const r = await rollbackRemote(c, { current, previous })
      this.deps.log?.(`[links] ${this.name}: rolled back to Centralu ${r.current.version}`)
      return this.installedNow(r)
    })
  }

  /** `machines.uninstall`: stops the host there and removes what the hub installed; the data stays */
  uninstall(): Promise<MachineUninstallResult> {
    if (!this.installed?.current) return Promise.reject(machineRefusal(`Nothing this computer installed is on ${this.name}`, { reason: 'nothing_installed' }))
    return this.operate('uninstall', null, async (c) => {
      const r = await uninstallRemote(c)
      this.installed = { managed: false, current: null, previous: null }
      this.removedByPerson = true
      if (this.bootStart) this.bootStart = { ...this.bootStart, on: false, linger: null }
      this.deps.log?.(`[links] ${this.name}: removed the Centralu this computer installed; its data stays`)
      return { machine: this.info(), stopped: r.stopped }
    })
  }

  /**
   * `machines.revokeCredential` (#1405): withdraws one of the machine's other full credentials, by running
   * `centralu serve --revoke <id>` there over the link's ssh. Its next hello there is refused, and the host there closes a
   * connection already open with it within a second. Not this hub's own credential, which the next link would only make
   * again
   */
  async revokeCredential(credentialId: string): Promise<MachineInfo> {
    const exec = this.tunnel.exec?.bind(this.tunnel)
    if (!exec) throw linkError(`This computer has no shell on ${this.name} to withdraw a credential`)
    if (this.endpoint?.line.credential === credentialId) throw linkError(`That is this computer's own credential on ${this.name}, made again at each link`)
    const r = await exec(revokeCommand(this.record.remote, credentialId))
    if (r.code === 255) throw linkError(sshFailure(this.record.sshTarget, r.stderr))
    const said = parseRevoke(r.stdout)
    if (said === null) throw linkError(`${this.name} did not say whether it withdrew the credential${lastLine(r.stderr) ? `: ${lastLine(r.stderr)}` : ''}`)
    // Gone there (now, or before): gone from the row too, also from a line a reconnect read before the revoke landed
    this.revokedHere.add(credentialId)
    this.rememberRevoked(credentialId)
    this.deps.log?.(`[links] ${this.name}: ${said ? 'withdrew' : 'found no'} full credential ${credentialId}`)
    // And the list read again, through the link when it is up: what else changed there shows with it
    await this.readCredentials?.()
    this.deps.broadcast({ type: 'machine_status', machine: this.info() })
    return this.info()
  }

  /**
   * `machines.autostart` (plan §10.4, owner decision 4): the machine's host started at boot, or not, or
   * (without `on`) whether it is. The Centralu there writes its own entry; nothing starts or stops now.
   * Not while an install, update, rollback or uninstall runs there: the entry names a launcher that one
   * may be removing
   */
  async autostart(on?: boolean): Promise<MachineAutostartResult> {
    const exec = this.tunnel.exec?.bind(this.tunnel)
    if (!exec) throw machineRefusal(`This computer has no shell on ${this.name} to change how it starts`, { reason: 'no_shell' })
    const action = on === undefined ? 'status' : on ? 'on' : 'off'
    const done = this.begin('autostart', action, null)
    let state: MachineAutostartResult['autostart']
    try {
      const a = await autostartRemote({ exec, spec: this.record.remote, target: this.record.sshTarget }, action)
      state = { on: a.on, how: a.how, linger: a.linger }
      this.bootStart = state
      if (on !== undefined) {
        this.deps.log?.(`[links] ${this.name}: ${a.on ? `starts Centralu at boot (${a.how}${a.how === 'systemd' && a.linger === false ? ', at login until lingering is enabled' : ''})` : 'no longer starts Centralu at boot'}`)
      }
    } catch (err) {
      this.deps.log?.(`[links] ${this.name}: autostart ${action} failed: ${errorMessage(err)}`)
      throw linkError(errorMessage(err))
    } finally {
      done()
    }
    // The row as it is after the change, no longer saying it runs
    return { machine: this.info(), autostart: state }
  }

  /**
   * The machine's own "Allow auto from a linked computer" (#1273): read (`host.hubAuto` there), or set when
   * `allowed` is given (`host.setHubAuto`), as that machine answers it. Only over the link while it is up: nothing is
   * started or connected for it. `older`: that machine's Centralu predates the switch; `unreachable`: the link is not up,
   * or went down during the call. Any other failure (a timeout, a refusal there) is thrown in its own words (#1273), never passed off as the link being down
   */
  async hubAuto(allowed?: boolean): Promise<HubAuto | 'unreachable'> {
    const client = this.client
    if (!client?.connected) return 'unreachable'
    const ms = this.deps.hubAutoReadMs ?? HUB_AUTO_READ_MS
    try {
      return await askHubAuto(async (method, params) => {
        if (allowed !== undefined) return client.call(method, params)
        const answer = await raceTimeout(client.call(method, params), ms, NO_ANSWER)
        if (answer === NO_ANSWER) throw machineRefusal(`no answer within ${durationText(ms)}`, { reason: 'no_answer', within: ms })
        return answer
      }, allowed)
    } catch (err) {
      if (!client.connected) return 'unreachable'
      throw refusedWith(`${this.name} did not answer for its "Allow auto from a linked computer": ${errorMessage(err)}`, machineFailureOf(err))
    }
  }

  /**
   * What would stop there if its host stopped now (`host.activity` on the remote), for the "Update"
   * prompt. Through the link when connected; while the link is held at `versions_differ` on one
   * protocol, through a short connection of its own. Null when the machine cannot say
   */
  activity(): Promise<HostActivity | null> {
    return this.readActivity().then((r) => r.activity)
  }

  /**
   * `activity`, and whether a null is final (#1399): `cannot` when the machine cannot be asked at all (no way to reach its host, the
   * link held on another protocol, a host from before `host.activity`), as against an answer that failed, which may be asked again
   */
  private readActivity(): Promise<{ activity: HostActivity | null; cannot: boolean }> {
    const read = (r: unknown): { activity: HostActivity | null; cannot: boolean } => {
      const p = HostActivity.safeParse(r)
      return { activity: p.success ? p.data : null, cannot: false }
    }
    const failed = (err: unknown) => ({ activity: null, cannot: /^Unknown method/.test(errorMessage(err)) })
    if (this.client?.connected) return this.client.call('host.activity', {}).then(read, failed)
    const e = this.endpoint
    // Held only on the minimum (#1143), the protocol is one and the host there answers as it did when the link connected
    const otherProtocol = this.versions?.compatible === false && !heldOnMinimum(this.versions)
    if (!e?.url || otherProtocol || this.held) return Promise.resolve({ activity: null, cannot: true })
    return new Promise((resolve) => {
      let settled = false
      const done = (v: { activity: HostActivity | null; cannot: boolean }) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        client.close()
        resolve(v)
      }
      const client = new RemoteClient(
        { ...this.deps.client, url: e.url, token: e.token, proveHost: e.line.proof === true, handshakeTimeoutMs: 5_000, callTimeoutMs: 5_000 },
        { hello: () => void client.call('host.activity', {}).then(read, failed).then(done), refused: () => done({ activity: null, cannot: false }) },
      )
      const timer = setTimeout(() => done({ activity: null, cannot: false }), 8_000)
      client.connect()
    })
  }

  private installedNow(r: InstallResult): MachineInstallResult {
    this.installed = { managed: true, current: r.current, previous: r.previous }
    return { machine: this.info(), current: r.current, previous: r.previous, removed: r.removed, left: r.left, ...(r.note ? { note: r.note } : {}) }
  }

  /**
   * The one change at a time per machine that `operate` and `autostart` share: refused while another runs, naming
   * it, and said on the row while it runs (`MachineInfo.operation`), so the window greys out what would be refused. The
   * returned `done` clears both and sends the row again; `then` runs after the clear and before that send.
   * `step` null leaves the row unchanged until the operation's first step (an install says `preflight` at once)
   */
  private begin(kind: MachineOperation['kind'], step: string | null, target: string | null): (then?: () => void) => void {
    if (this.busy) throw this.busyRefusal(this.busy)
    this.busy = kind
    if (step !== null) {
      this.operation = { kind, step, target, at: Date.now() }
      this.deps.broadcast({ type: 'machine_status', machine: this.info() })
    }
    return (then) => {
      this.busy = null
      this.operation = null
      then?.()
      // A retry of the hub's own update that came due while this ran goes now (#1508)
      if (this.follow?.due) queueMicrotask(() => this.followHub())
      this.deps.broadcast({ type: 'machine_status', machine: this.info() })
    }
  }

  /**
   * Runs one install, update, rollback or uninstall: refused where this hub cannot install (no
   * installer or shell, a development build, a command of the person's own), one at a time, with its
   * steps in the row. Afterwards the link opens again, also after a failure
   */
  /**
   * Why an install, update or another operation on the machine would be refused before it starts, or null: this
   * computer installs nothing, a development hub has nothing published to install, or the machine runs a command of
   * its own. `operate` refuses with it; the Assistant's install_machine says it before its card (#1219)
   */
  operationRefusal(kind: MachineOperation['kind']): MachineRefusal | null {
    if (!this.deps.installer || !this.tunnel.exec) return { reason: 'cannot_install' }
    if (this.deps.hub.dev && (kind === 'install' || kind === 'update')) return { reason: 'dev_build', install: npmInstall(this.record.remote) }
    if (this.record.remote.command) return { reason: 'own_command' }
    return null
  }

  /** The window's sentence for an operation refused before it starts */
  private operationSentence(f: MachineRefusal): string {
    if (f.reason === 'dev_build') return `A development build is not published, so it cannot be installed on ${this.name}; install the latest release there (${f.install})`
    if (f.reason === 'own_command') return `${this.name} runs a command of its own in place of centralu; clear it to use an installed one`
    return `This computer cannot install on ${this.name}`
  }

  private busyRefusal(kind: string) {
    return machineRefusal(`${this.name} is busy with ${kind}; wait until it is done`, { reason: 'busy', with: kind })
  }

  private async operate<T>(kind: MachineOperation['kind'], target: string | null, fn: (c: HostControl, installer: LinkInstaller) => Promise<T>): Promise<T> {
    const refused = this.operationRefusal(kind)
    if (refused) throw machineRefusal(this.operationSentence(refused), refused)
    const installer = this.deps.installer!
    const tunnelExec = this.tunnel.exec!.bind(this.tunnel)
    // What the row said of a switch this hub did not follow is old news once the person starts another operation
    this.switchNote = null
    const done = this.begin(kind, null, target)
    const at = Date.now()
    const step = (s: UpdateStep, count?: number) => {
      this.deps.log?.(`[links] ${this.name}: ${kind}${target ? ` ${target}` : ''}: ${s}`)
      this.operation = { kind, step: s, target, at, ...(count === undefined ? {} : { count }) }
      this.deps.broadcast({ type: 'machine_status', machine: this.info() })
    }
    let result: T
    try {
      result = await fn(this.control(tunnelExec, installer.script(), step), installer)
    } catch (err) {
      this.deps.log?.(`[links] ${this.name}: ${kind} failed: ${errorMessage(err)}`)
      // A switch it handed over may still end there, unfollowed: the next open reads how (#1907)
      this.switchUnread = true
      // A refusal keeps its fact (the update's wait ended, an activity it could not read); any other failure is its cause
      throw asObj(err).code === 'refused' ? err : linkError(errorMessage(err))
    } finally {
      const wasHeld = this.held
      this.held = false
      done(() => {
        if (!this.stopped && (wasHeld || this.status !== 'connected')) this.reconnect()
      })
    }
    // The row as it is now, not as it was mid-operation: it said `updating` after an uninstall (#482)
    return result && typeof result === 'object' && 'machine' in result ? { ...result, machine: this.info() } : result
  }

  /** What update.ts runs things there with */
  private control(exec: (command: RemoteCommand) => Promise<RemoteRun>, script: string, step: (s: UpdateStep, count?: number) => void): HostControl {
    const hold = async () => {
      this.held = true
      this.clearRetry()
      // An opening already under way finishes first: it may be about to start a host of its own
      await this.opening?.catch(() => undefined)
      this.clearRetry()
      this.client?.close()
      this.client = null
      this.setStatus('updating', null)
    }
    return {
      exec,
      spec: this.record.remote,
      target: this.record.sshTarget,
      machine: this.name,
      script,
      hold,
      step,
      ...(this.deps.switchPollMs === undefined ? {} : { pollMs: this.deps.switchPollMs }),
      ...(this.deps.switchFollowMs === undefined ? {} : { followMs: this.deps.switchFollowMs }),
    }
  }

  /**
   * The Node there is below the floor, or the host crashed the way that makes it crash (#699): the
   * hub installs its own (the pinned Node of `machines.install`, SHA-256 checked) and says so in one
   * sentence. True when it did, so the caller opens again and finds the managed launcher first. False
   * after reporting why not and scheduling a retry: no installer, a development build (not published),
   * a command of the person's own, an install that failed, or a machine that already runs on the Node
   * the hub installed or was switched once since the link last connected
   */
  protected async switchNode(problem: NodeTooOld, floor: string | null, nodeThere: string | null = null): Promise<boolean> {
    const found = problem.found ?? nodeThere
    const why = { name: this.name, found, floor: floor ?? '', kind: problem.kind }
    const report = (reason: string | null) => {
      this.setStatus('not_running', reason === null ? `Centralu could not be started on ${this.name}: ${problem.message}` : updateNodeSentence({ ...why, reason }))
      this.retryLater()
      return false
    }
    const installer = this.deps.installer
    if (this.switchTried && this.switchFailure) return report(this.switchFailure)
    // A crash says nothing about the Node when the Node is at or above the floor: report it as it is
    if (!floor || this.switchTried || this.installed?.managed || (problem.kind === 'crashed' && found !== null && !belowFloor(found, floor))) return report(null)
    if (!installer || !this.tunnel.exec) return report('this computer installs nothing')
    if (this.deps.hub.dev) return report('this development build is not published')
    if (this.record.remote.command) return report('it runs a command of its own in place of centralu')
    if (this.removedByPerson) return report('it was removed from there on request, and is not put back unasked')
    // An install the person started waits for itself; this one does not count as tried
    if (this.busy) return report(`${this.busy} is running there, and this computer waits for it`)
    this.switchTried = true
    this.deps.log?.(`[links] ${this.name}: ${problem.message}; installing the pinned Node there`)
    let result: MachineInstallResult
    try {
      result = await this.install()
    } catch (err) {
      this.switchFailure = `installing it failed: ${errorMessage(err)}`
      return report(this.switchFailure)
    }
    this.switched = { note: switchedSentence({ ...why, node: result.current.node }) }
    this.deps.log?.(`[links] ${this.name}: ${this.switched.note}`)
    return !this.stopped
  }
}
