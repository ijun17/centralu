import type { MiniappRef } from './ref.js'

export const RUN_META = 'centralu/runId'

export const BROKER_KEEPALIVE_MS = 10_000

export type CallOrigin = { kind: 'session'; sessionId: string } | { kind: 'view'; app: MiniappRef }
