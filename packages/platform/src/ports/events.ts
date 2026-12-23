import type { NormalizedEvent } from '@cc/protocol/client'
import type { ConnectionState, Unsubscribe } from './common.js'

export interface EventsPort {
  subscribe(handler: (event: NormalizedEvent, id?: string) => void): Unsubscribe
  onConnectionChange(handler: (state: ConnectionState) => void): Unsubscribe
  onTerminalOutput(handler: (e: { terminalId: string; data: string }) => void): Unsubscribe
  onTerminalExit(handler: (e: { terminalId: string; exitCode: number | null }) => void): Unsubscribe
  listeners(): Record<string, number>
}
