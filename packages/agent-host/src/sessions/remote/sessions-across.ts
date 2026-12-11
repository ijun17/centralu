import type { StartTexts } from '../start-facts.js'
import type { LinkedSessions } from '../../kernel/linked-sessions.js'
import { levelRefusal } from '../levels.js'
import type { SessionsPort, StartOutcome, StartPlace } from '../ports.js'
import { localSessions, type LocalPortsHost } from '../local-ports.js'
import type { ProjectLookupTexts } from '../../projects/port.js'
import { remoteSessions, type RemoteSessionsHost } from './remote-sessions.js'
import { takeInTurns } from '../snippet.js'
import type { SessionsModules } from '../other-modules.js'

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
    updateSettings: (caller, sessionId, s, byAssistant) => of(sessionId).updateSettings(caller, sessionId, s, byAssistant),
    start: async (caller, o, anywhere) => {
      const me = host.meta.get(caller)
      const held = me && levelRefusal(me, modules().preferences.store.uiPreferences())
      if (held) return { state: 'refused', text: host.startTexts.levelHeld(held) }
      const place = await placeOf(host, modules, caller, o.project?.trim(), anywhere)
      if ('state' in place) return place
      return (o.machine?.trim() || place.there ? remote : local).start(caller, o, place)
    },
    compact: local.compact,
  }
}

/**
 * The project a start names (its caller's own when it names none), here or on a linked machine, or the lookup's refusal. Naming its own
 * project here, by name or id, is naming none (owner 12-06): no machine's project of that name makes it ambiguous. A caller that starts only
 * in its own project (owner 12-05 B-21) is refused another project here; a linked machine's project named stays with its own as `here`, and
 * the remote start checks that it is a checkout of it
 */
async function placeOf(host: AcrossHost, modules: () => Pick<SessionsModules, 'projects'>, caller: string, ref: string | undefined, anywhere: boolean): Promise<StartPlace | Extract<StartOutcome, { state: 'refused' }>> {
  const own = host.meta.get(caller)?.projectId ?? null
  const projects = host.store.projects.listProjects()
  const mine = projects.find((p) => p.id === own)
  const ownPlace = mine ? { id: mine.id, name: mine.name } : null
  if (!ref || (ownPlace && modules().projects.matchProjects(ref, [{ ...ownPlace, machine: null, machineId: null }]).length)) return { here: ownPlace, anywhere }
  const named = await modules().projects.projectNamed(ref, projects, host.linkedReader, host.projectLookupTexts)
  if (!named.ok) return { state: 'refused', text: named.error, ...(named.like ? { like: named.like } : {}) }
  if ('there' in named) return { here: anywhere ? null : ownPlace, there: named.there, anywhere }
  if (!anywhere && named.here.id !== own) return { state: 'refused', text: host.startTexts.otherProject(named.here.name) }
  return { here: { id: named.here.id, name: named.here.name }, anywhere }
}
