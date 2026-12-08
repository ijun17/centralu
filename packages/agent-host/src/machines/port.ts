import type { HostActivity, MachineAutostartResult, MachineInfo, MachineInstallResult, MachineProbe, MachineUninstallResult, RemoteShell, SshHostList } from '@cc/protocol'
import type { MachinesHost, MachinesHostDeps } from './host-runtime.js'
import type { readHubAuto } from './hub-auto.js'
import type { MachineFlow, MachineFlowHost, MachineNotices, osOf } from './machine-flow.js'

export type { MachineDeps } from './linked-machine-life.js'
export type { Links } from './links-registry.js'
export type { MachinesHost, MachinesHostDeps } from './host-runtime.js'
export type { MachineFlowHost, MachineSpec, MachineTexts } from './machine-flow.js'

/** What the `machines.*` methods need from the hub's links (machines/links-registry.ts) */
export type MachinesPort = {
  list(): MachineInfo[]
  add(spec: { name: string; sshTarget: string; shell: RemoteShell; wslDistro?: string | null; command?: string | null; dataDir?: string | null }): MachineInfo
  remove(id: string): Promise<void>
  reconnect(id: string, opts?: { start?: boolean }): MachineInfo
  /** Closes the link until the person connects it again (#1134) */
  disconnect(id: string): Promise<MachineInfo>
  /** One of the machine's other full credentials withdrawn there (#1405) */
  revokeCredential(id: string, credentialId: string): Promise<MachineInfo>
  /** Auto reconnect on or off (#1341) */
  setAutoReconnect(id: string, autoReconnect: boolean): MachineInfo
  acceptVersions(id: string): MachineInfo
  install(id: string): Promise<MachineInstallResult>
  /** `unasked`: no one approved it, automatic updates cover it (#1508); it stops no session it cannot see */
  update(id: string, opts?: { when?: 'idle' | 'now'; unasked?: boolean }): Promise<MachineInstallResult>
  /** Ends an update's wait for the sessions there to finish (#1399) */
  cancelUpdate(id: string): MachineInfo
  rollback(id: string): Promise<MachineInstallResult>
  uninstall(id: string): Promise<MachineUninstallResult>
  /** The ssh config's hosts, and what one target runs (#514) */
  sshHosts(): Promise<SshHostList>
  probe(sshTarget: string): Promise<MachineProbe>
  /** Tells every connected machine the agent settings this hub governs (`HUB_SETTINGS`); best effort, a machine from before one keeps its own */
  offerHubSettings?(): Promise<void>
  /** Whether this host links any machine, started or not */
  linksMachines?(): boolean
  autostart(id: string, on?: boolean): Promise<MachineAutostartResult>
  activity(id: string): Promise<HostActivity | null>
  /** That machine's "Allow auto from a linked computer", read or set over the link (#1273) */
  hubAuto(id: string, allowed?: boolean): Promise<'on' | 'off' | 'unreachable'>
  /** Every connected machine on an older release starts following this hub's version (#1508), as automatic updates went on */
  followHub?(): void
}

/** How a session reads a machine's "Allow auto from a linked computer" over its link (hub-auto.ts) */
export type ReadHubAuto = typeof readHubAuto

export type MachinesDeps = { readonly host: MachineFlowHost; readonly mail: MachineNotices }

/** The machines, built once for the host: the flow the Assistant's machine commands run, what other modules take of machines, and the host's links */
export type HostMachines = {
  readonly flow: MachineFlow
  readonly osOf: typeof osOf
  /** The links, made with what only the host holds (host-runtime.ts) */
  host(deps: MachinesHostDeps): MachinesHost
}
