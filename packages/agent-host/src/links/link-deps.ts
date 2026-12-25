import type { NormalizedEvent, StopMark } from '@cc/protocol'
import type { RemoteClientOptions } from './remote-client.js'
import type { RemoteSpec, Tunnel } from './tunnel.js'

export type MachineRecord = {
  id: string
  name: string
  sshTarget: string
  remote: RemoteSpec
  slot: number
  addedAt: number
  acceptedVersions: string | null
  autoReconnect?: boolean
  lastConnectedAt?: number
  revoked?: Record<string, number>
  mark?: string | null
}

export interface MachineRegistry {
  list(): MachineRecord[]
  add(record: Omit<MachineRecord, 'slot'>): MachineRecord
  remove(id: string): void
  setAcceptedVersions(id: string, key: string | null): void
  setAutoReconnect(id: string, autoReconnect: boolean): void
  setLastConnected?(id: string, at: number): void
  setRevoked?(id: string, revoked: Record<string, number>): void
  setMark?(id: string, mark: string | null): void
}

export type ReverseCalls = (machine: { id: string; name: string }, method: string, params: unknown, signal: AbortSignal) => Promise<unknown>

export type SessionPatch = readonly [sessionId: string, patch: Record<string, unknown>]

export interface HeadersMirror {
  read(machine: string, kind: 'sessions' | 'projects'): unknown[] | null
  session(machine: string, sessionId: string): unknown
  replace(machine: string, kind: 'sessions' | 'projects', list: unknown[]): void
  upsertSession(machine: string, session: Record<string, unknown>): void
  patchSession(machine: string, sessionId: string, patch: Record<string, unknown>): void
  patchSessions(machine: string, patches: readonly SessionPatch[]): void
  removeSession(machine: string, sessionId: string): void
  forget(machine: string): void
}

export type PendingProjectDelete = { machine: string; projectId: string; name: string; at: number }

export interface PendingProjectDeleteList {
  read(): PendingProjectDelete[]
  write(list: readonly PendingProjectDelete[]): void
}

export type PendingSessionMark = StopMark & { machine: string; sessionId: string; clear: boolean }

export interface PendingSessionMarkList {
  read(): PendingSessionMark[]
  write(list: readonly PendingSessionMark[]): void
}

export type LinkDeps = {
  broadcast: (event: NormalizedEvent) => void
  terminal: (frame: { terminalId: string; data?: string; exitCode?: number | null }) => void
  mirror: HeadersMirror
  registry: MachineRegistry
  tunnelFor: (record: MachineRecord) => Tunnel
  projectDeletes: PendingProjectDeleteList
  sessionMarks: PendingSessionMarkList
  tellPerson: (text: string, key: string) => void
  log?: (line: string) => void
  ownerOf?: (sessionId: string) => string | undefined
  hubSelf?: () => { id: string; name: string }
  reverse?: ReverseCalls
  deleteRetryMs?: number
  client?: Partial<RemoteClientOptions>
  retryMs?: [number, number]
  attemptWaitMs?: number
  callWaitMs?: number
  callWindowMs?: number
  stableMs?: number
}

