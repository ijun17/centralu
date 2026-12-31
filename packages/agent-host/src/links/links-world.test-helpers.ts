import { APP_VERSION, PROTOCOL_VERSION, sessionLiveDefaults, type SessionInfo } from '@cc/protocol'
import { removeTree, tempRoot } from '../temp-dir.test-helpers.js'
import type { Store } from '../dev-services/store.js'
import { DirectTunnel, type ConnectionLine } from './tunnel.js'
import { verifierOf, type CredentialsRead, type KeyCredential } from '../lifecycle/serve-credentials.js'
import { hostLinkKey, type LinkKeyPair } from '../transport/link-keys.js'
import { answerKeyProve, HostSigningKey, type LinkAuth } from '../transport/link-proof.js'
import type { PendingProjectDelete, PendingProjectDeleteList, PendingSessionMark, PendingSessionMarkList } from './link-deps.js'

export const TOKEN = 'tok'

export const HUB_KEY = hostLinkKey('the key of a test hub')

export const hubEntry = (key = HUB_KEY, id = 'cccc3333'): KeyCredential => ({ id, label: 'hub:hub-mac-0123abcd', publicKey: key.publicKey.text, created: 7 })

export const hostKeyLine = (token = TOKEN, keyId = hubEntry().id) => ({ hostKey: hostLinkKey(token).publicKey.text, keyId })

export const authTo = (port: number, token = TOKEN): LinkAuth => ({ ...hostKeyLine(token), key: HUB_KEY, port })

export const takesHubKey = (token = TOKEN, keys = [hubEntry()]): CredentialsRead => {
  const full = [{ id: 'bbbb0000', label: 'window', verifier: verifierOf(token), created: 1, replaced: false }]
  return { full, open: full, unreadable: null, keys, openKeys: keys }
}

export const directTunnel = (line: () => ConnectionLine | Promise<ConnectionLine>, key: LinkKeyPair = HUB_KEY): DirectTunnel => new DirectTunnel(line, key)

export function tunnelThrough(port: number, line: () => ConnectionLine): DirectTunnel {
  const tunnel = directTunnel(line)
  const open = tunnel.open.bind(tunnel)
  tunnel.open = async () => ({ ...(await open()), url: `ws://127.0.0.1:${port}` })
  return tunnel
}

export function proofFrame(nonce: unknown, port: number): string {
  const answer = answerKeyProve({ signing: new HostSigningKey(TOKEN), nonce: String(nonce), keyId: hubEntry().id, entry: hubEntry(), address: `127.0.0.1:${port}` })
  if ('refused' in answer) throw new Error(answer.refused)
  return JSON.stringify({ kind: 'proof', nonce, mac: '', ...answer.fields })
}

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

export function heldSessionMarks(): PendingSessionMarkList {
  let held: readonly PendingSessionMark[] = []
  return { read: () => [...held], write: (list) => void (held = list) }
}

export const lineFor = (port: number, over: Partial<ConnectionLine> = {}): ConnectionLine => ({
  v: 1,
  port,
  ...hostKeyLine(),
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
    lastSeq: 0,
    createdAt: Date.now(),
    waitingSince: null,
    live: false,
    model: null,
    effort: null,
    verbosity: null,
    serviceTier: null,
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
