import type { RpcHandler, RoutedMachine } from '../../links/router.js'
import { SESSION_TEXTS } from '../../tools/session-texts.js'
import { linkedSessions } from './linked-sessions.js'
import { linkPort } from '../../links/link-port.js'
import { PROJECT_HELPERS } from '../../projects/projects.test-helpers.js'
import { readHubAuto } from '../../machines/machines.test-helpers.js'

/** The linked machines' reader with the texts the host plugs in (main.ts) */
export const linkedReader = (machines: () => Iterable<RoutedMachine>, route?: RpcHandler, options: { lookupMs?: number } = {}) =>
  linkedSessions(linkPort(machines, route), { texts: SESSION_TEXTS, listedProject: PROJECT_HELPERS.listedProject, readHubAuto, ...options })
