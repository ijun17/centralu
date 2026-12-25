import { setImmediate as turnOfTheLoop } from 'node:timers/promises'
import type { SessionsModules } from './other-modules.js'
import type { SessionTexts } from './session-texts.js'
import { blockedOnQuestion, isAssistantKind, type SessionInfo } from '@cc/protocol'
import type { SessionReads } from './ports.js'
import type { RecallMatch } from '../kernel/linked-sessions.js'
import { staleSessionHint } from './stale-session-id.js'
import { dedupeNearbyHits, windowAround, windowAroundLines } from './snippet.js'
import { asPredecessor, budgetOf, fitLines, sessionLines, type SessionLine } from './session-lines.js'
import { contextAt, labelOf, lastActiveOf, payloadText, previewOf, timeOf } from './transcript-view.js'
import type { SessionCore } from './session-core.js'

type SeatRow = Pick<SessionInfo, 'id' | 'kind' | 'projectId'>

export const readable = (s: SeatRow) => !isAssistantKind(s.kind)

export const hinted = (refusal: string, hint: string) => (hint ? `${refusal}.${hint}` : refusal)

export type SessionReadsHost = Pick<SessionCore, 'meta' | 'store'> & { readonly sessionTexts: SessionTexts }

let lastTurn: Promise<void> = Promise.resolve()
const turnOfItsOwn = () => (lastTurn = lastTurn.then(() => turnOfTheLoop()))

async function eachInItsTurn<T>(slices: Iterable<readonly T[]>): Promise<T[]> {
  const all: (readonly T[])[] = []
  await turnOfItsOwn()
  for (const slice of slices) {
    all.push(slice)
    await turnOfItsOwn()
  }
  return all.flat()
}

export function sessionReads(host: SessionReadsHost, modules: () => Pick<SessionsModules, 'projects'>, callerId: string, hubView?: boolean): SessionReads {
  const assistantId = callerId
  const projects = () => new Map(host.store.projects.listProjects().map((p) => [p.id, p.name]))
  const ownProjectId = () => host.meta.get(assistantId)?.projectId ?? null
  const ownLineage = (): string[] => (assistantId && host.meta.has(assistantId) ? host.store.handoffs.lineage(assistantId) : [])
  const mayRead = (sessionId: string): boolean => {
    if (sessionId === assistantId) return true
    const target = host.meta.get(sessionId) ?? host.store.trash.trashedSession(sessionId)?.session
    return ownLineage().includes(sessionId) || (!!target && readable(target))
  }
  const NOT_TRUSTED = host.sessionTexts.notTrusted
  const markedProject = (projectId: string | null, names: Map<string, string>) =>
    modules().projects.listedProject(projectId, (id) => names.get(id)) + (projectId && names.has(projectId) && !modules().projects.registry.projectTrusted(projectId) ? NOT_TRUSTED : '')
  const untrustedMark = () => (id: string) => !modules().projects.registry.projectTrusted(id)
  function* searchedIn(sessionIds: readonly string[], query: string) {
    for (const id of sessionIds) yield host.store.messages.searchSession(id, query)
  }
  const readError = (id: string) => hinted(host.sessionTexts.notReadable(id), staleSessionHint(host, id, readable, () => true, 'read'))

  return {
    listSessions: async (opts) => {
      const byId = projects()
      const wanted = opts?.project?.trim().toLowerCase()
      const inProject = (id: string | null, name: string) => !wanted || id?.toLowerCase() === wanted || name.toLowerCase() === wanted
      const own = ownProjectId() ?? undefined
      const all = [...host.meta.values()]
      const ordered = own ? [...all.filter((s) => s.projectId === own), ...all.filter((s) => s.projectId !== own)] : all
      return ordered
        .filter((s) => s.id !== assistantId && readable(s) && inProject(s.projectId, s.projectId ? (byId.get(s.projectId) ?? '') : ''))
        .map((s) => ({
          sessionId: s.id,
          name: labelOf(host.store.messages, s),
          project: markedProject(s.projectId, byId),
          state: s.state,
          ...(blockedOnQuestion(s) ? { waitingOn: 'question' as const } : {}),
          ...(s.worktreeMerged ? { merged: true } : {}),
          ...(s.worktreePr ? { pr: { number: s.worktreePr.number, state: s.worktreePr.state } } : {}),
          tool: s.tool,
          preview: previewOf(host.store.messages, s.id),
          lastActive: lastActiveOf(host.store.messages, s.id),
          ...(s.interruption ? { interruption: s.interruption } : {}),
        }))
    },

    recall: async (query, limit) => {
      const cap = limit ?? Infinity
      const found = (await eachInItsTurn(host.store.messages.matchedPlaces(query))).sort((x, y) => x.rank - y.rank).slice(0, cap * 12)
      const lineage = ownLineage()
      const earlier = dedupeNearbyHits((await eachInItsTurn(searchedIn(lineage, query))).slice(0, cap * 4))
      const byId = projects()
      const own = ownProjectId()
      const mine = found.filter((h) => {
        const s = host.meta.get(h.sessionId)
        return !!s && !lineage.includes(s.id) && (s.id === assistantId || readable(s))
      })
      if (own) mine.sort((x, y) => Number(host.meta.get(y.sessionId)?.projectId === own) - Number(host.meta.get(x.sessionId)?.projectId === own))
      const live = dedupeNearbyHits(mine)
      const chosen: Pick<RecallMatch, 'sessionId' | 'seq'>[] = live.slice(0, cap - Math.min(earlier.length, cap >= 2 ? Math.max(1, Math.floor(cap / 4)) : 0))
      chosen.push(...earlier.slice(0, cap - chosen.length))
      return {
        hits: chosen.flatMap(({ sessionId, seq }): RecallMatch[] => {
          const s = host.meta.get(sessionId)
          const predecessor = lineage.includes(sessionId)
          const stored = s ?? (predecessor ? host.store.trash.trashedSession(sessionId)?.session : undefined)
          if (!stored) return []
          return [{
            sessionId,
            seq,
            read: () => {
              const label = labelOf(host.store.messages, stored)
              const context = contextAt(host.store.messages, sessionId, seq, predecessor)
              return {
                sessionId,
                session: predecessor ? host.sessionTexts.predecessor(label, !s) : label,
                project: markedProject(s ? s.projectId : host.store.handoffs.projectOf(sessionId), byId),
                snippet: context || predecessor ? windowAroundLines(context, query, 160) : windowAround(payloadText(host.store.messages.loadMessagesFrom(sessionId, seq - 1, 1)[0]?.payload), query, 160),
                seq,
                at: timeOf(host.store.messages, sessionId, seq),
                ...(predecessor ? { predecessor: true } : {}),
              }
            },
          }]
        }),
      }
    },

    readSession: async (sessionId, limit = 40, opts) => {
      const inLineage = ownLineage().includes(sessionId)
      const target = host.meta.get(sessionId)
      if (!mayRead(sessionId)) return { ok: false, error: readError(sessionId) }
      const state = target?.state ?? 'archived'
      const targetProject = target ? target.projectId : host.store.handoffs.projectOf(sessionId)
      const mark = (ls: SessionLine[]): SessionLine[] => (inLineage ? asPredecessor(ls, sessionId) : ls)
      const readOn = hubView ? { viaHub: true } : {}

      const around = opts?.around
      const before = opts?.before
      const fromSeq = opts?.from
      const rows = before != null
        ? host.store.messages.loadMessages(sessionId, limit * 2, before)
        : fromSeq != null
          ? host.store.messages.loadMessagesFrom(sessionId, fromSeq - 1, limit * 2)
          : around
        ? [
            ...host.store.messages.loadMessages(sessionId, limit, around + 1),
            ...host.store.messages.loadMessagesFrom(sessionId, around, limit),
          ]
        : host.store.messages.loadMessages(sessionId, limit * 2)
      const lines = mark(sessionLines(rows, opts))
      const at = around != null ? rows.find((r) => r.seq >= around)?.seq : undefined
      const anchor = at === undefined ? -1 : lines.findLastIndex((l) => l.seq <= at)
      const start = around != null && anchor >= 0 ? Math.max(0, anchor - Math.floor(limit / 2)) : -1
      const picked = before != null ? lines.slice(-limit) : fromSeq != null ? lines.slice(0, limit) : start >= 0 ? lines.slice(start, start + limit) : lines.slice(-limit)
      return {
        ok: true,
        state,
        ...(inLineage ? { predecessor: sessionId } : {}),
        ...(targetProject && untrustedMark()(targetProject) ? { untrusted: true } : {}),
        lines: fitLines(picked, before != null ? 'back' : fromSeq != null ? 'forward' : start >= 0 && around != null ? { around: anchor - start } : 'back', budgetOf(opts?.maxChars), host.sessionTexts, readOn),
      }
    },
  }
}
