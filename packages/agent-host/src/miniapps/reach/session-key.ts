import type { SessionKind } from '@cc/protocol'
import type { MiniappRef } from '../rules/ref.js'

export type MiniappSessionKey = { id: string; kind: SessionKind; projectId: string | null; only?: MiniappRef }
