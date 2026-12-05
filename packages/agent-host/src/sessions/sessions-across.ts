import type { LinkedSessions } from '../adapters/contract.js'
import type { SessionsPort, StartOutcome, StartPlace } from './ports.js'
import { localSessions, type LocalPortsHost } from './local-ports.js'
import { projectNamed, type ProjectLookupTexts } from './project-lookup.js'
import { remoteSessions, type RemoteSessionsHost } from './remote-sessions.js'
import { takeInTurns } from './snippet.js'

/** What picking the implementation reads: the caller's project, the projects here, the links, and how a project lookup's refusals are worded */
export type AcrossHost = {
  readonly meta: ReadonlyMap<string, { projectId: string | null }>
  readonly store: { projects: { listProjects(): readonly { id: string; name: string }[] } }
  readonly linkedReader: LinkedSessions | null
  readonly projectLookupTexts: ProjectLookupTexts
}

/**
 * The one sessions port the MCP module calls (design §10), over its two implementations: a session on a linked machine is the remote one's,
 * any other this computer's; a start goes to the remote one with a machine or into a linked machine's project. The project a start names is
 * looked up once, here, among this computer's projects and the linked machines' (`projectNamed`)
 */
export function sessionsAcross(host: AcrossHost & LocalPortsHost, remoteHost: RemoteSessionsHost): SessionsPort {
  const local = localSessions(host)
  const remote = remoteSessions(remoteHost)
  const of = (sessionId: string) => (host.linkedReader?.machineOf(sessionId) ? remote : local)
  return {
    directory: {
      ...local.directory,
      remote: () => remote.rows(),
      sidebar: async () => {
        const [here, there] = await Promise.all([local.sidebar(), remote.sidebar()])
        return { projects: [...here.projects, ...there.projects], sessions: [...here.sessions, ...there.sessions] }
      },
    },
    recall: async (caller, text, limit) => {
      // Asked at once, while this computer's own search runs: each machine is a round trip
      const [here, there] = await Promise.all([local.recall(caller, text, limit), remote.recall(caller, text, limit)])
      return { hits: takeInTurns([...here.lists, ...there.lists], limit ?? Infinity), ...(there.notSearched ? { notSearched: there.notSearched } : {}) }
    },
    read: (caller, sessionId, o) => of(sessionId).read(caller, sessionId, o),
    stop: (caller, sessionId) => of(sessionId).stop(caller, sessionId),
    archive: (caller, sessionId) => of(sessionId).archive(caller, sessionId),
    start: async (caller, o, consent) => {
      const place = await placeOf(host, caller, o.project?.trim(), consent)
      if ('state' in place) return place
      return (o.machine?.trim() || place.there ? remote : local).start(caller, o, place)
    },
    compact: local.compact,
  }
}

/** The project a start names (its caller's own when it names none), here or on a linked machine, or the lookup's refusal */
async function placeOf(host: AcrossHost, caller: string, ref: string | undefined, consent: (projectId: string) => boolean): Promise<StartPlace | Extract<StartOutcome, { state: 'refused' }>> {
  const own = host.meta.get(caller)?.projectId ?? null
  const projects = host.store.projects.listProjects()
  if (!ref) {
    const mine = projects.find((p) => p.id === own)
    return { here: mine ? { id: mine.id, name: mine.name } : null, consent: false }
  }
  const named = await projectNamed(ref, projects, host.linkedReader, host.projectLookupTexts)
  if (!named.ok) return { state: 'refused', text: named.error, ...(named.like ? { like: named.like } : {}) }
  if ('there' in named) return { here: null, there: named.there, consent: consent(named.there.id) }
  return { here: { id: named.here.id, name: named.here.name }, consent: named.here.id !== own && consent(named.here.id) }
}
