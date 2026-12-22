import { APP_VERSION, PROTOCOL_VERSION, sessionLiveDefaults, type SessionInfo } from '@cc/protocol'
import { removeTree, tempRoot } from '../temp-dir.test-helpers.js'
import type { Store } from '../dev-services/store.js'
import type { ConnectionLine } from './tunnel.js'
import { hostProof } from '../transport/host-proof.js'
import type { LinkDeps, PendingProjectDelete, PendingProjectDeleteList, PendingSessionMark, PendingSessionMarkList } from './link-deps.js'

export const TOKEN = 'tok'

export const proofFrame = (nonce: unknown): string => JSON.stringify({ kind: 'proof', nonce, mac: hostProof(TOKEN, String(nonce)) })

export const cleanups: (() => Promise<void> | void)[] = []
export async function runCleanups(): Promise<void> {
  for (const c of cleanups.splice(0).reverse()) await c()
}

export function folder(): string {
  const d = tempRoot('cc-links-')
  cleanups.push(() => removeTree(d))
  return d
}

export function heldProjectDeletes(): PendingProjectDeleteList {
  let held: readonly PendingProjectDelete[] = []
  return { read: () => [...held], write: (list) => void (held = list) }
}

export const nothingOwed = (): Pick<LinkDeps, 'projectDeletes' | 'sessionMarks' | 'tellPerson'> => ({
  projectDeletes: heldProjectDeletes(),
  sessionMarks: heldSessionMarks(),
  tellPerson: () => {},
})

export function heldSessionMarks(): PendingSessionMarkList {
  let held: readonly PendingSessionMark[] = []
  return { read: () => [...held], write: (list) => void (held = list) }
}

export const lineFor = (port: number, over: Partial<ConnectionLine> = {}): ConnectionLine => ({
  v: 1,
  port,
  token: TOKEN,
  version: APP_VERSION,
  protocolVersion: PROTOCOL_VERSION,
  dataDir: '/remote',
  hostRunning: true,
  ...over,
})

export function seedSession(
  store: Store,
  projectId: string | null,
  id: string,
  kind: SessionInfo['kind'] = 'worker',
  externalId: string | null = null,
  over: Partial<SessionInfo> = {},
) {
  store.sessions.upsertSession({
    id,
    projectId,
    kind,
    tool: 'claude',
    externalId,
    name: id,
    autoNamed: false,
    state: 'idle',
    lastReadSeq: 0,
    lastSeq: 0,
    createdAt: Date.now(),
    waitingSince: null,
    live: false,
    model: null,
    effort: null,
    verbosity: null,
    serviceTier: null,
    permissionPreset: 'ask',
    importedFrom: null,
    worktree: null,
    parentSessionId: null,
    scopeSessionIds: kind === 'coordinator' ? ['worker1'] : null,
    roleAppend: null,
    appId: null,
    level: 1,
    ...sessionLiveDefaults(),
    ...over,
  })
}
