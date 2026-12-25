import type { NormalizedEvent } from '@cc/protocol/client'
import type { ConnectionState, Platform } from '@cc/platform/ports'

export type ConnectionSlice = {
  platform: Platform | null
  connection: ConnectionState
  hostResyncs: number
  machineResyncs: Record<string, number>
  workspaceReady: boolean
  firstReadFailed: string | null
  attach(platform: Platform): Promise<void>
  dispatchEvent(e: NormalizedEvent, id?: string): void
  recoverAfterReconnect(resync?: boolean): Promise<void>
}
