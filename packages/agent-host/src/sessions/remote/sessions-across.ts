import type { StartTexts } from '../start-facts.js'
import type { LinkedSessions } from '../../kernel/linked-sessions.js'
import { levelRefusal } from '../levels.js'
import type { SessionsPort, StartOutcome, StartPlace } from '../ports.js'
import { localSessions, type LocalPortsHost } from '../local-ports.js'
import type { ProjectLookupTexts } from '../../projects/port.js'
import { remoteSessions, type RemoteSessionsHost } from './remote-sessions.js'
import { takeInTurns } from '../snippet.js'
import type { SessionsModules } from '../other-modules.js'
import { agentStartGateError } from '../agent-start-gates.js'
import { ASSISTANT_PLACE } from '../start-agent-terms.js'

/** What picking the implementation reads: the caller's project and level, the projects here, the links, and how a project lookup's refusals are worded */
export type AcrossHost = { readonly startTexts: StartTexts } & {
  readonly meta: ReadonlyMap<string, { projectId: string | null; level?: number | null }>
  readonly store: { projects: { listProjects(): readonly { id: string; name: string }[] } }
  readonly linkedReader: LinkedSessions | null
  readonly projectLookupTexts: ProjectLookupTexts
}

/**
 * The one sessions port the MCP module calls (design §10), over its two implementations: a session on a linked machine is the remote one's,
 * any other this computer's; a start goes to the remote one with a machine or into a linked machine's project. The caller's level is checked
 * once, here, for every start: a session at the deepest level starts none anywhere (design §6, owner 12-05 Q1). The project a start names is
 * looked up once, here, among this computer's projects and the linked machines' (`projectNamed`)
 */
export function sessionsAcross(host: AcrossHost & LocalPortsHost, modules: () => Pick<SessionsModules, 'mail' | 'preferences' | 'projects'>, remoteHost: RemoteSessionsHost): SessionsPort {
  const local = localSessions(host, modules)
  const remote = remoteSessions(remoteHost)
  const of = (sessionId: string) => (host.linkedReader?.machineOf(sessionId) ? remote : local)
  return {
    directory: {
      ...local.directory,
      archived: (prefix) => [...local.directory.archived(prefix), ...remote.archived(prefix)],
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
    updateSettings: (sessionId, s, hand) => of(sessionId).updateSettings(sessionId, s, hand),
    start: async (caller, o) => {
      const me = host.meta.get(caller)
      const held = me && levelRefusal(me, modules().preferences.store.uiPreferences())
      if (held) return { state: 'refused', text: host.startTexts.levelHeld(held) }
      const ref = o.project?.trim()
      const place = ref ? await namedPlace(host, modules, ref) : ownPlace(host, caller)
      if ('state' in place) return place
      const r = await (o.machine?.trim() || place.there ? remote : local).start(caller, o, place)
      return ref && r.state === 'started' ? { ...r, top: true } : r
    },
    callerRefusal: (caller) => agentStartGateError(host, modules, caller, host.meta.get(caller)?.projectId ?? ASSISTANT_PLACE),
    compact: local.compact,
  }
}

/** create_sub's project: the caller's own, null for a session outside any project */
function ownPlace(host: AcrossHost, caller: string): StartPlace {
  const own = host.meta.get(caller)?.projectId ?? null
  const mine = host.store.projects.listProjects().find((p) => p.id === own)
  return { here: mine ? { id: mine.id, name: mine.name } : null }
}

/** create's project: the one named, here or on a linked machine, or the lookup's refusal */
async function namedPlace(host: AcrossHost, modules: () => Pick<SessionsModules, 'projects'>, ref: string): Promise<StartPlace | Extract<StartOutcome, { state: 'refused' }>> {
  const named = await modules().projects.projectNamed(ref, host.store.projects.listProjects(), host.linkedReader, host.projectLookupTexts)
  if (!named.ok) return { state: 'refused', text: named.error, ...(named.like ? { like: named.like } : {}) }
  return 'there' in named ? { here: null, there: named.there } : { here: { id: named.here.id, name: named.here.name } }
}
