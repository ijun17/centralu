import type {
  HostActivity,
  MachineAutostartResult,
  MachineInfo,
  MachineInstallResult,
  MachineProbe,
  MachineUninstallResult,
  SshHostList,
} from '@cc/protocol'
import { probeTarget } from './probe.js'
import { listSshHosts, resolveAlias, type ResolvedHost } from './ssh-config.js'
import { ownHubLabel, qualifiedMachine, newMachineId } from './machine-ids.js'
import { dataDirError, wslDistroError, type RemoteSpec } from './tunnel.js'
import { isObj } from '../json-value.js'
import { rpcError } from '../rpc-error.js'
import { machineRefusal, type MachineRefusal } from './machine-refusals.js'
import type { LinkDeps, MachineRecord } from './link-deps.js'
import { LinkedMachine } from './linked-machine-ops.js'

/** The hub's machines, each a `LinkedMachine` (links.ts) */

/** Every link of this hub, and the registry they come from */
export class Links {
  private machines = new Map<string, LinkedMachine>()

  constructor(private readonly deps: LinkDeps) {}

  /** Starts a link for every machine in the registry. Auto reconnect (#1341) decides what happens after the first attempt */
  start(): void {
    for (const record of this.deps.registry.list()) this.startOne(record)
  }

  all(): LinkedMachine[] {
    return [...this.machines.values()]
  }

  get(id: string): LinkedMachine | undefined {
    return this.machines.get(id)
  }

  list(): MachineInfo[] {
    return this.all().map((m) => m.info())
  }

  /** Whether this host links any machine: the registry's, so it holds from boot, before `start` */
  linksMachines(): boolean {
    return this.deps.registry.list().length > 0
  }

  /** Whether a qualified id names a session the hub has heard of on a linked machine (grid panels, #82) */
  /** The linked machine a qualified project id is on, when the hub's mirror knows that project (grid panels of its apps) */
  projectMachine(id: string): string | null {
    const at = qualifiedMachine(this.machines.values(), id)
    return at && (at.machine.lastKnown('projects') ?? []).some((p) => isObj(p) && p.id === at.id) ? at.machine.id : null
  }

  /** The prefix this hub's own sessions go under on its machines (`ownHubLabel`); null on a host that is no hub */
  label(): string | null {
    return ownHubLabel(this.deps)
  }

  /** Whether a machine id is one the person linked */
  linked(machine: string): boolean {
    return this.machines.has(machine)
  }

  knowsSession(id: string): boolean {
    const at = qualifiedMachine(this.machines.values(), id)
    return !!at && (at.machine.lastKnown('sessions') ?? []).some((s) => isObj(s) && s.id === at.id)
  }

  add(spec: { name: string; sshTarget: string; shell?: RemoteSpec['shell']; wslDistro?: string | null; command?: string | null; dataDir?: string | null }): MachineInfo {
    const trimmed = { name: spec.name.trim(), sshTarget: spec.sshTarget.trim() }
    const remote: RemoteSpec = { shell: spec.shell ?? 'posix', wslDistro: spec.wslDistro?.trim() || null, command: spec.command?.trim() || null, dataDir: spec.dataDir?.trim() || null }
    if (remote.shell === 'wsl' && !remote.wslDistro) throw rpcError('A WSL machine needs the distro name (`wsl.exe -l -v` lists them)')
    // Refused here, by the rule every WSL command applies: stored, it failed every connect and was retried for good
    const badDistro = remote.shell === 'wsl' ? wslDistroError(remote.wslDistro) : null
    if (badDistro) throw machineRefusal(`${badDistro}; a distro's name is letters, digits, '.', '_' and '-' (\`wsl.exe -l -v\` lists the ones there)`, { reason: 'bad_distro', distro: remote.wslDistro ?? '' })
    if (remote.command && /[\r\n]/.test(remote.command)) throw rpcError('The remote command must be one line')
    if (remote.dataDir && remote.command) throw rpcError('A machine with a command of its own sets its data folder in that command, not as a data folder')
    const badDataDir = remote.dataDir ? dataDirError(remote.dataDir, remote.shell) : null
    if (badDataDir) throw rpcError(badDataDir)
    if (!trimmed.name) throw rpcError('A machine needs a name')
    if (!trimmed.sshTarget || trimmed.sshTarget.startsWith('-') || /\s/.test(trimmed.sshTarget)) {
      throw rpcError('Not an ssh target: use a host alias from ~/.ssh/config, or user@host')
    }
    // Never the prefix this hub's own sessions go under on its machines, which the new id would then name too
    const own = this.label()
    const taken = new Set(this.machines.keys())
    if (own) taken.add(own)
    const record = this.deps.registry.add({ id: newMachineId(trimmed.name, taken), ...trimmed, remote, addedAt: Date.now(), acceptedVersions: null })
    return this.startOne(record).info()
  }

  /**
   * The hosts of the person's ssh config (#514), each with the machines already linked through it: the
   * same alias, typed exactly so (an alias is what `machines.add` stores as the target)
   */
  async sshHosts(): Promise<SshHostList> {
    const read = await listSshHosts(this.deps.ssh ?? {})
    const linked = this.list()
    return {
      configFile: read.configFile,
      notes: read.notes,
      hosts: read.hosts.map((h) => ({
        alias: h.alias,
        hostName: h.hostName,
        user: h.user,
        port: h.port,
        source: `${h.file}:${h.line}`,
        linked: linked.filter((m) => m.sshTarget === h.alias).map((m) => ({ machineId: m.id, name: m.name, shell: m.shell, wslDistro: m.wslDistro })),
      })),
    }
  }

  /**
   * What ssh would connect to for a target (`ssh -G`, which opens no connection and loads no key): the Assistant's
   * add_machine card shows it before anything connects (#1219)
   */
  resolve(sshTarget: string): Promise<ResolvedHost> {
    return resolveAlias(sshTarget, this.deps.ssh ?? {})
  }

  /** One BatchMode ssh to tell what runs there (probe.ts); the target need not be linked or in the config */
  probe(sshTarget: string): Promise<MachineProbe> {
    return probeTarget(sshTarget, this.deps.ssh ?? {})
  }

  /** The row's Reconnect, and Connect for a disconnected machine (#1134); with Auto reconnect off (#1341) the only way to try again */
  reconnect(id: string, opts: { start?: boolean } = {}): MachineInfo {
    const m = this.need(id)
    m.connect(opts)
    return m.info()
  }

  /** Why no host is started on the machine just now, or null (#1143): what the Assistant's card is gated on */
  startHeldBack(id: string): string | null {
    return this.need(id).startHeldBack
  }

  /** The row's Disconnect (#1134): the link closes and none is tried; the machine and its lists stay */
  async disconnect(id: string): Promise<MachineInfo> {
    const m = this.need(id)
    const op = m.info().operation
    if (op) throw machineRefusal(`${m.name} is busy with ${op.kind}; disconnect it once that is done`, { reason: 'busy', with: op.kind })
    await m.disconnect('disconnected by the person')
    return m.info()
  }

  /**
   * One of the machine's other full credentials withdrawn there (#1405). Over its own ssh, without opening the link: a
   * reopen would pair at the same time and could bring back the line that still lists it, and a Disconnect is the
   * person's to undo
   */
  revokeCredential(id: string, credentialId: string): Promise<MachineInfo> {
    return this.need(id).revokeCredential(credentialId)
  }

  /** Auto reconnect on or off for the machine's link (#1341), kept with the machine */
  setAutoReconnect(id: string, autoReconnect: boolean): MachineInfo {
    const m = this.need(id)
    this.deps.registry.setAutoReconnect(id, autoReconnect)
    m.setAutoReconnect(autoReconnect)
    return m.info()
  }

  acceptVersions(id: string): MachineInfo {
    const m = this.need(id)
    if (m.info().versions?.compatible === false) {
      throw rpcError('The two sides speak different protocols; one of them has to be updated first')
    }
    m.acceptVersions()
    return m.info()
  }

  /** Why installing on or updating the machine would be refused before it starts, or null (#1219) */
  installRefusal(id: string, kind: 'install' | 'update'): MachineRefusal | null {
    return this.need(id).operationRefusal(kind)
  }

  install(id: string): Promise<MachineInstallResult> {
    return this.active(id).install()
  }

  update(id: string, opts: { when?: 'idle' | 'now'; unasked?: boolean } = {}): Promise<MachineInstallResult> {
    return this.active(id).update(opts)
  }

  /**
   * Whether an idle `machines.update` of this machine is the catch-up to this hub's version that automatic updates cover
   * (#1508, `LinkedMachine.followsHub`): the check transport/method-rights.ts asks for an agent's call. False for a machine
   * that is not linked
   */
  followsHub(id: string): boolean {
    return this.machines.get(id)?.followsHub() ?? false
  }

  /** Every connected machine on an older release starts following this hub's version (#1508): automatic updates went on */
  followHub(): void {
    for (const m of this.machines.values()) m.followHub()
  }

  /** Ends an update's wait for the sessions there to finish (#1399) */
  cancelUpdate(id: string): MachineInfo {
    const m = this.need(id)
    if (!m.cancelUpdate()) throw rpcError(`No update is waiting for the sessions on ${m.name} to finish`)
    return m.info()
  }

  rollback(id: string): Promise<MachineInstallResult> {
    return this.active(id).rollback()
  }

  uninstall(id: string): Promise<MachineUninstallResult> {
    return this.active(id).uninstall()
  }

  autostart(id: string, on?: boolean): Promise<MachineAutostartResult> {
    return this.active(id).autostart(on)
  }

  activity(id: string): Promise<HostActivity | null> {
    return this.need(id).activity()
  }

  /** That machine's "Allow auto from a linked computer", read or set over the link (#1273) */
  hubAuto(id: string, allowed?: boolean): Promise<'on' | 'off' | 'older' | 'unreachable'> {
    return this.need(id).hubAuto(allowed)
  }

  /** Tells every connected machine the agent settings this hub governs (`HUB_SETTINGS`) */
  async offerHubSettings(): Promise<void> {
    await Promise.all([...this.machines.values()].map((m) => m.offerHubSettings()))
  }

  /** The reverse direction's switch for one machine (#550) */
  async setAsks(id: string, on: boolean): Promise<MachineInfo> {
    const m = this.need(id)
    await m.setAsks(on)
    return m.info()
  }

  private need(id: string): LinkedMachine {
    const m = this.machines.get(id)
    if (!m) throw unlinked(id)
    return m
  }

  /**
   * The machine, connected first when it was disconnected (#1134): what the person asks of it runs over its ssh, which
   * the link closed, and an update waits for the new host's hello on the link
   */
  private active(id: string): LinkedMachine {
    const m = this.need(id)
    m.openForOperation()
    return m
  }

  async remove(id: string): Promise<void> {
    const m = this.machines.get(id)
    if (!m) throw unlinked(id)
    this.machines.delete(id)
    // Its sessions stop seeing this hub at once, while the link can still say so (#550)
    await m.withdrawOffer()
    await m.stop()
    this.deps.registry.remove(id)
    this.deps.mirror.forget(id)
    m.pendingDeletes.forget()
    // Its sessions and projects leave the UI's lists
    this.deps.broadcast({ type: 'machine_resync', machineId: id })
  }

  async stop(): Promise<void> {
    await Promise.all(this.all().map((m) => m.stop()))
  }

  private startOne(record: MachineRecord): LinkedMachine {
    const m = new LinkedMachine(record, this.deps.tunnelFor(record), this.deps)
    this.machines.set(record.id, m)
    m.start()
    return m
  }
}

/** No machine has that id: removed meanwhile, or never linked */
const unlinked = (id: string) => machineRefusal(`No linked machine ${id}`, { reason: 'unlinked', machine: id })
