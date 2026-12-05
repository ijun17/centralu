import type { RpcHandler, RoutedMachine } from './router.js'
import { SESSION_TEXTS } from '../tools/session-texts.js'
import { linkedSessions } from './linked-sessions.js'

/** The linked machines' reader with the texts the host plugs in (main.ts) */
export const linkedReader = (machines: () => Iterable<RoutedMachine>, route?: RpcHandler, options: { lookupMs?: number } = {}) =>
  linkedSessions(machines, route, { texts: SESSION_TEXTS, ...options })
