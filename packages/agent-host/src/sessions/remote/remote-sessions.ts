import type { NormalizedEvent } from '@cc/protocol'
import type { AcrossRefusal, LinkedSessions } from '../../kernel/linked-sessions.js'
import type { RecallMatch } from '../../kernel/linked-sessions.js'
import { listedSession, shortId, type SessionDirectory, type SessionRow } from '../../kernel/session-ref.js'
import { startOutcome } from '../local-ports.js'
import type { RemoteAgents } from './remote-agents.js'
import type { ActRefused, SessionsImpl } from '../ports.js'
import type { SessionTexts } from '../session-texts.js'
import { readArgsOf } from '../session-lines.js'
import { qualify, splitQualified } from '../../links/link-port.js'

export type RemoteSessionsHost = {
  reader(): LinkedSessions | null
  remote(): Pick<RemoteAgents, 'start' | 'archived' | 'of'>
  readonly sessionTexts: Pick<SessionTexts, 'notReadable' | 'notTrusted'>
  readonly noLinks: string
  address(sessionId: string): string | undefined
  ownIds?(): readonly string[]
  hubs?(): readonly { label: string; name: string }[]
  emit(e: NormalizedEvent): void
}

export function remoteSessions(host: RemoteSessionsHost): SessionsImpl & Pick<SessionDirectory, 'archived'> & { rows(): SessionRow[] } {
  const readable = (reader: LinkedSessions, id: string): { untrusted: boolean } | null => {
    const facts = reader.readerFacts(id)
    return facts && { untrusted: !facts.trusted }
  }
  const rows = (): ReturnType<LinkedSessions['mirrored']> => (host.reader()?.mirrored() ?? []).map((r) => ({ ...r, startedBy: host.remote().of(r.id)?.callerId ?? r.startedBy }))
  const named = (id: string) => ({ id, name: host.reader()?.mirrored().find((r) => r.id === id)?.name ?? id })
  const refused = (r: AcrossRefusal): ActRefused => ({ state: 'refused', said: r.said })
  return {
    rows,
    archived: (prefix) => {
      const machine = host.reader()?.machineOf(prefix)
      if (!machine || rows().some((r) => r.id.toLowerCase().startsWith(prefix))) return []
      return [{ id: prefix, name: shortId(prefix), project: null, state: 'unknown', machine, isAssistant: false, startedBy: host.remote().of(prefix)?.callerId ?? null }]
    },
    sidebar: async () => {
      const linked = await host.reader()?.projects()
      const all = rows()
      const byId = new Map(all.map((r) => [r.id, r]))
      const inProjectOf = (r: SessionRow) => (id: string) => byId.get(id)?.machine === r.machine && byId.get(id)?.project === r.project
      const hubProject = (r: SessionRow) => {
        const at = r.project === null ? null : splitQualified(r.id)
        return at && r.project !== null ? qualify(at.machine, r.project) : r.project
      }
      return {
        projects: (linked?.projects ?? []).map((p) => ({ id: p.id, name: p.name, machine: p.machine, machineId: p.machineId, trusted: p.trusted ?? null, ...(p.away ? { away: p.away } : {}), ...(p.placeOf ? { placeOf: p.placeOf } : {}) })),
        sessions: all.map(({ parentSessionId, lastActive, ...r }) => listedSession({ ...r, project: hubProject(r) }, parentSessionId, inProjectOf(r), lastActive ?? 0)),
      }
    },
    recall: async (_caller, text, limit) => {
      const reader = host.reader()
      if (!reader) return { lists: [] }
      const { hits, notSearched } = await reader.recall(text, limit)
      const lists = hits.map((list) =>
        list.flatMap((h): RecallMatch[] => {
          const seen = readable(reader, h.sessionId)
          return seen ? [{ sessionId: h.sessionId, seq: h.seq, read: () => (seen.untrusted ? { ...h, project: h.project + host.sessionTexts.notTrusted } : h) }] : []
        }),
      )
      return { lists, ...(notSearched.length ? { notSearched } : {}) }
    },
    read: async (_caller, sessionId, o) => {
      const reader = host.reader()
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
      return startOutcome(r, { project: place.there?.name ?? place.here?.name ?? null, machine: o.machine ?? place.there?.machine ?? null, worktree: !place.there })
    },
    stop: async (caller, sessionId) => {
      const reader = host.reader()
      if (!reader) return { state: 'refused', text: host.noLinks }
      const r = await reader.interrupt(sessionId, host.address(caller))
      return r.ok ? { state: 'done', session: named(sessionId) } : refused(r)
    },
    archive: async (_caller, sessionId, worktree) => {
      const reader = host.reader()
      if (!reader) return { state: 'refused', text: host.noLinks }
      const session = named(sessionId)
      const r = await reader.deleteSession(sessionId, worktree)
      if (!r.ok) return 'starred' in r ? { state: 'starred' } : refused(r)
      host.remote().archived(sessionId)
      return { state: 'done', session, ...(r.end?.folder ? { worktree: { folder: r.end.folder, reason: r.end.reason ?? '' } } : {}) }
    },
    archiveLosses: async (sessionId) => {
      const r = await host.reader()?.archiveLosses(sessionId)
      if (!r) return { state: 'refused', text: host.noLinks }
      return r.ok ? r.asks : refused(r)
    },
    worktreeStatus: async (sessionId) => {
      const r = await host.reader()?.worktreeStatus(sessionId)
      if (!r) return { state: 'refused', text: host.noLinks }
      return r.ok ? r.at : refused(r)
    },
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
