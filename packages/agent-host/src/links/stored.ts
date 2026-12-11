import type { Store } from '../dev-services/store.js'
import { isObj } from '../kernel/json-value.js'
import type { HeadersMirror, MachineRecord, MachineRegistry } from './links.js'
import type { ProjectOrder } from './router.js'
import type { LinkDeps, PendingProjectDelete, PendingProjectDeleteList, PendingSessionMark, PendingSessionMarkList } from './link-deps.js'
import { z } from 'zod'
import { readJsonList } from '../kernel/json.js'
import { hubSelfId } from './self-id.js'
import { hubKeyOf, SshTunnel } from './tunnel.js'

/**
 * The registry and the headers mirror in the hub's own store (v46, store/linked-machines.ts). One writer per store
 * (docs/plans/remote-hub.md §1): the hub writes what it heard about other machines into its own
 * store and nothing else; each machine stays authoritative for its own data.
 */

export function storeRegistry(store: Store): MachineRegistry {
  return {
    list: () => store.machines.listLinkedMachines(),
    add: (record: Omit<MachineRecord, 'slot'>) => store.machines.addLinkedMachine(record),
    remove: (id) => store.machines.removeLinkedMachine(id),
    setAcceptedVersions: (id, key) => store.machines.setLinkedMachineAcceptedVersions(id, key),
    setAutoReconnect: (id, on) => store.machines.setLinkedMachineAutoReconnect(id, on),
    setLastConnected: (id, at) => store.machines.setLinkedMachineSeen(id, at),
    setRevoked: (id, revoked) => store.machines.setLinkedMachineRevoked(id, revoked),
  }
}

/**
 * The tunnel each linked machine's link opens (main.ts's `tunnelFor`): ssh, pairing there under this hub's own key,
 * drawn from its id in the store (`hubSelfId`, #1405). Here rather than inline in main.ts so a test holds the
 * key to the id: a key from the data folder's path would give two hubs of one computer name and one path a single label
 */
export function tunnelsFor(store: Store, log: (line: string) => void): (record: MachineRecord) => SshTunnel {
  return (record) => new SshTunnel({ target: record.sshTarget, remote: record.remote, hubKey: hubKeyOf(hubSelfId(store)), log })
}

/**
 * What `new Links(...)` is given (main.ts), with everything the hub's own store decides made here: the registry, the
 * headers mirror, the tunnel (`tunnelsFor`) and the deletes owed to machines that were away (`storeProjectDeletes`).
 * main.ts cannot hand any of them in (the type leaves them out), so the key a tunnel pairs under is always drawn from the
 * store's id, and a test drives this very function (#1405)
 */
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

/** What `linkDepsFor` makes from the store, so main.ts never hands them in */
export type StoredLinkDeps = 'mirror' | 'registry' | 'tunnelFor' | 'projectDeletes' | 'sessionMarks'

const kindOf = (k: 'sessions' | 'projects') => (k === 'sessions' ? 'session' : 'project')

/** Rows without an id are not headers the hub can answer for; they are left out */
const withIds = (list: unknown[]) =>
  list.filter((x): x is { id: string } => isObj(x) && typeof x.id === 'string')

export function storeMirror(store: Store): HeadersMirror {
  return {
    read: (machine, kind) => store.machines.machineHeaders(machine, kindOf(kind)),
    replace: (machine, kind, list) => store.machines.replaceMachineHeaders(machine, kindOf(kind), withIds(list)),
    upsertSession: (machine, session) => {
      if (typeof session.id === 'string') store.machines.upsertMachineSession(machine, session as { id: string })
    },
    patchSession: (machine, sessionId, patch) => store.machines.patchMachineSession(machine, sessionId, patch),
    removeSession: (machine, sessionId) => store.machines.removeMachineSession(machine, sessionId),
    // The registry's removal takes the headers with the machine (store.removeLinkedMachine)
    forget: () => {},
  }
}

/**
 * The project order across machines (#734) in the hub's own store, as one setting: a key the previous build never reads,
 * so a host swap needs no migration. A value that cannot be read is no order at all, and the next drag writes a new one.
 */
const PROJECT_ORDER_KEY = 'hub.projectOrder'

export function storeProjectOrder(store: Store): ProjectOrder {
  return {
    read: () => readJsonList(store.settings.appSetting(PROJECT_ORDER_KEY), z.string()),
    write: (orderedIds) => store.settings.setAppSetting(PROJECT_ORDER_KEY, JSON.stringify(orderedIds)),
  }
}

/**
 * The deletes of projects the hub owes machines that were away (#2330, pending-project-deletes.ts), as one setting: a key
 * the previous build never reads, so a host swap needs no migration, and a delete kept by this build waits there until a
 * build that knows it runs again. An entry this build cannot read is not applied and stays in the row (`listSetting`).
 */
const PENDING_PROJECT_DELETES_KEY = 'hub.pendingProjectDeletes'

/** The Done marks owed to machines that were away (#2815, pending-session-marks.ts): a setting, as the deletes above */
const PENDING_SESSION_MARKS_KEY = 'hub.pendingSessionMarks'

export function storeSessionMarks(store: Store): PendingSessionMarkList {
  return store.settings.list<PendingSessionMark>(
    PENDING_SESSION_MARKS_KEY,
    (x) => typeof x.machine === 'string' && typeof x.sessionId === 'string' && typeof x.seq === 'number' && typeof x.clear === 'boolean',
  )
}

export function storeProjectDeletes(store: Store): PendingProjectDeleteList {
  return store.settings.list<PendingProjectDelete>(
    PENDING_PROJECT_DELETES_KEY,
    (x) => typeof x.machine === 'string' && typeof x.projectId === 'string' && typeof x.name === 'string' && typeof x.at === 'number',
  )
}
