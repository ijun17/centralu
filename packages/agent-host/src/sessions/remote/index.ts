import { LinkedHost } from './linked-host.js'
import { linkedSessions } from './linked-sessions.js'
import { RemoteAgents } from './remote-agents.js'
import { sessionsAcross } from './sessions-across.js'
import type { RemoteDeps, SessionRemote } from './port.js'

export type { AcrossHost, LinkedHostHost, LinkedSessions, RemoteAgentsHost, RemoteDeps, SessionRemote } from './port.js'
export { DECLARATIONS } from './rpc.js'

/** The linked machines' sessions, built once for the host (docs/architecture.md §2) */
export function wire(deps: RemoteDeps): SessionRemote {
  const remoteAgents = new RemoteAgents(deps.host, deps.modules)
  return {
    linkedHost: new LinkedHost(deps.host),
    remoteAgents,
    across: (remoteHost) => sessionsAcross(deps.host, deps.modules, { ...remoteHost, remote: () => remoteAgents, emit: (e) => deps.host.emit(e) }),
    reader: linkedSessions,
  }
}
