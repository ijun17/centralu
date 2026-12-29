import type {
  AgentVersions,
  HostActivity,
  MachineInfo,
  MachineProbe,
  RemoteShell,
  SshHostList,
} from '@cc/protocol/client'

export type MachinesSlice = {
  machines: Record<string, MachineInfo>
  programsHeard: number
  machineAgentVersions: Record<string, AgentVersions>
  refreshMachines(): Promise<void>
  recoverMachine(machineId: string): Promise<void>
  addMachine(spec: { name: string; sshTarget: string; shell: RemoteShell; wslDistro?: string | null; command?: string | null }): Promise<MachineInfo>
  machineSshHosts(): Promise<SshHostList | null>
  probeMachine(sshTarget: string): Promise<MachineProbe | null>
  removeMachine(machineId: string): Promise<void>
  reconnectMachine(machineId: string): Promise<void>
  disconnectMachine(machineId: string): Promise<void>
  revokeMachineCredential(machineId: string, credentialId: string): Promise<void>
  setMachineAutoReconnect(machineId: string, autoReconnect: boolean): Promise<boolean>
  acceptMachineVersions(machineId: string): Promise<void>
  changeMachineInstall(machineId: string, kind: 'install' | 'update' | 'rollback' | 'uninstall', when?: 'idle' | 'now'): Promise<boolean>
  cancelMachineUpdate: (machineId: string) => Promise<void>
  setMachineAutostart(machineId: string, on: boolean): Promise<boolean>
  machineActivity(machineId: string): Promise<HostActivity | null>
  checkMachineAgentVersions(machineId: string, force?: boolean): Promise<void>
}
