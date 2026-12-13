import type { MailSessionsView } from '../mail/port.js'
import { HIDDEN_CHARS, errorMessage, MACHINE_CHANGE, turnsRunning, type HostActivity, type MachineInfo, type MachineProbe, type RemoteShell, type SshHostList } from '@cc/protocol'
import { raceTimeout } from '../timing.js'
import type { AskChange } from '../sessions/port.js'
import { later } from '../kernel/later.js'
import { type FlowAnswer, plainQuoted, withoutStop } from '../kernel/tool-answers.js'

export type MachineOps = {
  list(): MachineInfo[]
  resolve(sshTarget: string): Promise<{ hostName: string | null; user: string | null; port: number | null; proxyCommand?: string | null; proxyJump?: string | null; error: string | null }>
  probe(sshTarget: string): Promise<MachineProbe>
  add(spec: { name: string; sshTarget: string; shell: RemoteShell; wslDistro?: string | null }): MachineInfo
  remove(id: string): Promise<void>
  reconnect(id: string, opts?: { start?: boolean }): MachineInfo
  startHeldBack(id: string): string | null
  setAutoReconnect(id: string, autoReconnect: boolean): MachineInfo
  install(id: string): Promise<{ machine: MachineInfo; current: { version: string }; note?: string }>
  update(id: string, opts?: { when?: 'idle' | 'now'; unasked?: boolean }): Promise<{ machine: MachineInfo; current: { version: string }; note?: string }>
  updateAnswerMs?: number
  autostart(id: string, on?: boolean): Promise<{ machine: MachineInfo; autostart: { on: boolean; how: string | null; linger: boolean | null } }>
  installRefusal(id: string, kind: 'install' | 'update' | 'rollback' | 'uninstall'): string | null
  followsHub?(id: string): boolean
  disconnect(id: string): Promise<MachineInfo>
  rollback(id: string): Promise<{ machine: MachineInfo; current: { version: string }; note?: string }>
  uninstall(id: string): Promise<{ machine: MachineInfo; stopped: boolean }>
  activity(id: string): Promise<HostActivity | null>
  sshHosts(): Promise<SshHostList>
}

export type MachineSpec = { sshTarget: string; name?: string; wslDistro?: string }

const notDone = (error: string): FlowAnswer => ({ ok: false, error: `${withoutStop(error)}.` })

export type Activity = HostActivity

export type MachineTexts = {
  done(text: string, m: MachineInfo, os: string): string
  noLinks: string
  notNamed(ref: string): string
  alreadyConnected(m: MachineInfo): string
  starting(m: MachineInfo): string
  reconnecting(m: MachineInfo): string
  autoReconnect(m: MachineInfo, on: boolean): string
  removed(m: MachineInfo): string
  stillUnderway(action: 'install' | 'update', m: MachineInfo): string
  installed(action: 'install' | 'update', version: string, m: MachineInfo, note: string | undefined): string
  ended(action: 'install' | 'update', m: MachineInfo, version: string, note: string | undefined): string
  failed(action: 'install' | 'update', m: MachineInfo, error: string): string
  alreadyDisconnected(m: MachineInfo): string
  disconnected(m: MachineInfo): string
  rolledBack(m: MachineInfo, version: string, note: string | undefined): string
  uninstalled(m: MachineInfo, stopped: boolean): string
  activityUnknown(m: MachineInfo): string
  activity(m: MachineInfo, a: Activity): string
  autostart(m: MachineInfo, r: { on: boolean; how: string | null; linger: boolean | null }): string
  sshHosts(list: SshHostList): string
  hidden(what: string): string
  notTarget(target: string): string
  nameTaken(name: string): string
  unresolved(target: string, error: string): string
  noAnswer(target: string, error: string | null): string
  osUnknown(target: string): string
  noWsl(target: string): string
  noDistro(target: string, distro: string, has: readonly string[]): string
  alreadyLinked(target: string, name: string): string
  linked(target: string, name: string, os: string): string
  denied: string
  withdrawn: string
}

export type MachineFlowHost = { readonly askChange: AskChange; readonly machineTexts: MachineTexts }

export type MachineNotices = () => { readonly view: Pick<MailSessionsView, 'notice'> }

const UPDATE_ANSWER_MS = 200_000

export function osOf(m: Pick<MachineInfo, 'shell' | 'wslDistro' | 'autostart'>): string {
  if (m.shell === 'powershell') return 'Windows, PowerShell'
  if (m.shell === 'wsl') return `Linux in WSL${m.wslDistro ? ` (${m.wslDistro})` : ''} on Windows`
  return m.autostart?.how === 'systemd' ? 'Linux, Unix shell' : 'macOS or Linux, Unix shell'
}

const notTarget = (target: string): boolean => !target || target.startsWith('-') || /\s/.test(target) || target.length > 255

export class MachineFlow {
  readonly ops = later<MachineOps>('the links')

  constructor(
    private readonly host: MachineFlowHost,
    private readonly mail: MachineNotices,
  ) {}

  private get texts(): MachineTexts {
    return this.host.machineTexts
  }

  private done(text: string, m: MachineInfo): FlowAnswer {
    return { ok: true, text: this.texts.done(text, m, osOf(m)) }
  }

  private linked(run: (ops: MachineOps) => Promise<FlowAnswer>): Promise<FlowAnswer> {
    const ops = this.ops.peek()
    if (!ops) return Promise.resolve({ ok: false, error: this.texts.noLinks })
    return run(ops).catch((e: unknown) => notDone(errorMessage(e)))
  }

  private onMachine(machine: string, run: (ops: MachineOps, m: MachineInfo) => Promise<FlowAnswer>): Promise<FlowAnswer> {
    return this.linked(async (ops) => {
      const m = this.named(ops, machine)
      return typeof m === 'string' ? { ok: false, error: m } : run(ops, m)
    })
  }

  add(sessionId: string, spec: MachineSpec, signal?: AbortSignal): Promise<FlowAnswer> {
    return this.linked((ops) => this.link(ops, sessionId, spec, signal))
  }

  sshHosts(): Promise<FlowAnswer> {
    return this.linked(async (ops) => ({ ok: true, text: this.texts.sshHosts(await ops.sshHosts()) }))
  }

  reconnect(sessionId: string, machine: string, signal?: AbortSignal): Promise<FlowAnswer> {
    return this.onMachine(machine, async (ops, m) => {
      if (m.status === 'connected') return this.done(this.texts.alreadyConnected(m), m)
      const held = ops.startHeldBack(m.id)
      if (held) {
        const refused = await this.ask(
          sessionId,
          `Start Centralu on ${m.name} (${m.sshTarget})? ${held} It runs there in the background until it is stopped again.`,
          signal,
        )
        if (refused) return { ok: false, error: refused }
        return this.done(this.texts.starting(m), ops.reconnect(m.id))
      }
      if (m.status === 'disconnected' || !m.autoReconnect) {
        const why = m.status === 'disconnected' ? 'You disconnected it' : 'You turned its Auto reconnect off'
        const refused = await this.ask(
          sessionId,
          `Connect ${m.name} (${m.sshTarget})? ${why}, so nothing here connects it by itself. It connects over ssh with your keys ` +
            (m.status === 'disconnected' ? 'and stays connected until you disconnect it again.' : 'now; after a drop it stays away until you connect it again.'),
          signal,
        )
        if (refused) return { ok: false, error: refused }
      }
      return this.done(this.texts.reconnecting(m), ops.reconnect(m.id, { start: false }))
    })
  }

  autoReconnect(sessionId: string, machine: string, on: boolean, signal?: AbortSignal): Promise<FlowAnswer> {
    return this.onMachine(machine, async (ops, m) => {
      if (on && !m.autoReconnect) {
        const refused = await this.ask(
          sessionId,
          `Turn Auto reconnect back on for ${m.name} (${m.sshTarget})? You turned it off. With it on, this computer connects to it over ssh with your ` +
            'keys when Centralu starts and again after every drop, without asking.',
          signal,
        )
        if (refused) return { ok: false, error: refused }
      }
      return this.done(this.texts.autoReconnect(m, on), ops.setAutoReconnect(m.id, on))
    })
  }

  install(sessionId: string, machine: string, action: 'install' | 'update', signal?: AbortSignal): Promise<FlowAnswer> {
    return this.onMachine(machine, async (ops, m) => {
      const why = ops.installRefusal(m.id, action)
      if (why) return notDone(why)
      const version = m.versions?.hub.version ? `Centralu ${m.versions.hub.version}` : "this computer's Centralu"
      const unasked = action === 'update' && ops.followsHub?.(m.id) === true
      const seen = action === 'update' && !unasked ? await ops.activity(m.id).catch(() => null) : null
      const running = turnsRunning(seen)
      const refused = unasked ? null : await this.ask(
        sessionId,
        action === 'install'
          ? `Install ${version} on ${m.name} (${m.sshTarget}, ${osOf(m)})? Over ssh it downloads Node and the npm packages there, checked against the ` +
              "release's pins, beside what is installed. A Centralu running there keeps running until it next starts."
          : running > 0
            ? `Update ${m.name} (${m.sshTarget}, ${osOf(m)}) to ${version} when it is idle? ${running} ${running === 1 ? 'session is' : 'sessions are'} in a turn there, so the update ` +
              `installs beside the running Centralu and waits until ${running === 1 ? 'it is' : 'they are'} done; it stops nothing before that, and the call is answered while it waits. Then it stops the Centralu there ` +
              '(its agents end and resume on the new one), starts the new one, and puts the old one back if it does not answer in 30 s.'
            : seen
              ? `Update ${m.name} (${m.sshTarget}, ${osOf(m)}) to ${version}? It installs beside the running one, stops the Centralu there (its agents end ` +
                'and resume on the new one; no turn is running there now, and if one starts the update waits for it), starts the new one, and puts the old one back if it does not answer in 30 s.'
              : `Update ${m.name} (${m.sshTarget}, ${osOf(m)}) to ${version}? It installs beside the running one, stops the Centralu there (its agents end ` +
                'and resume on the new one; what runs there could not be read, so a turn in progress may be lost), starts the new one, and puts the old one back if it does not answer in 30 s.',
        signal,
      )
      if (refused) return { ok: false, error: refused }
      const run = action === 'install' ? ops.install(m.id) : ops.update(m.id, { when: 'idle', ...(unasked ? { unasked } : {}) })
      const waited = ops.updateAnswerMs ?? UPDATE_ANSWER_MS
      const r = await raceTimeout(run, waited, null)
      if (!r) {
        void run.then(
          (result) => this.tellEnd(sessionId, this.texts.ended(action, m, result.current.version, result.note)),
          (e: unknown) => this.tellEnd(sessionId, this.texts.failed(action, m, errorMessage(e))),
        )
        return this.done(this.texts.stillUnderway(action, m), ops.list().find((x) => x.id === m.id) ?? m)
      }
      return this.done(this.texts.installed(action, r.current.version, m, r.note), r.machine)
    })
  }

  disconnect(machine: string): Promise<FlowAnswer> {
    return this.onMachine(machine, async (ops, m) => {
      if (m.status === 'disconnected') return this.done(this.texts.alreadyDisconnected(m), m)
      return this.done(this.texts.disconnected(m), await ops.disconnect(m.id))
    })
  }

  activity(machine: string): Promise<FlowAnswer> {
    return this.onMachine(machine, async (ops, m) => {
      const a = await ops.activity(m.id)
      return { ok: true, text: a ? this.texts.activity(m, a) : this.texts.activityUnknown(m) }
    })
  }

  rollback(sessionId: string, machine: string, signal?: AbortSignal): Promise<FlowAnswer> {
    return this.onMachine(machine, async (ops, m) => {
      const previous = m.install?.previous
      const nm = plainQuoted(m.name)
      const why = ops.installRefusal(m.id, 'rollback')
      if (why || !previous) return notDone(why ?? '')
      const was = m.install?.current?.version ?? m.versions?.remote.version
      const refused = await this.ask(
        sessionId,
        `Roll ${nm} (${m.sshTarget}, ${osOf(m)}) back to Centralu ${shownVersion(previous.version)}${was ? `, from ${shownVersion(was)}` : ''}? It stops the Centralu there (its agents end and resume on ` +
          'the older one; a turn in progress is lost), starts the older one, and puts the newer one back if it does not answer in 30 s. One step only: ' +
          `the version it leaves is not kept, so a second rollback is not offered.${reconnects(m)}`,
        signal,
      )
      if (refused) return { ok: false, error: refused }
      const r = await ops.rollback(m.id)
      return this.done(this.texts.rolledBack(m, r.current.version, r.note), r.machine)
    })
  }

  uninstall(sessionId: string, machine: string, signal?: AbortSignal): Promise<FlowAnswer> {
    return this.onMachine(machine, async (ops, m) => {
      const installed = m.install?.current
      const nm = plainQuoted(m.name)
      const why = ops.installRefusal(m.id, 'uninstall')
      if (why || !installed) return notDone(why ?? '')
      const refused = await this.ask(
        sessionId,
        `Uninstall Centralu from ${nm} (${m.sshTarget}, ${osOf(m)})? It stops the Centralu running there (its agents end; a turn in progress is lost) and removes what this ` +
          `computer installed there (Centralu ${shownVersion(installed.version)}${m.install?.previous ? ` and ${shownVersion(m.install.previous.version)}` : ''}, with the Node it runs on). Its sessions, projects and other data stay, and an npm ` +
          `install of its own is not touched. ${nm} stays linked, and is away until Centralu is installed or started there again.${reconnects(m)}`,
        signal,
      )
      if (refused) return { ok: false, error: refused }
      const r = await ops.uninstall(m.id)
      return this.done(this.texts.uninstalled(m, r.stopped), r.machine)
    })
  }

  autostart(sessionId: string, machine: string, on: boolean, signal?: AbortSignal): Promise<FlowAnswer> {
    return this.onMachine(machine, async (ops, m) => {
      const refused = await this.ask(
        sessionId,
        on
          ? `Make ${m.name} (${m.sshTarget}, ${osOf(m)}) start Centralu when it boots? The Centralu there writes a systemd user unit (Linux) or a ` +
              'scheduled task at sign-in (Windows and WSL); macOS offers none. Nothing is started or stopped now.'
          : `Stop ${m.name} (${m.sshTarget}) starting Centralu when it boots? The Centralu there removes its entry. A Centralu running there keeps running.`,
        signal,
      )
      if (refused) return { ok: false, error: refused }
      const r = await ops.autostart(m.id, on)
      return this.done(this.texts.autostart(m, r.autostart), r.machine)
    })
  }

  remove(sessionId: string, machine: string, signal?: AbortSignal): Promise<FlowAnswer> {
    return this.onMachine(machine, async (ops, m) => {
      const refused = await this.ask(
        sessionId,
        `Remove the linked machine ${m.name} (${m.sshTarget})? Its sessions and projects leave this computer's lists, and what this computer let ` +
          `its sessions ask is forgotten. Nothing on ${m.name} changes: its sessions keep running there, and adding it again lists them again.`,
        signal,
      )
      if (refused) return { ok: false, error: refused }
      await ops.remove(m.id)
      return { ok: true, text: this.texts.removed(m) }
    })
  }

  private tellEnd(sessionId: string, text: string): void {
    this.mail().view.notice(sessionId, text)
  }

  private named(ops: MachineOps, ref: string): MachineInfo | string {
    const wanted = ref.trim().toLowerCase()
    const m = ops.list().find((x) => x.id === wanted || x.name.toLowerCase() === wanted)
    return m ?? this.texts.notNamed(ref)
  }

  private async link(ops: MachineOps, sessionId: string, req: MachineSpec, signal?: AbortSignal): Promise<FlowAnswer> {
    const target = req.sshTarget.trim()
    const t = this.texts
    const bad = HIDDEN_CHARS.test(req.sshTarget) ? t.hidden('ssh target') : notTarget(target) ? t.notTarget(target) : HIDDEN_CHARS.test(req.name ?? '') ? t.hidden('name') : HIDDEN_CHARS.test(req.wslDistro ?? '') ? t.hidden('WSL distro') : null
    if (bad) return { ok: false, error: bad }
    const distro = req.wslDistro?.trim() || null
    const name = (req.name?.trim() || `${target.replace(/^.*@/, '')}${distro ? ` ${distro}` : ''}`).slice(0, 64)
    const sameName = (list: MachineInfo[]) => list.find((m) => m.name.toLowerCase() === name.toLowerCase())
    if (sameName(ops.list())) return { ok: false, error: this.texts.nameTaken(name) }
    const to = await ops.resolve(target)
    if (to.error) return { ok: false, error: this.texts.unresolved(target, to.error) }
    const reach = [
      `${to.user ? `${to.user}@` : ''}${to.hostName ?? target}${to.port ? `, port ${to.port}` : ''}`,
      to.proxyJump ? `through ProxyJump ${to.proxyJump}` : null,
      to.proxyCommand ? `through ProxyCommand ${to.proxyCommand}` : null,
    ].filter(Boolean)
    const refused = await this.ask(
      sessionId,
      `Link ${target} as the machine ${name}${distro ? ` (its WSL distro ${distro})` : ''}? ssh resolves it to ${reach.join(', ')}. ` +
        'Once you allow it, this computer connects there with your ssh keys, first to see what runs there, then to keep the link: it runs ' +
        "`centralu serve --connection` and starts the Centralu installed there when none is running. Its sessions and projects join this computer's " +
        'lists, and agents here can work on it. Nothing is installed: that is a separate question.',
      signal,
    )
    if (refused) return { ok: false, error: refused }
    const probe = await ops.probe(target)
    if (!probe.reachable) return { ok: false, error: this.texts.noAnswer(target, probe.error ?? null) }
    if (!probe.os) return { ok: false, error: this.texts.osUnknown(target) }
    let shell: RemoteShell
    let wslDistro: string | null = null
    if (probe.os === 'posix') {
      if (distro) return { ok: false, error: this.texts.noWsl(target) }
      shell = 'posix'
    } else if (distro) {
      const found = probe.wslDistros.find((d) => d.name.toLowerCase() === distro.toLowerCase())
      if (!found) return { ok: false, error: this.texts.noDistro(target, distro, probe.wslDistros.map((d) => d.name)) }
      shell = 'wsl'
      wslDistro = found.name
    } else {
      shell = 'powershell'
    }
    const same = ops.list().find((m) => m.sshTarget === target && m.shell === shell && (shell !== 'wsl' || (m.wslDistro ?? '').toLowerCase() === (wslDistro ?? '').toLowerCase()))
    if (same) return { ok: false, error: this.texts.alreadyLinked(target, same.name) }
    return this.done(this.texts.linked(target, name, osOf({ shell, wslDistro, autostart: null })), ops.add({ name, sshTarget: target, shell, wslDistro }))
  }

  private async ask(sessionId: string, question: string, signal?: AbortSignal): Promise<string | null> {
    return this.host.askChange({ sessionId, about: MACHINE_CHANGE, question, signal, refusals: { denied: this.texts.denied, withdrawn: this.texts.withdrawn } })
  }

}

const shownVersion = (version: string): string => plainQuoted(version, 80)

function reconnects(m: MachineInfo): string {
  const nm = plainQuoted(m.name)
  if (m.status === 'disconnected') return ` ${nm} is disconnected: this connects it for the change, and it stays connected afterwards until you disconnect it again.`
  if (m.status !== 'connected' && !m.autoReconnect) {
    return ` ${nm} is not connected and its Auto reconnect is off, so nothing here connects it by itself: this connects it for the change, and it stays connected afterwards.`
  }
  return ''
}
