import { LinkedHost } from './linked-host.js'
import { linkedSessions } from './linked-sessions.js'
import { RemoteAgents } from './remote-agents.js'
import { sessionsAcross } from './sessions-across.js'
import type { RemoteDeps, SessionRemote } from './port.js'

export type { LinkedSessions, RemoteDeps, SessionRemote } from './port.js'
export { DECLARATIONS } from './rpc.js'

export function wire(deps: RemoteDeps): SessionRemote {
  const { host } = deps
  const mail = () => deps.modules().mail.view
  const remoteAgents = new RemoteAgents(host, deps.own, deps.modules)
  return {
    linkedHost: new LinkedHost(host, deps.own),
    remoteAgents,
    across: () =>
      sessionsAcross(host, deps.own, deps.modules, {
        reader: host.linkedReader,
        remote: () => remoteAgents,
        sessionTexts: host.sessionTexts,
        noLinks: host.remoteTexts.noLinks,
        address: (id) => mail().addressOf(id),
        ownIds: () => mail().ownIds(),
        hubs: () => mail().hubs(),
        emit: host.emit,
      }),
    reader: linkedSessions,
  }
}
