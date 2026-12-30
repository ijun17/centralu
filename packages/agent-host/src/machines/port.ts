import type { MachineAutostartResult, MachineInfo, MachineInstallResult, MachineProbe, MachineUninstallResult, RemoteShell, SshHostList } from '@cc/protocol'
import type { MachinesHost, MachinesHostDeps } from './host-runtime.js'
import type { ActivityRead, MachineFlow, MachineFlowHost, MachineNotices, StopChoice, osOf } from './machine-flow.js'

export type { MachineDeps } from './linked-machine-life.js'
export type { Links } from './links-registry.js'
export type { MachinesHost, MachinesHostDeps } from './host-runtime.js'
export type { MachineFlowHost, MachineSpec, MachineTexts } from './machine-flow.js'

export type MachinesPort = {
  list(): MachineInfo[]
  add(spec: { name: string; sshTarget: string; shell: RemoteShell; wslDistro?: string | null; command?: string | null; dataDir?: string | null }): Promise<MachineInfo>
  remove(id: string): Promise<void>
  reconnect(id: string, opts?: { start?: boolean }): MachineInfo
  disconnect(id: string): Promise<MachineInfo>
  revokeCredential(id: string, credentialId: string): Promise<MachineInfo>
  setAutoReconnect(id: string, autoReconnect: boolean): MachineInfo
  install(id: string): Promise<MachineInstallResult>
  update(id: string, opts?: StopChoice): Promise<MachineInstallResult>
  cancelUpdate(id: string): MachineInfo
  rollback(id: string, opts?: StopChoice): Promise<MachineInstallResult>
  uninstall(id: string, opts?: StopChoice): Promise<MachineUninstallResult>
  sshHosts(): Promise<SshHostList>
  probe(sshTarget: string): Promise<MachineProbe>
  offerHubSettings?(): Promise<void>
  linksMachines?(): boolean
  autostart(id: string, on?: boolean): Promise<MachineAutostartResult>
  activity(id: string): Promise<ActivityRead>
  followHub?(): void
}

export type MachinesDeps = { readonly host: MachineFlowHost; readonly mail: MachineNotices }

export type HostMachines = {
  readonly flow: MachineFlow
  readonly osOf: typeof osOf
  host(deps: MachinesHostDeps): MachinesHost
}
