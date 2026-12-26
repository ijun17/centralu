import type { Store } from '../dev-services/store.js'
import { isObj } from '../kernel/json-value.js'
import type { HeadersMirror, MachineRecord, MachineRegistry } from './links.js'
import type { ProjectOrder } from './router.js'
import type { LinkDeps, PendingProjectDelete, PendingProjectDeleteList, PendingSessionMark, PendingSessionMarkList } from './link-deps.js'
import { z } from 'zod'
import { readJsonList } from '../kernel/json.js'
import { hubSelfId } from './self-id.js'
import { hubKeyOf, SshTunnel } from './tunnel.js'

export function storeRegistry(store: Store): MachineRegistry {
  return {
    list: () => store.machines.listLinkedMachines(),
    add: (record: Omit<MachineRecord, 'slot'>) => store.machines.addLinkedMachine(record),
    remove: (id) => store.machines.removeLinkedMachine(id),
    setAcceptedVersions: (id, key) => store.machines.setLinkedMachineAcceptedVersions(id, key),
    setAutoReconnect: (id, on) => store.machines.setLinkedMachineAutoReconnect(id, on),
    setLastConnected: (id, at) => store.machines.setLinkedMachineSeen(id, at),
    setRevoked: (id, revoked) => store.machines.setLinkedMachineRevoked(id, revoked),
    setMark: (id, mark) => store.machines.setLinkedMachineMark(id, mark),
  }
}

export function tunnelsFor(store: Store, log: (line: string) => void): (record: MachineRecord) => SshTunnel {
  return (record) => new SshTunnel({ target: record.sshTarget, remote: record.remote, hubKey: hubKeyOf(hubSelfId(store)), log })
}

export function linkDepsFor<T extends Omit<LinkDeps, StoredLinkDeps>>(store: Store, rest: T): T & LinkDeps {
  const log = rest.log ?? (() => {})
  return {
    ...rest,
    mirror: storeMirror(store),
    registry: storeRegistry(store),
    tunnelFor: tunnelsFor(store, log),
    projectDeletes: storeProjectDeletes(store),
    sessionMarks: storeSessionMarks(store),
  }
}

export type StoredLinkDeps = 'mirror' | 'registry' | 'tunnelFor' | 'projectDeletes' | 'sessionMarks'

const kindOf = (k: 'sessions' | 'projects') => (k === 'sessions' ? 'session' : 'project')

const withIds = (list: unknown[]) =>
  list.filter((x): x is { id: string } => isObj(x) && typeof x.id === 'string')

export function storeMirror(store: Store): HeadersMirror {
  return {
    read: (machine, kind) => store.machines.machineHeaders(machine, kindOf(kind)),
    session: (machine, sessionId) => store.machines.machineSession(machine, sessionId),
    replace: (machine, kind, list) => store.machines.replaceMachineHeaders(machine, kindOf(kind), withIds(list)),
    upsertSession: (machine, session) => {
      if (typeof session.id === 'string') store.machines.upsertMachineSession(machine, session as { id: string })
    },
    patchSession: (machine, sessionId, patch) => store.machines.patchMachineSession(machine, sessionId, patch),
    patchSessions: (machine, patches) => store.machines.patchMachineSessions(machine, patches),
    removeSession: (machine, sessionId) => store.machines.removeMachineSession(machine, sessionId),
    forget: () => {},
  }
}

const PROJECT_ORDER_KEY = 'hub.projectOrder'

export function storeProjectOrder(store: Store): ProjectOrder {
  return {
    read: () => readJsonList(store.settings.appSetting(PROJECT_ORDER_KEY), z.string()),
    write: (orderedIds) => store.settings.setAppSetting(PROJECT_ORDER_KEY, JSON.stringify(orderedIds)),
  }
}

const PENDING_PROJECT_DELETES_KEY = 'hub.pendingProjectDeletes'

const PENDING_SESSION_MARKS_KEY = 'hub.pendingSessionMarks'

export function storeSessionMarks(store: Store): PendingSessionMarkList {
  return store.settings.list<PendingSessionMark>(
    PENDING_SESSION_MARKS_KEY,
    (x) => typeof x.machine === 'string' && typeof x.sessionId === 'string' && typeof x.seq === 'number' && (x.at === undefined || typeof x.at === 'number') && typeof x.clear === 'boolean',
  )
}

export function storeProjectDeletes(store: Store): PendingProjectDeleteList {
  return store.settings.list<PendingProjectDelete>(
    PENDING_PROJECT_DELETES_KEY,
    (x) => typeof x.machine === 'string' && typeof x.projectId === 'string' && typeof x.name === 'string' && typeof x.at === 'number',
  )
}
