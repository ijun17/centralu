import type {
  MachineAutostartResult,
  MachineInfo,
  MachineInstallResult,
  MachineUninstallResult,
  MachineProbe,
  HostActivity,
  RemoteShell,
  SshHostList,
} from '@cc/protocol/client'

export interface MachinesPort {
  list(): Promise<MachineInfo[]>
  add(spec: { name: string; sshTarget: string; shell: RemoteShell; wslDistro?: string | null; command?: string | null }): Promise<MachineInfo>
  sshHosts(): Promise<SshHostList>
  probe(sshTarget: string): Promise<MachineProbe>
  remove(machineId: string): Promise<void>
  reconnect(machineId: string): Promise<MachineInfo>
  disconnect(machineId: string): Promise<MachineInfo>
  revokeCredential(machineId: string, credentialId: string): Promise<MachineInfo>
  setAutoReconnect(machineId: string, autoReconnect: boolean): Promise<MachineInfo>
  acceptVersions(machineId: string): Promise<MachineInfo>
  install(machineId: string): Promise<MachineInstallResult>
  update(machineId: string, opts?: { when?: 'idle' | 'now' }): Promise<MachineInstallResult>
  cancelUpdate(machineId: string): Promise<MachineInfo>
  rollback(machineId: string): Promise<MachineInstallResult>
  uninstall(machineId: string): Promise<MachineUninstallResult>
  autostart(machineId: string, on?: boolean): Promise<MachineAutostartResult>
  activity(machineId: string): Promise<HostActivity | null>
  hubAuto(machineId: string, allowed?: boolean): Promise<'on' | 'off' | 'unreachable'>
}
