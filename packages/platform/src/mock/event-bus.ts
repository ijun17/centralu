import type { NormalizedEvent } from '@cc/protocol/client'
import type { EventsPort, ConnectionState, Unsubscribe } from '../ports/index.js'
import { deliver } from '../deliver.js'

export type Emit = (event: NormalizedEvent) => void

export class EventBus {
  private handlers = new Set<(e: NormalizedEvent, id?: string) => void>()
  private connHandlers = new Set<(s: ConnectionState) => void>()

  broadcast(event: NormalizedEvent, id?: string): void {
    deliver(this.handlers, event, id)
  }

  setConnectionState(s: ConnectionState): void {
    deliver(this.connHandlers, s)
  }

  async dispose(): Promise<void> {
    this.handlers.clear()
    this.connHandlers.clear()
  }
  readonly events: Pick<EventsPort, 'subscribe' | 'onConnectionChange'> = {
    subscribe: (handler: (e: NormalizedEvent, id?: string) => void): Unsubscribe => {
      this.handlers.add(handler)
      return () => this.handlers.delete(handler)
    },
    onConnectionChange: (handler: (s: ConnectionState) => void): Unsubscribe => {
      this.connHandlers.add(handler)
      return () => this.connHandlers.delete(handler)
    },
  }
}
