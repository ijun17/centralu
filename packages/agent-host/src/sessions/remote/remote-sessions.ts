import type { NormalizedEvent } from '@cc/protocol'
import type { AcrossRefusal, LinkedSessions } from '../../kernel/linked-sessions.js'
import type { RecallHit } from '../../kernel/linked-sessions.js'
import { listedSession, shortId, type SessionDirectory, type SessionRow } from '../../kernel/session-ref.js'
import { startOutcome } from '../local-ports.js'
import type { RemoteAgents } from './remote-agents.js'
import type { ActOutcome, SessionsImpl } from '../ports.js'
import type { SessionTexts } from '../session-texts.js'
import { readArgsOf } from '../session-lines.js'
import { qualify, splitQualified } from '../../links/link-port.js'

/** What the linked machines' sessions are reached through: the links, the hub's record of the children it started there, and the words a read marks with */
export type RemoteSessionsHost = {
  reader(): LinkedSessions | null
  remote(): Pick<RemoteAgents, 'start' | 'archived' | 'of'>
  readonly sessionTexts: Pick<SessionTexts, 'notReadable' | 'notTrusted'>
  /** No machine is linked to this computer (`RemoteStartTexts.noLinks`) */
  readonly noLinks: string
  /** A session's mail address here, which a stop it makes on a machine is told by (W19); undefined while mail is not wired */
  address(sessionId: string): string | undefined
  emit(e: NormalizedEvent): void
}

/**
 * The linked machines' sessions (design §10 "세션 원격 구현"): the same calls as this computer's, through the tunnel to the machine that
 * holds each. Its rows are what the hub's mirror of each machine holds; an Assistant's on a machine is read by no one (§6 "권한")
 */
export function remoteSessions(host: RemoteSessionsHost): SessionsImpl & Pick<SessionDirectory, 'archived'> & { rows(): SessionRow[] } {
  /** A machine's session as a reader may see it: null for an Assistant's, else whether its project is untrusted there */
  const readable = (reader: LinkedSessions, id: string): { untrusted: boolean } | null => {
    const facts = reader.readerFacts(id)
    return facts && { untrusted: !facts.trusted }
  }
  // The hub names the parent of a child it started there (`LinkDeps.ownerOf`), which the machine's own row does not know
  const rows = (): ReturnType<LinkedSessions['mirrored']> => (host.reader()?.mirrored() ?? []).map((r) => ({ ...r, startedBy: host.remote().of(r.id)?.callerId ?? r.startedBy }))
  const named = (id: string) => ({ id, name: host.reader()?.mirrored().find((r) => r.id === id)?.name ?? id })
  const refused = (r: AcrossRefusal): ActOutcome => ({ state: 'refused', said: r.said })
  return {
    rows,
    /*
     * The machine's archive is not mirrored here, so an id of a linked machine that none of its mirrored sessions has stands for one it may
     * have archived: the call goes to the machine, which reads it from its archive or answers that it shares no such session (design §3
     * "보관된 세션도 읽기 가능"). What the hub does not know of it, its name and project, it does not claim (provisional (owner question))
     */
    archived: (prefix) => {
      const machine = host.reader()?.machineOf(prefix)
      if (!machine || rows().some((r) => r.id.toLowerCase().startsWith(prefix))) return []
      return [{ id: prefix, name: shortId(prefix), project: null, state: 'unknown', machine, isAssistant: false, startedBy: host.remote().of(prefix)?.callerId ?? null }]
    },
    sidebar: async () => {
      const linked = await host.reader()?.projects()
      const all = rows()
      const byId = new Map(all.map((r) => [r.id, r]))
      // The window's tree, among the sessions of the same project on the same machine
      const inProjectOf = (r: SessionRow) => (id: string) => byId.get(id)?.machine === r.machine && byId.get(id)?.project === r.project
      // Its project as the hub names it (`<machine>.<id>`), as the projects above are listed and the window has it
      const hubProject = (r: SessionRow) => {
        const at = r.project === null ? null : splitQualified(r.id)
        return at && r.project !== null ? qualify(at.machine, r.project) : r.project
      }
      return {
        projects: (linked?.projects ?? []).map((p) => ({ id: p.id, name: p.name, machine: p.machine, machineId: p.machineId, trusted: p.trusted ?? null, ...(p.away ? { away: p.away } : {}), ...(p.placeOf ? { placeOf: p.placeOf } : {}) })),
        // The star as the machine has it, and the last activity the mirror keeps (owner 12-05, option B), so its sessions order as this computer's do (W24)
        sessions: all.map(({ parentSessionId, lastActive, ...r }) => listedSession({ ...r, project: hubProject(r) }, parentSessionId, inProjectOf(r), lastActive ?? 0)),
      }
    },
    recall: async (_caller, text, limit) => {
      const reader = host.reader()
      if (!reader) return { lists: [] }
      const { hits, notSearched } = await reader.recall(text, limit)
      const lists = hits.map((list) =>
        list.flatMap((h): RecallHit[] => {
          const seen = readable(reader, h.sessionId)
          return !seen ? [] : seen.untrusted ? [{ ...h, project: h.project + host.sessionTexts.notTrusted }] : [h]
        }),
      )
      return { lists, ...(notSearched.length ? { notSearched } : {}) }
    },
    read: async (_caller, sessionId, o) => {
      const reader = host.reader()
      /*
       * One no longer among the machine's sessions was archived there (or never was one): the machine reads an archived session as this computer
       * does, and refuses any other (design §3 "보관된 세션도 읽기 가능"). Its name and its project's trust are the machine's answer (owner 12-05,
       * option A)
       */
      const gone = reader && !reader.mirrored().some((r) => r.id === sessionId)
      const seen = reader && (gone ? { untrusted: true } : readable(reader, sessionId))
      if (!reader || !seen) return { ok: false, error: host.sessionTexts.notReadable(sessionId) }
      const r = await reader.read(sessionId, ...readArgsOf(o))
      if (!r.ok) return r
      const { trusted, name, ...read } = r
      const untrusted = gone ? !trusted : seen.untrusted
      return { ...read, ...(gone && name ? { name } : {}), ...(untrusted ? { untrusted: true } : {}) }
    },
    start: async (caller, o, place) => {
      const r = await host.remote().start(caller, o, place)
      // create_sub's is in a new place of a project here, which is always a new worktree; create's in a linked project takes none (#2677)
      return startOutcome(r, { project: place.there?.name ?? place.here?.name ?? null, machine: o.machine ?? place.there?.machine ?? null, worktree: !place.there })
    },
    stop: async (caller, sessionId) => {
      const reader = host.reader()
      if (!reader) return { state: 'refused', text: host.noLinks }
      const r = await reader.interrupt(sessionId, host.address(caller))
      return r.ok ? { state: 'done', session: named(sessionId) } : refused(r)
    },
    /*
     * The machine's own archive (`agents.deleteSession` there), the one rule a local archive follows (design §6): its star refuses it there,
     * its worktree stays as a local archive leaves one, and an error (the machine unreachable, the star) is answered as it is
     */
    archive: async (_caller, sessionId) => {
      const reader = host.reader()
      if (!reader) return { state: 'refused', text: host.noLinks }
      const session = named(sessionId)
      const r = await reader.deleteSession(sessionId)
      if (!r.ok) return 'starred' in r ? { state: 'starred' } : refused(r)
      host.remote().archived(sessionId)
      return { state: 'done', session }
    },
    // Changed there, through the router, as the window's own call would (#82 phase 4); the trace here is the same as a local change's
    updateSettings: async (sessionId, s, hand) => {
      const reader = host.reader()
      if (!reader) return { ok: false, error: host.noLinks }
      const bySession = hand === 'assistant' ? undefined : hand.session
      const r = await reader.updateSettings(sessionId, s, bySession)
      if (!r.ok) return r
      host.emit({ type: 'settings_changed', sessionId, model: r.info.model, effort: r.info.effort, verbosity: r.info.verbosity, serviceTier: r.info.serviceTier, ...(bySession ? { bySession } : {}) })
      return { ok: true, ...(r.info.applied === 'after_turn' ? { deferred: true } : {}) }
    },
  }
}
