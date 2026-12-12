import type { NormalizedEvent } from '@cc/protocol'
import type { RemoteClientOptions } from './remote-client.js'
import type { RemoteSpec, Tunnel } from './tunnel.js'

/** One linked machine as the registry keeps it (store: `linked_machines`) */
export type MachineRecord = {
  id: string
  name: string
  sshTarget: string
  /** The remote's shell, and what runs in place of `centralu` there (tunnel.ts) */
  remote: RemoteSpec
  /** The machine's number for folding numeric ids (machine-ids.ts). Never reused while the row exists */
  slot: number
  addedAt: number
  /** The version pair the person chose to connect without aligning, if any (versions.ts) */
  acceptedVersions: string | null
  /** Auto reconnect (#1341); absent: on */
  autoReconnect?: boolean
  /** When the link was last up (#1398); absent: never, or a registry that does not keep it */
  lastConnectedAt?: number
  /**
   * Full credentials the person withdrew from this machine's row (#1712), by id and when (ms), kept while its host could still
   * hold a record of them (`REVOKED_KEPT_MS`), so they are not listed again after this hub restarts
   */
  revoked?: Record<string, number>
}

export interface MachineRegistry {
  list(): MachineRecord[]
  add(record: Omit<MachineRecord, 'slot'>): MachineRecord
  remove(id: string): void
  setAcceptedVersions(id: string, key: string | null): void
  setAutoReconnect(id: string, autoReconnect: boolean): void
  /** The link was up at this time (#1398), kept so "last connected" survives a restart; a registry may keep none */
  setLastConnected?(id: string, at: number): void
  /** The credentials withdrawn from the machine's row, whole (#1712); a registry may keep none */
  setRevoked?(id: string, revoked: Record<string, number>): void
}

/**
 * Answers a linked machine's call to this hub (#550): the machine is the link's own, never what the call says; `signal` fires
 * on withdrawal or link loss
 */
export type ReverseCalls = (machine: { id: string; name: string }, method: string, params: unknown, signal: AbortSignal) => Promise<unknown>

/**
 * What the hub last heard from a machine, for when it cannot ask (mirror.ts): session and project headers, never a conversation
 */
export interface HeadersMirror {
  read(machine: string, kind: 'sessions' | 'projects'): unknown[] | null
  replace(machine: string, kind: 'sessions' | 'projects', list: unknown[]): void
  upsertSession(machine: string, session: Record<string, unknown>): void
  patchSession(machine: string, sessionId: string, patch: Record<string, unknown>): void
  removeSession(machine: string, sessionId: string): void
  forget(machine: string): void
}

/** One delete the hub owes a machine (pending-project-deletes.ts): the project by the machine's own id, its name for the log and the notice, and when it was asked, which tells one delete of a project from a later one of the same */
export type PendingProjectDelete = { machine: string; projectId: string; name: string; at: number }

/** Where the hub keeps them, every machine's in one list (stored.ts) */
export interface PendingProjectDeleteList {
  read(): PendingProjectDelete[]
  write(list: readonly PendingProjectDelete[]): void
}

/**
 * A Done the person gave a row of a machine that was away (#2815): its read mark up to `seq`, and with `clear` the error it
 * showed cleared too. Owed until the machine took it (pending-session-marks.ts)
 */
export type PendingSessionMark = { machine: string; sessionId: string; seq: number; clear: boolean }

/** Where the hub keeps them, every machine's in one list (stored.ts) */
export interface PendingSessionMarkList {
  read(): PendingSessionMark[]
  write(list: readonly PendingSessionMark[]): void
}

export type LinkDeps = {
  /** Into the hub's own event log, under the hub's sequence numbers */
  broadcast: (event: NormalizedEvent) => void
  /** Into the hub's own terminal lane */
  terminal: (frame: { terminalId: string; data?: string; exitCode?: number | null }) => void
  mirror: HeadersMirror
  registry: MachineRegistry
  tunnelFor: (record: MachineRecord) => Tunnel
  /** The deletes of projects the hub owes machines that were away (#2330) */
  projectDeletes: PendingProjectDeleteList
  sessionMarks: PendingSessionMarkList
  /**
   * A notice in the person's Inbox (`MessageService.notice`), once per `key`: what the person asked for and a machine did not
   * do (#2330)
   */
  tellPerson: (text: string, key: string) => void
  log?: (line: string) => void
  /**
   * The hub's session a linked machine's session is a child of (#1038), by hub-side id; none when no session here started it.
   * Its rows reach the windows with that parent as `askedBy`
   */
  ownerOf?: (sessionId: string) => string | undefined
  /** This hub's id and name, offered to every machine (#550, `host.hubOffer`; absent, none is); its id tells its own places (#2677) */
  hubSelf?: () => { id: string; name: string }
  reverse?: ReverseCalls
  /** For tests: how long after a delete a machine failed the hub asks for it again (15 s when absent, #2330) */
  deleteRetryMs?: number
  /** For tests: the client's options beyond url and token */
  client?: Partial<RemoteClientOptions>
  /** Backoff between attempts while a machine is away; doubles up to the second value (2 s to 5 minutes when absent) */
  retryMs?: [number, number]
  /** For tests: how long a call waits for an attempt to connect that is under way (60 s when absent, #1341) */
  attemptWaitMs?: number
  /** For tests: how long a call that needs a machine which is down waits for the attempt it starts (10 s when absent, #1532) */
  callWaitMs?: number
  /** For tests: the window within which a machine takes at most one attempt started by a call (15 s when absent, #1532) */
  callWindowMs?: number
  /** For tests: how long a host stays up before the backoff starts over (60 s when absent, #1143) */
  stableMs?: number
}

