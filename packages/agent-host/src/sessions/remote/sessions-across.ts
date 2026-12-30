import type { StartTexts } from '../start-facts.js'
import type { LinkedSessions } from '../../kernel/linked-sessions.js'
import { levelRefusal } from '../levels.js'
import type { HookPort } from '../hooks.js'
import type { SessionsPort, StartOutcome, StartPlace } from '../ports.js'
import { localSessions, type LocalPortsHost, type LocalPortsOwn } from '../local-ports.js'
import type { ProjectLookupTexts } from '../../projects/port.js'
import { remoteSessions, type RemoteSessionsHost } from './remote-sessions.js'
import { takeInTurns } from '../snippet.js'
import { lossesText } from '../../kernel/tool-answers.js'
import type { SessionsModules } from '../other-modules.js'
import type { SessionAppWiring } from '../session-app-wiring.js'
import { agentStartGateError } from '../agent-start-gates.js'
import { ASSISTANT_PLACE } from '../start-agent-terms.js'

export type AcrossOwn = LocalPortsOwn & { readonly apps: Pick<SessionAppWiring, 'lateTexts'> }

export type AcrossHost = { readonly hook: HookPort } & { readonly startTexts: StartTexts } & {
  readonly meta: ReadonlyMap<string, { projectId: string | null; level?: number | null }>
  readonly store: { projects: { listProjects(): readonly { id: string; name: string }[] } }
  linkedReader: () => LinkedSessions | null
  readonly projectLookupTexts: ProjectLookupTexts
}

export function sessionsAcross(host: AcrossHost & LocalPortsHost, own: () => AcrossOwn, modules: () => Pick<SessionsModules, 'mail' | 'preferences' | 'projects'>, remoteHost: RemoteSessionsHost): SessionsPort {
  const local = localSessions(host, own, modules)
  const remote = remoteSessions(remoteHost)
  const of = (sessionId: string) => (host.linkedReader()?.machineOf(sessionId) ? remote : local)
  return {
    directory: {
      ...local.directory,
      archived: (prefix) => [...local.directory.archived(prefix), ...remote.archived(prefix)],
      remote: () => remote.rows(),
      ownIds: () => remoteHost.ownIds?.() ?? [],
      hubs: () => remoteHost.hubs?.() ?? [],
      sidebar: async () => {
        const [here, there] = await Promise.all([local.sidebar(), remote.sidebar()])
        return { projects: [...here.projects, ...there.projects], sessions: [...here.sessions, ...there.sessions] }
      },
    },
    recall: async (caller, text, limit) => {
      const [here, there] = await Promise.all([local.recall(caller, text, limit), remote.recall(caller, text, limit)])
      return { hits: takeInTurns([...here.lists, ...there.lists], limit ?? Infinity), ...(there.notSearched ? { notSearched: there.notSearched } : {}) }
    },
    read: (caller, sessionId, o) => of(sessionId).read(caller, sessionId, o),
    stop: (caller, sessionId) => of(sessionId).stop(caller, sessionId),
    archive: (caller, sessionId, worktree) => of(sessionId).archive(caller, sessionId, worktree),
    worktreeLosses: async (sessionId) => {
      const at = await of(sessionId).worktreeStatus(sessionId)
      if (at && 'state' in at) return at
      return at && !at.stays ? lossesText(at) : null
    },
    updateSettings: (sessionId, s, hand) => of(sessionId).updateSettings(sessionId, s, hand),
    start: async (caller, o) => {
      const me = host.meta.get(caller)
      const held = me && levelRefusal(me, modules().preferences.store.uiPreferences())
      if (held) return { state: 'refused', text: host.startTexts.levelHeld(held) }
      const ref = o.project?.trim()
      const place = ref ? await namedPlace(host, modules, ref) : ownPlace(host, caller)
      if ('state' in place) return place
      const machine = o.machine?.trim() || (place.there?.machine ?? null)
      const project = place.here?.id ?? place.there?.id ?? null
      const asking = host.hook(
        'session.start',
        { id: null, project, kind: 'worker', tool: o.tool ?? null },
        { by: 'agent', askedBy: caller, worktree: o.worktree === true, machine },
      )
      const said = asking ? await asking : null
      if (said?.refused) return { state: 'refused', text: said.refused }
      const r = await (machine !== null || place.there ? remote : local).start(caller, { ...o, startTexts: said?.parts ?? [] }, place)
      if (r.state !== 'started') return r
      own().apps.lateTexts.wait(r.session.id, said?.late ?? [], { project, hadInput: true })
      const note = [r.note, ...(said?.missed ?? [])].filter(Boolean).join(' ')
      return { ...r, ...(note ? { note } : {}), ...(ref ? { top: true } : {}) }
    },
    callerRefusal: (caller) => agentStartGateError(host, modules, caller, host.meta.get(caller)?.projectId ?? ASSISTANT_PLACE),
    compact: local.compact,
  }
}

function ownPlace(host: AcrossHost, caller: string): StartPlace {
  const own = host.meta.get(caller)?.projectId ?? null
  const mine = host.store.projects.listProjects().find((p) => p.id === own)
  return { here: mine ? { id: mine.id, name: mine.name } : null }
}

async function namedPlace(host: AcrossHost, modules: () => Pick<SessionsModules, 'projects'>, ref: string): Promise<StartPlace | Extract<StartOutcome, { state: 'refused' }>> {
  const named = await modules().projects.projectNamed(ref, host.store.projects.listProjects(), host.linkedReader(), host.projectLookupTexts)
  if (!named.ok) return { state: 'refused', text: named.error, ...(named.like ? { like: named.like } : {}) }
  return 'there' in named ? { here: null, there: named.there } : { here: { id: named.here.id, name: named.here.name } }
}
