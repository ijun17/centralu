import type { SessionsPort } from '../ports.js'
import type { LocalPortsHost } from '../local-ports.js'
import type { LinkedHost, LinkedHostHost } from './linked-host.js'
import type { linkedSessions } from './linked-sessions.js'
import type { RemoteAgents, RemoteAgentsHost } from './remote-agents.js'
import type { RemoteSessionsHost } from './remote-sessions.js'
import type { AcrossHost } from './sessions-across.js'
import type { SessionsModules } from '../other-modules.js'

export type { AcrossHost, LinkedHostHost, RemoteAgentsHost }
export type { AcrossRefusal, LinkedProject, LinkedSessions } from '../../kernel/linked-sessions.js'

export type SessionRemote = {
  readonly linkedHost: LinkedHost
  readonly remoteAgents: RemoteAgents
  across(remoteHost: Omit<RemoteSessionsHost, 'remote' | 'emit'>): SessionsPort
  reader: typeof linkedSessions
}

export type RemoteDeps = { readonly host: LinkedHostHost & RemoteAgentsHost & AcrossHost & LocalPortsHost; readonly modules: () => SessionsModules }
