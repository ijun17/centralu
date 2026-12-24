import { MACHINE_ID_RE, USER_APP_SCOPE } from '@cc/protocol'
import { rpcError } from '../../kernel/rpc-error.js'
import type { MiniappRef } from '../rules/ref.js'
import { originKey, type OriginMode, type ShownView } from './origin-servers.js'
import { viewDocumentFromResource } from './view-document.js'

export type RemoteViewDocument = { app: MiniappRef; uri: string; origin: OriginMode; resource: unknown }

export interface RemoteViews {
  document(instanceId: string): Promise<RemoteViewDocument>
}

const REMOTE_INSTANCE_ID = new RegExp(`^(${MACHINE_ID_RE.source.replace(/^\^|\$$/g, '')})\\.[A-Za-z0-9_-]{16,64}$`)

const REMOTE_DOC_TTL_MS = 15_000
const REMOTE_DOC_CAP = 64

export const isRemoteInstance = (instanceId: string): boolean => REMOTE_INSTANCE_ID.test(instanceId)

const remoteOriginKey = (machine: string, app: MiniappRef): string => (app.projectId !== null ? originKey(app) : `${machine}.${USER_APP_SCOPE}/${app.appId}`)

export class RemoteDocuments {
  private readonly docs = new Map<string, { shown: ShownView; at: number }>()

  constructor(private readonly remote: RemoteViews | null) {}

  async read(instanceId: string): Promise<ShownView> {
    const machine = REMOTE_INSTANCE_ID.exec(instanceId)?.[1]
    if (!machine || !this.remote) throw rpcError('This mini app view is not open')
    const d = await this.remote.document(instanceId)
    const app = { projectId: d.app.projectId ?? null, appId: d.app.appId }
    if (app.projectId !== null && !app.projectId.startsWith(`${machine}.`)) throw rpcError('This mini app view is not open')
    const shown: ShownView = {
      app,
      uri: d.uri,
      doc: viewDocumentFromResource(d.resource, d.uri),
      mode: d.origin === 'app' ? 'app' : 'opaque',
      key: remoteOriginKey(machine, app),
      own: false,
    }
    this.docs.delete(instanceId)
    this.docs.set(instanceId, { shown, at: Date.now() })
    while (this.docs.size > REMOTE_DOC_CAP) {
      const oldest = this.docs.keys().next().value
      if (oldest === undefined) break
      this.docs.delete(oldest)
    }
    return shown
  }

  async served(instanceId: string): Promise<ShownView | null> {
    const cached = this.docs.get(instanceId)
    if (cached && Date.now() - cached.at < REMOTE_DOC_TTL_MS) return cached.shown
    return this.read(instanceId).catch(() => null)
  }

  clear(): void {
    this.docs.clear()
  }
}
