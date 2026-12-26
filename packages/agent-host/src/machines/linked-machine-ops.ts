import { errorMessage, HostActivity, isLocalBuildVersion, isNewerVersion, MIN_SUPPORTED_VERSION, releaseOf, turnsRunning } from '@cc/protocol'
import type { InstalledVersion, MachineAutostartResult, MachineInfo, MachineInstallResult, MachineOperation, MachineUninstallResult } from '@cc/protocol'
import { autostartRemote } from './autostart.js'
import { askHubAuto, type HubAuto } from './hub-auto.js'
import { installRemote, type InstallResult } from './install.js'
import { LinkedMachineLife, type LinkInstaller } from './linked-machine-life.js'
import { compareVersions, mayConnect } from '../links/versions.js'
import { belowFloor, NodeTooOld, switchedSentence, updateNodeSentence } from '../links/node-floor.js'
import { installVersion, type InstallVersion } from '../links/registry.js'
import { RemoteClient, linkAuth } from '../links/remote-client.js'
import { lastLine, npmInstall, sshFailure, parseRevoke, revokeCommand, type RemoteCommand, type RemoteRun } from '../links/tunnel.js'
import { rollbackRemote, uninstallRemote, updateRemote, type HostControl, type UpdateStep } from './update.js'
import { rpcError } from '../kernel/rpc-error.js'
import { durationText, sleep, withTimeout } from '../timing.js'

const linkError = (message: string) => rpcError(message)

const ACTIVITY_POLL_MS = 15_000
const HUB_AUTO_READ_MS = 15_000
const ACTIVITY_SETTLE_MS = 3_000
const ACTIVITY_UNREAD_RETRIES = 2
const FOLLOW_RETRY_MS = 10 * 60_000
const FOLLOW_TRIES = 2

type FollowState = {
  version: string
  tries: number
  failed: string | null
  retryAt: number | null
  due: boolean
  timer?: ReturnType<typeof setTimeout>
}

export class LinkedMachine extends LinkedMachineLife {
  private busy: MachineOperation['kind'] | null = null
  private removedByPerson = false

  protected override inOperation(): boolean {
    return this.link.held || this.busy !== null
  }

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

  update(opts: { when?: 'idle' | 'now'; unasked?: boolean } = {}): Promise<MachineInstallResult> {
    return opts.unasked === true ? this.unaskedRun(() => this.updateNow(opts)) : this.updateNow(opts)
  }

  private async updateNow(opts: { when?: 'idle' | 'now'; unasked?: boolean }): Promise<MachineInstallResult> {
    const pick = await this.versionToInstall()
    const there = this.versions?.remote.version
    if (there && releaseOf(there) !== pick.version && isNewerVersion(there, pick.version)) {
      throw linkError(`${this.name} runs Centralu ${there}, newer than ${pick.version}, the version this computer would install; updating would downgrade it, so nothing was changed`)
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

  private idleWait: AbortController | null = null

  cancelUpdate(): boolean {
    const wait = this.idleWait
    if (!wait) return false
    wait.abort(new Error(`The update of ${this.name} was cancelled while it waited for the sessions there to finish; nothing was switched`))
    return true
  }

  override async stop(): Promise<void> {
    clearTimeout(this.follow?.timer)
    this.idleWait?.abort(new Error(`The update of ${this.name} ended while it waited for the sessions there to finish, since the machine was removed or the hub stopped; nothing was switched`))
    await super.stop()
  }

  private async beforeStop(c: HostControl, when: 'idle' | 'now', unasked = false): Promise<string | null> {
    if (when === 'now' || unasked) return this.stopAtOnce(unasked)
    const wait = new AbortController()
    this.idleWait = wait
    const poll = this.deps.activityPollMs ?? ACTIVITY_POLL_MS
    const settle = Math.min(poll, ACTIVITY_SETTLE_MS)
    const read = async () => {
      wait.signal.throwIfAborted()
      const r = await this.readActivity()
      wait.signal.throwIfAborted()
      return r
    }
    try {
      let shown: string | null = null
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
          this.deps.log?.(`[links] ${this.name}: it cannot be told what runs there, so the update does not wait for it`)
          return null
        }
        await sleep(poll, wait.signal, { unref: true })
      }
    } finally {
      if (this.idleWait === wait) this.idleWait = null
    }
  }

  private async stopAtOnce(unasked: boolean): Promise<string | null> {
    const a = await this.activity()
    const running = turnsRunning(a)
    const open = a ? a.terminals + a.commandRuns : 0
    const goesOn = this.continuesCutTurns()
    const after = goesOn ? 'Centralu continues each of those turns on the new version' : 'they resume on the new version, and a turn in progress was lost'
    if (unasked) this.deps.log?.(`[links] ${this.name}: updating it now, since automatic updates are on${running ? `; ${running} ${running === 1 ? 'session' : 'sessions'} in a turn there: ${after}` : ''}`)
    if (running === 0) return null
    const closed = open ? `, and ${open} open ${open === 1 ? 'terminal or project command' : 'terminals and project commands'} there closed` : ''
    const note = `Updating stopped Centralu on ${this.name} with ${running} ${running === 1 ? 'session' : 'sessions'} in a turn; ${after}${closed}`
    this.deps.log?.(`[links] ${this.name}: ${note}`)
    return note
  }

  private follow: FollowState | null = null

  followsHub(): boolean {
    if (this.deps.autoUpdate?.() !== true || this.removedByPerson || this.operationRefusal('update') !== null) return false
    const v = this.versions
    const hub = this.deps.hub.version
    if (!v || v.hub.version !== hub || isLocalBuildVersion(hub) || isLocalBuildVersion(v.remote.version)) return false
    const f = this.follow
    if (f?.version === hub && f.tries >= FOLLOW_TRIES) return false
    return v.older === 'remote'
  }

  protected override connectedNow(): void {
    this.followHub()
  }

  protected override heldNow(): void {
    this.followHub()
  }

  followHub(): void {
    const reachable = this.link.status === 'connected' || this.link.status === 'versions_differ'
    if (this.link.stopped || this.busy || !reachable || !this.followsHub()) return
    const version = this.deps.hub.version
    if (this.follow?.version === version && !this.follow.due) return
    if (this.follow?.version !== version) {
      clearTimeout(this.follow?.timer)
      this.follow = { version, tries: 0, failed: null, retryAt: null, due: false }
    }
    this.deps.log?.(
      `[links] ${this.name}: runs Centralu ${this.versions?.remote.version ?? 'an older version'}, older than this computer's ${version}; updating it, since automatic updates are on`,
    )
    void this.update({ when: 'now', unasked: true }).catch(() => undefined)
  }

  private async unaskedRun<T>(run: () => Promise<T>): Promise<T> {
    if (this.busy) throw linkError(`${this.name} is busy with ${this.busy}; wait until it is done`)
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
      if (this.follow === f && !this.link.stopped) {
        f.failed = errorMessage(err)
        if (f.tries < FOLLOW_TRIES) {
          const ms = this.deps.followRetryMs ?? FOLLOW_RETRY_MS
          f.retryAt = Date.now() + ms
          f.timer = setTimeout(() => {
            f.timer = undefined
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
    return { ...super.info(), rollbackRefused: typeof this.rollbackPair() === 'string', followHub: f?.failed && this.versions?.older === 'remote' ? { version: f.version, failed: f.failed, retryAt: f.retryAt } : null }
  }

  private async versionToInstall(): Promise<InstallVersion> {
    const hub = this.deps.hub
    if (!this.deps.installer || hub.dev) return { version: hub.version, note: null }
    try {
      return await installVersion(hub.version, hub.protocolVersion, this.deps.installer.registry)
    } catch (err) {
      throw linkError(errorMessage(err))
    }
  }

  rollback(): Promise<MachineInstallResult> {
    const pair = this.rollbackPair()
    if (typeof pair === 'string') return Promise.reject(linkError(pair))
    return this.operate('rollback', pair.previous.version, async (c) => {
      const r = await rollbackRemote(c, pair)
      this.deps.log?.(`[links] ${this.name}: rolled back to Centralu ${r.current.version}`)
      return this.installedNow(r)
    })
  }

  uninstall(): Promise<MachineUninstallResult> {
    return this.operate('uninstall', null, async (c) => {
      const r = await uninstallRemote(c)
      this.installed = { managed: false, current: null, previous: null }
      this.removedByPerson = true
      if (this.bootStart) this.bootStart = { ...this.bootStart, on: false, linger: null }
      this.deps.log?.(`[links] ${this.name}: removed the Centralu this computer installed; its data stays`)
      return { machine: this.info(), stopped: r.stopped }
    })
  }

  async revokeCredential(credentialId: string): Promise<MachineInfo> {
    const exec = this.tunnel.exec?.bind(this.tunnel)
    if (!exec) throw linkError(`This computer has no shell on ${this.name} to withdraw a credential`)
    if (this.link.endpoint?.line.credential === credentialId) throw linkError(`That is this computer's own credential on ${this.name}, made again at each link`)
    const r = await exec(revokeCommand(this.link.record.remote, credentialId))
    if (r.code === 255) throw linkError(sshFailure(this.link.record.sshTarget, r.stderr))
    const said = parseRevoke(r.stdout)
    if (said === null) throw linkError(`${this.name} did not say whether it withdrew the credential${lastLine(r.stderr) ? `: ${lastLine(r.stderr)}` : ''}`)
    this.revokedHere.add(credentialId)
    this.rememberRevoked(credentialId)
    this.deps.log?.(`[links] ${this.name}: ${said ? 'withdrew' : 'found no'} full credential ${credentialId}`)
    await this.readCredentials?.()
    this.deps.broadcast({ type: 'machine_status', machine: this.info() })
    return this.info()
  }

  async autostart(on?: boolean): Promise<MachineAutostartResult> {
    const exec = this.tunnel.exec?.bind(this.tunnel)
    if (!exec) throw linkError(`This computer has no shell on ${this.name} to change how it starts`)
    const action = on === undefined ? 'status' : on ? 'on' : 'off'
    const done = this.begin('autostart', action, null)
    let state: MachineAutostartResult['autostart']
    try {
      const a = await autostartRemote({ exec, spec: this.link.record.remote, target: this.link.record.sshTarget }, action)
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
    return { machine: this.info(), autostart: state }
  }

  async hubAuto(allowed?: boolean): Promise<HubAuto | 'unreachable'> {
    const client = this.link.client
    if (!client?.connected) return 'unreachable'
    const ms = this.deps.hubAutoReadMs ?? HUB_AUTO_READ_MS
    try {
      return await askHubAuto(async (method, params) => {
        if (allowed !== undefined) return client.call(method, params)
        return withTimeout(client.call(method, params), ms, (t) => `no answer within ${durationText(t)}`)
      }, allowed)
    } catch (err) {
      if (!client.connected) return 'unreachable'
      throw rpcError(`${this.name} did not answer for its "Allow auto from a linked computer": ${errorMessage(err)}`)
    }
  }

  activity(): Promise<HostActivity | null> {
    return this.readActivity().then((r) => r.activity)
  }

  private readActivity(): Promise<{ activity: HostActivity | null; cannot: boolean }> {
    const read = (r: unknown): { activity: HostActivity | null; cannot: boolean } => {
      const p = HostActivity.safeParse(r)
      return { activity: p.success ? p.data : null, cannot: false }
    }
    const failed = (err: unknown) => ({ activity: null, cannot: /^Unknown method/.test(errorMessage(err)) })
    if (this.link.client?.connected) return this.link.client.call('host.activity', {}).then(read, failed)
    const e = this.link.endpoint
    const otherProtocol = this.versions !== null && this.versions.hub.protocolVersion !== this.versions.remote.protocolVersion
    if (!e?.url || otherProtocol || this.link.held) return Promise.resolve({ activity: null, cannot: true })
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
        { ...this.deps.client, ...linkAuth(e), handshakeTimeoutMs: 5_000, callTimeoutMs: 5_000 },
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

  private begin(kind: MachineOperation['kind'], step: string | null, target: string | null): (then?: () => void) => void {
    if (this.busy) throw linkError(`${this.name} is busy with ${this.busy}; wait until it is done`)
    this.busy = kind
    if (step !== null) {
      this.operation = { kind, step, target, at: Date.now() }
      this.deps.broadcast({ type: 'machine_status', machine: this.info() })
    }
    return (then) => {
      this.busy = null
      this.operation = null
      then?.()
      if (this.follow?.due) queueMicrotask(() => this.followHub())
      this.deps.broadcast({ type: 'machine_status', machine: this.info() })
    }
  }

  operationRefusal(kind: MachineOperation['kind']): string | null {
    if (!this.deps.installer || !this.tunnel.exec) return `This computer cannot install on ${this.name}`
    if (this.deps.hub.dev && (kind === 'install' || kind === 'update')) {
      return `A development build is not published, so it cannot be installed on ${this.name}; install the latest release there (${npmInstall(this.link.record.remote)})`
    }
    if (this.link.record.remote.command) return `${this.name} runs a command of its own in place of centralu; clear it to use an installed one`
    if (this.busy) return `${this.name} is busy with ${this.busy}; wait until it is done`
    const pair = kind === 'rollback' ? this.rollbackPair() : null
    if (typeof pair === 'string') return pair
    if (kind === 'uninstall' && !this.installed?.current) return `Nothing this computer installed is on ${this.name}`
    return null
  }

  private rollbackPair(): { current: InstalledVersion; previous: InstalledVersion } | string {
    const { current, previous } = this.installed ?? {}
    if (!current || !previous) return `There is no earlier version installed on ${this.name} to go back to`
    if (this.deps.mailSwitch.rollbackCrossesMailSwitch(current.version, previous.version)) return this.deps.mailSwitch.mailSwitchRollbackText(this.name, previous.version, current.version)
    if (!mayConnect(compareVersions(this.deps.hub, { ...this.deps.hub, version: previous.version }, false)))
      return `${this.name} cannot go back to Centralu ${previous.version}: it is older than ${MIN_SUPPORTED_VERSION}, the oldest this computer works with, so the two could no longer connect.`
    return { current, previous }
  }

  private async operate<T>(kind: MachineOperation['kind'], target: string | null, fn: (c: HostControl, installer: LinkInstaller) => Promise<T>): Promise<T> {
    const refused = this.operationRefusal(kind)
    if (refused) throw linkError(refused)
    const installer = this.deps.installer!
    const tunnelExec = this.tunnel.exec!.bind(this.tunnel)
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
      this.switchUnread = true
      throw linkError(errorMessage(err))
    } finally {
      const wasHeld = this.link.release()
      done(() => {
        if (!this.link.stopped && (wasHeld || this.link.status !== 'connected')) this.link.reconnect()
      })
    }
    return result && typeof result === 'object' && 'machine' in result ? { ...result, machine: this.info() } : result
  }

  private control(exec: (command: RemoteCommand) => Promise<RemoteRun>, script: string, step: (s: UpdateStep, count?: number) => void): HostControl {
    return {
      exec,
      spec: this.link.record.remote,
      target: this.link.record.sshTarget,
      machine: this.name,
      script,
      hold: () => this.link.hold(),
      step,
      ...(this.deps.switchPollMs === undefined ? {} : { pollMs: this.deps.switchPollMs }),
      ...(this.deps.switchFollowMs === undefined ? {} : { followMs: this.deps.switchFollowMs }),
    }
  }

  protected async switchNode(problem: NodeTooOld, floor: string | null, nodeThere: string | null = null): Promise<boolean> {
    const found = problem.found ?? nodeThere
    const why = { name: this.name, found, floor: floor ?? '', kind: problem.kind }
    const report = (reason: string | null) => {
      if (reason === null) this.notStarted(problem.message)
      else this.link.cannotStart(updateNodeSentence({ ...why, reason }))
      return false
    }
    const installer = this.deps.installer
    if (this.switchTried && this.switchFailure) return report(this.switchFailure)
    if (!floor || this.switchTried || this.installed?.managed || (problem.kind === 'crashed' && found !== null && !belowFloor(found, floor))) return report(null)
    if (!installer || !this.tunnel.exec) return report('this computer installs nothing')
    if (this.deps.hub.dev) return report('this development build is not published')
    if (this.link.record.remote.command) return report('it runs a command of its own in place of centralu')
    if (this.removedByPerson) return report('it was removed from there on request, and is not put back unasked')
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
    return !this.link.stopped
  }
}
