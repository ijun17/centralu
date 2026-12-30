import { z } from 'zod'
import { HostHandover, HostLogon } from './host-logon.js'
import { isSupportedVersion, MIN_SUPPORTED_VERSION } from './semver.js'

export const MACHINE_ID_RE = /^[a-z][a-z0-9-]{0,31}$/
export const MachineId = z.string().regex(MACHINE_ID_RE, 'Not a machine id')
export type MachineId = z.infer<typeof MachineId>

export const UNLINK_EFFECT = "its sessions and projects leave this computer's lists. Nothing on the machine changes."

export const UnreachedMachine = z.object({ machineId: z.string(), name: z.string() })
export type UnreachedMachine = z.infer<typeof UnreachedMachine>

export const MachineStatus = z.enum([
  'connecting',
  'connected',
  'unreachable',
  'away',
  'not_running',
  'versions_differ',
  'refused',
  'starting',
  'updating',
  'disconnected',
  'stopped',
])
export type MachineStatus = z.infer<typeof MachineStatus>

export const MachineSide = z.object({
  version: z.string(),
  protocolVersion: z.number().int(),
  dev: z.boolean().default(false),
  oldest: z.string().optional().catch(undefined),
})
export type MachineSide = z.infer<typeof MachineSide>

export const RemoteShell = z.enum(['posix', 'powershell', 'wsl'])
export type RemoteShell = z.infer<typeof RemoteShell>

export const MachineVersions = z.object({
  hub: MachineSide,
  remote: MachineSide,
  older: z.enum(['hub', 'remote']).nullable(),
  compatible: z.boolean(),
  accepted: z.boolean().default(false),
})
export type MachineVersions = z.infer<typeof MachineVersions>

export function versionHold({ hub, remote }: Pick<MachineVersions, 'hub' | 'remote'>): { side: 'hub' | 'remote'; minimum: string | null } | null {
  if (hub.protocolVersion !== remote.protocolVersion) return { side: hub.protocolVersion < remote.protocolVersion ? 'hub' : 'remote', minimum: null }
  const oldest = hub.oldest ?? MIN_SUPPORTED_VERSION
  if (!isSupportedVersion(remote.version, oldest)) return { side: 'remote', minimum: oldest }
  return remote.oldest && !isSupportedVersion(hub.version, remote.oldest) ? { side: 'hub', minimum: remote.oldest } : null
}

export const InstallSource = z.object({
  kind: z.literal('dev'),
  commit: z.string(),
  dirty: z.boolean().catch(false).default(false),
})
export type InstallSource = z.infer<typeof InstallSource>

export const InstalledVersion = z.object({
  version: z.string(),
  node: z.string(),
  source: InstallSource.optional().catch(undefined),
})
export type InstalledVersion = z.infer<typeof InstalledVersion>

export const MachineOperation = z.object({
  kind: z.enum(['install', 'update', 'rollback', 'uninstall', 'autostart']).catch('update'),
  step: z.string(),
  target: z.string().nullable().default(null),
  at: z.number(),
  count: z.number().optional(),
})
export type MachineOperation = z.infer<typeof MachineOperation>

export const MachineAutostart = z.object({
  on: z.boolean().catch(false),
  how: z.enum(['systemd', 'task']).nullable().catch(null),
  linger: z.boolean().nullable().catch(null).default(null),
})
export type MachineAutostart = z.infer<typeof MachineAutostart>

export const MachineReach = z.discriminatedUnion('reachable', [
  z.object({ reachable: z.literal(true) }),
  z.object({ reachable: z.literal(false), waitsForPerson: z.literal(true).optional(), attempt: z.string().optional() }),
])
export type MachineReach = z.infer<typeof MachineReach>

export const MachineInfo = z.object({
  id: MachineId,
  name: z.string(),
  sshTarget: z.string(),
  shell: RemoteShell.catch('posix').default('posix'),
  wslDistro: z.string().nullable().default(null),
  command: z.string().nullable().default(null),
  status: MachineStatus.catch('unreachable'),
  error: z.string().nullable().default(null),
  versions: MachineVersions.nullable().default(null),
  lastConnectedAt: z.number().nullable().default(null),
  nextAttemptAt: z.number().nullable().catch(null).default(null),
  localPort: z.number().int().nullable().default(null),
  sameLocalPort: z.boolean().default(false),
  hostStarted: z
    .object({
      how: z.enum(['detached', 'link_bound']).catch('detached'),
      at: z.number(),
      note: z.string().nullable().default(null),
    })
    .nullable()
    .catch(null)
    .default(null),
  install: z
    .object({
      managed: z.boolean().catch(false),
      current: InstalledVersion.nullable().catch(null),
      previous: InstalledVersion.nullable().catch(null),
    })
    .nullable()
    .catch(null)
    .default(null),
  operation: MachineOperation.nullable().catch(null).default(null),
  autostart: MachineAutostart.nullable().catch(null).default(null),
  elevated: z.boolean().nullable().catch(null).default(null),
  logon: HostLogon.nullable().catch(null).default(null),
  handover: HostHandover.nullable().catch(null).default(null),
  autoReconnect: z.boolean().catch(true).default(true),
  trashesFolders: z.boolean().optional().catch(undefined),
  reach: MachineReach.optional().catch(undefined),
  switchNote: z.string().nullable().catch(null).optional(),
  rollbackRefused: z.boolean().optional().catch(undefined),
  followHub: z
    .object({ version: z.string(), failed: z.string(), retryAt: z.number().nullable().catch(null) })
    .nullable()
    .optional()
    .catch(undefined),
  otherCredentials: z
    .array(
      z.object({
        id: z.string().max(16),
        label: z.string().max(80),
        created: z.number(),
        replaced: z.boolean().catch(false).default(false),
        hubsName: z.boolean().catch(false).default(false),
        gone: z.boolean().optional().catch(undefined),
      }),
    )
    .max(32)
    .nullable()
    .catch(null)
    .default(null),
  otherCredentialsMore: z.number().int().min(0).catch(0).default(0),
  ownCredentialGone: z.boolean().catch(false).default(false),
  credentialFileUnreadable: z.boolean().catch(false).default(false),
})
export type MachineInfo = z.infer<typeof MachineInfo>

export const MachineInstallResult = z.object({
  machine: MachineInfo,
  current: InstalledVersion,
  previous: InstalledVersion.nullable(),
  removed: z.array(z.string()).default([]),
  left: z.array(z.string()).default([]),
  note: z.string().optional(),
})
export type MachineInstallResult = z.infer<typeof MachineInstallResult>

export const MachineUninstallResult = z.object({ machine: MachineInfo, stopped: z.boolean() })
export type MachineUninstallResult = z.infer<typeof MachineUninstallResult>

export const MachineAutostartResult = z.object({ machine: MachineInfo, autostart: MachineAutostart })
export type MachineAutostartResult = z.infer<typeof MachineAutostartResult>

export const HostActivity = z.object({
  working: z.number().int().default(0),
  approvals: z.number().int().default(0),
  questions: z.number().int().default(0),
  background: z.number().int().default(0),
  terminals: z.number().int().default(0),
  commandRuns: z.number().int().default(0),
})
export type HostActivity = z.infer<typeof HostActivity>

export function turnsRunning(a: HostActivity | null | undefined): number {
  return a ? a.working + a.approvals + a.questions + a.background : 0
}

export const HostSessionRow = z.object({
  sessionId: z.string(),
  name: z.string(),
  project: z.string(),
  state: z.string(),
  tool: z.string(),
  merged: z.boolean().optional(),
  pr: z.object({ number: z.number(), state: z.string() }).optional(),
  preview: z.string().default(''),
  lastActive: z.string().optional(),
})
export type HostSessionRow = z.infer<typeof HostSessionRow>

export const HostReadSessionResult = z.object({
  state: z.string(),
  lines: z.array(z.string()),
  maxChars: z.number().int().optional(),
  name: z.string().optional(),
  trusted: z.boolean(),
})
export type HostReadSessionResult = z.infer<typeof HostReadSessionResult>

export const HostRecallHit = z.object({
  sessionId: z.string(),
  session: z.string(),
  project: z.string(),
  snippet: z.string(),
  seq: z.number(),
  at: z.string().optional(),
})
export type HostRecallHit = z.infer<typeof HostRecallHit>

export const SshHost = z.object({
  alias: z.string(),
  hostName: z.string().nullable().default(null),
  user: z.string().nullable().default(null),
  port: z.number().int().nullable().default(null),
  source: z.string().default(''),
  linked: z
    .array(
      z.object({
        machineId: MachineId,
        name: z.string(),
        shell: RemoteShell.catch('posix'),
        wslDistro: z.string().nullable().default(null),
      }),
    )
    .default([]),
})
export type SshHost = z.infer<typeof SshHost>

export const SshHostList = z.object({
  configFile: z.string(),
  hosts: z.array(SshHost),
  notes: z.array(z.string()).default([]),
})
export type SshHostList = z.infer<typeof SshHostList>

export const MachineProbe = z.object({
  sshTarget: z.string(),
  reachable: z.boolean(),
  os: z.enum(['posix', 'windows']).nullable().catch(null),
  windowsShell: z.enum(['cmd', 'powershell', 'pwsh', 'other']).nullable().catch(null).default(null),
  wslDistros: z.array(z.object({ name: z.string(), default: z.boolean().default(false) })).default([]),
  error: z.string().nullable().default(null),
})
export type MachineProbe = z.infer<typeof MachineProbe>
