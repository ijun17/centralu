import type { SessionsPort } from '../ports.js'
import type { LocalPortsHost } from '../local-ports.js'
import type { LinkedHost, LinkedHostHost } from './linked-host.js'
import type { linkedSessions } from './linked-sessions.js'
import type { RemoteAgents, RemoteAgentsHost } from './remote-agents.js'
import type { RemoteSessionsHost } from './remote-sessions.js'
import type { AcrossHost } from './sessions-across.js'
import type { SessionsModules } from '../other-modules.js'

export type { AcrossHost, LinkedHostHost, RemoteAgentsHost }
export type { AcrossRefusal, LinkedProject, LinkedSessions, Outcome, ProjectNeed } from './linked-sessions.js'

/** The linked machines' sessions as the core and the assembly take them (docs/architecture.md §2) */
export type SessionRemote = {
  readonly linkedHost: LinkedHost
  readonly remoteAgents: RemoteAgents
  /** The sessions port over this host and the linked machines (`sessionsAcross`), with the children above */
  across(remoteHost: Omit<RemoteSessionsHost, 'remote' | 'emit'>): SessionsPort
  /** The reads and acts on the linked machines' sessions, through the links' port (`linkedSessions`) */
  reader: typeof linkedSessions
}

export type RemoteDeps = { readonly host: LinkedHostHost & RemoteAgentsHost & AcrossHost & LocalPortsHost; readonly modules: () => SessionsModules }
