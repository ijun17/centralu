import { blockedOnQuestion, isAssistantKind, type SessionInfo } from '@cc/protocol'
import type { LinkedSessions, OrchestratedSession, RecallHit, SessionReads } from '../adapters/contract.js'
import type { AssistantSeatHost } from './assistant-seat.js'
import { listedProject } from './listed-project.js'
import { staleSessionHint } from './stale-session-id.js'
import { dedupeNearbyHits, takeInTurns, windowAround, windowAroundLines } from './snippet.js'
import { LINE_WINDOW_CHARS, asPredecessor, budgetOf, fitLines, lineText, sessionLines, type SessionLine } from './session-lines.js'
import { contextAt, labelOf, lastActiveOf, previewOf, timeOf } from './transcript-view.js'

/** The rows one read from an offset loads (#1186): a response's messages, merged into the one line it reads */
const OFFSET_READ_ROWS = 200

/** What the read rule judges of a session: a live row, or an archived or handed-off one as it was */
type SeatRow = Pick<SessionInfo, 'id' | 'kind' | 'projectId'>

/** No session reads an Assistant's conversation: it is the person's own talk with it (the role table's read rule) */
export const readable = (s: SeatRow) => !isAssistantKind(s.kind)

/** A refusal ends on the id it names, so the hint's sentences need a period before them */
export const hinted = (refusal: string, hint: string) => (hint ? `${refusal}.${hint}` : refusal)

export type SessionReadsHost = Pick<AssistantSeatHost, 'store' | 'meta' | 'linkedReader' | 'projectTrusted' | 'routedCards' | 'sessionTexts'>

/**
 * What a session reads of the others (design §6 "권한": every session but an Assistant's, archived ones too): their list, their
 * turns and past conversations, here and on the linked machines. `hubView`: what a hub's window reads of this host, with no
 * calling session and no links of its own.
 */
export function sessionReads(host: SessionReadsHost, callerId: string, hubView?: boolean): SessionReads {
  const assistantId = callerId
  const projects = () => new Map(host.store.projects.listProjects().map((p) => [p.id, p.name]))
  /** The links a seat reads through; a hub's view reads none. Asked when the call runs, as links are wired late */
  const linked = () => (hubView ? null : host.linkedReader())
  const ownProjectId = () => host.meta.get(assistantId)?.projectId ?? null
  /** Where the calling session's context last lost what came before (#974), or null; a hub's view has no caller */
  const ownCut = () => (assistantId && host.meta.has(assistantId) ? host.store.messages.lastContextCut(assistantId) : null)
  /** The sessions this one took over from (#1487), nearest first, archived ones included: its handoff lineage, read when the call runs */
  const ownLineage = (): string[] => (assistantId && host.meta.has(assistantId) ? host.store.handoffs.lineage(assistantId) : [])
  /** Another session that `readSession` reads: live or archived, never an Assistant's */
  const mayRead = (sessionId: string): boolean => {
    if (sessionId === assistantId) return false
    const target = host.meta.get(sessionId) ?? host.store.trash.trashedSession(sessionId)?.session
    return ownLineage().includes(sessionId) || (!!target && readable(target))
  }
  /** A machine's session as a seat may see it: null for an Assistant's, else whether its project is untrusted there */
  const remoteReadable = (reader: LinkedSessions, id: string): { untrusted: boolean } | null => {
    const facts = reader.readerFacts(id)
    return facts && { untrusted: !facts.trusted }
  }
  /** Said on every row of a project nobody trusted (#984): its text may be planted */
  const NOT_TRUSTED = ' (not trusted)'
  const markedProject = (projectId: string | null, names: Map<string, string>) =>
    listedProject(projectId, (id) => names.get(id)) + (projectId && names.has(projectId) && !host.projectTrusted(projectId) ? NOT_TRUSTED : '')
  const untrustedMark = () => (id: string) => !host.projectTrusted(id)
  const readError = (id: string) => hinted(`Not a session you can read: ${id}`, staleSessionHint(host, id, readable, () => true, 'read'))

  return {
    listSessions: async (opts) => {
      const byId = projects()
      /** The project asked for (#984): by name or id, here or as a machine's row names it */
      const wanted = opts?.project?.trim().toLowerCase()
      const inProject = (id: string | null, name: string) => !wanted || id?.toLowerCase() === wanted || name.toLowerCase() === wanted
      // Its own project's sessions first: the ones it most likely means (#984)
      const own = ownProjectId() ?? undefined
      const all = [...host.meta.values()]
      const ordered = own ? [...all.filter((s) => s.projectId === own), ...all.filter((s) => s.projectId !== own)] : all
      const mine: OrchestratedSession[] = ordered
        // Excludes itself — instructing itself would create a loop
        .filter((s) => s.id !== assistantId && readable(s) && inProject(s.projectId, s.projectId ? (byId.get(s.projectId) ?? '') : ''))
        .map((s) => ({
          sessionId: s.id,
          name: labelOf(host.store.messages, s),
          project: markedProject(s.projectId, byId),
          state: s.state,
          ...(blockedOnQuestion(s) ? { waitingOn: 'question' as const } : {}),
          ...(s.worktreeMerged ? { merged: true } : {}),
          // PR status (#76, stage 3) — what lets a manager tell "waiting on review" apart from "just still
          // in progress"
          ...(s.worktreePr ? { pr: { number: s.worktreePr.number, state: s.worktreePr.state } } : {}),
          tool: s.tool,
          preview: previewOf(host.store.messages, s.id),
          lastActive: lastActiveOf(host.store.messages, s.id),
          ...(s.interruption ? { interruption: s.interruption } : {}),
        }))
      const reader = linked()
      if (!reader) return mine
      const theirs: OrchestratedSession[] = []
      for (const row of await reader.list()) {
        const seen = remoteReadable(reader, row.sessionId)
        if (seen && inProject(null, row.project)) theirs.push(seen.untrusted ? { ...row, project: row.project + NOT_TRUSTED } : row)
      }
      return [...mine, ...theirs]
    },

    recall: async (query, limit) => {
      const byId = projects()
      /*
       * No limit: every hit (owner 12-05 Q5; the store's -1 is SQLite's "no limit"). With one, it fetches generously, dedupes
       * overlapping hits, then trims: trimming before dedupe would let `limit` get eaten by duplicates
       */
      const cap = limit ?? Infinity
      const fetched = (times: number) => (limit === undefined ? -1 : limit * times)
      const raw = host.store.messages.searchMessages(query, fetched(12))
      const cut = ownCut()
      const mine = raw.filter((h) => {
        // Its own words only earlier than its last compaction (#974): the model's context lost those and our record
        // did not. Later ones, or all of them with no compaction, are still in context and finding them is an echo
        if (h.sessionId === assistantId) return cut !== null && h.seq < cut
        const s = host.meta.get(h.sessionId)
        return s && readable(s)
      })
      // Its own project's hits first, each in its rank (#984): the ones it most likely means
      const own = ownProjectId()
      if (own) mine.sort((x, y) => Number(host.meta.get(y.sessionId)?.projectId === own) - Number(host.meta.get(x.sessionId)?.projectId === own))
      /*
       * Its handoff lineage, archived or not (#1487): the archive's index is dropped, so these are searched by their
       * messages, the nearest predecessor first. They are kept out of the other hits and come after them, each marked as
       * the predecessor's, but with a share of `limit` of their own: a common word fills the limit with live hits, and the
       * predecessor would never show.
       */
      const lineage = ownLineage()
      const earlier = dedupeNearbyHits(host.store.messages.searchSessions(lineage, query, fetched(4)))
      const live = dedupeNearbyHits(mine.filter((h) => !lineage.includes(h.sessionId)))
      const chosen = live.slice(0, cap - Math.min(earlier.length, cap >= 2 ? Math.max(1, Math.floor(cap / 4)) : 0))
      chosen.push(...earlier.slice(0, cap - chosen.length))
      const out: RecallHit[] = []
      // Asked at once, while this host's own search runs: each machine is a round trip
      const links = linked()
      const remote = links?.recall(query, limit)
      for (const h of chosen) {
        const s = host.meta.get(h.sessionId)
        const predecessor = lineage.includes(h.sessionId)
        if (predecessor) {
          // Live or in the archive (where the session row keeps its name and the trash record its project)
          const stored = s ?? host.store.trash.trashedSession(h.sessionId)?.session
          if (!stored) continue
          const projectId = s ? s.projectId : host.store.handoffs.projectOf(stored.id)
          out.push({
            sessionId: stored.id,
            session: `${labelOf(host.store.messages, stored)} (your predecessor${s ? '' : ', archived'})`,
            project: markedProject(projectId, byId),
            snippet: windowAroundLines(contextAt(host.store.messages, stored.id, h.seq, undefined, true), query, 160),
            seq: h.seq,
            at: timeOf(host.store.messages, h.sessionId, h.seq),
            predecessor: true,
          })
          continue
        }
        if (!s) continue
        const context = contextAt(host.store.messages, s.id, h.seq, s.id === assistantId && cut !== null ? cut : undefined)
        out.push({
          sessionId: s.id,
          session: s.id === assistantId ? `${labelOf(host.store.messages, s)} (this session, before compaction)` : labelOf(host.store.messages, s),
          project: markedProject(s.projectId, byId),
          // Cut from **the surrounding conversation**, not a single delta chunk (a chunk alone says
          // nothing); its own hit stops at its compaction (#974). Its lines are kept, so the mark of who wrote a message is
          // never one that a message's text wrote (#838)
          snippet: context ? windowAroundLines(context, query, 160) : windowAround(h.body, query, 160),
          seq: h.seq, // Passed as `around` to sessions read, it jumps straight to that spot
          at: timeOf(host.store.messages, h.sessionId, h.seq),
        })
      }
      if (!remote || !links) return { hits: out }
      /*
       * Each machine's hits in its own rank, taken in turns with this host's (#82 phase 4): ranks from two stores
       * do not compare, and appending would let the first source fill the limit before another is heard
       */
      const { hits, notSearched } = await remote
      const theirs = hits.map((list) =>
        list.flatMap((h) => {
          const seen = remoteReadable(links, h.sessionId)
          return !seen ? [] : seen.untrusted ? [{ ...h, project: h.project + NOT_TRUSTED }] : [h]
        }),
      )
      return { hits: takeInTurns([out, ...theirs], cap), ...(notSearched.length ? { notSearched } : {}) }
    },

    readSession: async (sessionId, limit = 40, opts) => {
      /*
       * Itself only at a recall hit from before its last compaction (#974), and only up to that point: the rest is
       * still in its context. A plain self-read would just echo it back.
       */
      const self = sessionId === assistantId
      const cut = self ? ownCut() : null
      const spot = opts?.around ?? opts?.from ?? opts?.before
      if (self && (cut === null || spot == null || spot >= cut)) {
        return {
          ok: false,
          error:
            cut === null ? 'Does not read itself: your conversation has not been compacted, so all of it is still in your context.'
            : 'Reads itself only before its last compaction, from a recall hit: search with recall, then pass that hit\'s seq as around.',
        }
      }
      // A linked machine's session is read there, by the machine that holds it (#82 phase 4)
      const reader = linked()
      if (!self && reader?.machineOf(sessionId)) {
        const seen = remoteReadable(reader, sessionId)
        if (!seen) return { ok: false, error: readError(sessionId) }
        const r = await reader.read(sessionId, limit, opts)
        return seen.untrusted && r.ok ? { ...r, untrusted: true } : r
      }
      /*
       * A session of its own handoff lineage (#1487), live or in the archive: readable whatever its project, and marked as
       * the predecessor's. The archive is read no further; any other session in it is refused here, as a missing one is
       */
      const inLineage = !self && ownLineage().includes(sessionId)
      const target = host.meta.get(sessionId)
      if (self ? !target : !mayRead(sessionId)) return { ok: false, error: readError(sessionId) }
      const state = target?.state ?? 'archived'
      // An archived session's project is in its trash record (the row's own is cleared)
      const targetProject = target ? target.projectId : host.store.handoffs.projectOf(sessionId)
      const mark = (ls: SessionLine[]): SessionLine[] => (inLineage ? asPredecessor(ls, sessionId) : ls)
      const readOn = hubView ? { viaHub: true } : {}

      /*
       * If `around` is given, reads near that point — the seq recall gave can just be passed
       * straight through. Without this, the state was "found it but cannot get there": recall only
       * gave a session id, `sessions` read only read the very end, and in the end the whole session had
       * to be pulled up and searched by eye.
       */
      /*
       * The read count is measured in messages (#66) — applying the old x8 correction from when a
       * row was a delta, unchanged, to today's merged rows would mean pulling up hundreds of messages.
       */
      const around = opts?.around
      /*
       * A line read from an offset (#1186): the one line that starts at `around`, built from its rows on with the same
       * merging as the plain read, from character `offset` on. A long answer cut in a plain read (or by ask_project's
       * cut) is read to its end this way; before, the middle of it could not be read back at all.
       */
      if (around != null && opts?.offset != null) {
        const from = host.store.messages.loadMessagesFrom(sessionId, around - 1, OFFSET_READ_ROWS)
        const line = mark(sessionLines(cut === null ? from : from.filter((r) => r.seq < cut), opts))[0]
        return {
          ok: true,
          state,
          ...(inLineage ? { predecessor: sessionId } : {}),
          ...(targetProject && untrustedMark()(targetProject) ? { untrusted: true } : {}),
          lines: line ? [lineText(line, host.sessionTexts, opts.offset, opts.maxChars === undefined ? LINE_WINDOW_CHARS : budgetOf(opts.maxChars), true)] : [],
        }
      }
      /*
       * A read on from where a budget stopped one (#1480): `before` the oldest line it showed, back; `from` the first it did
       * not, forward. The notes of a read name them, so following one shows nothing twice, as `around` (centred) did
       */
      const before = opts?.before
      const fromSeq = opts?.from
      const read = before != null
        ? host.store.messages.loadMessages(sessionId, limit * 2, before)
        : fromSeq != null
          ? host.store.messages.loadMessagesFrom(sessionId, fromSeq - 1, limit * 2)
          : around
        ? [
            ...host.store.messages.loadMessages(sessionId, limit, around + 1),
            ...host.store.messages.loadMessagesFrom(sessionId, around, limit),
          ]
        : host.store.messages.loadMessages(sessionId, limit * 2)
      const rows = cut === null ? read : read.filter((r) => r.seq < cut)
      const lines = mark(sessionLines(rows, opts))
      /** The line that contains the seq `around` points at — the window is cut to align with this */
      const at = around != null ? rows.find((r) => r.seq >= around)?.seq : undefined
      const anchor = at === undefined ? -1 : lines.findLastIndex((l) => l.seq <= at)
      /*
       * When `around` is given, the window is cut **centered on that spot**: cut from the tail, a read at the seq recall
       * pointed at would show only the window's trailing end, and the passage found could not be reached.
       */
      const start = around != null && anchor >= 0 ? Math.max(0, anchor - Math.floor(limit / 2)) : -1
      const picked = before != null ? lines.slice(-limit) : fromSeq != null ? lines.slice(0, limit) : start >= 0 ? lines.slice(start, start + limit) : lines.slice(-limit)
      // The cards of work this seat gave it (#676, docs/plans/mailbox.md §10.6.4): this read is where a directing seat finds them
      const cards = host.routedCards(sessionId, assistantId)
      return {
        ok: true,
        state,
        ...(inLineage ? { predecessor: sessionId } : {}),
        ...(targetProject && untrustedMark()(targetProject) ? { untrusted: true } : {}),
        // At most the call's budget in all (#1480), not 40 lines of 2,000 characters each
        lines: fitLines(picked, before != null ? 'back' : fromSeq != null ? 'forward' : start >= 0 && around != null ? { around: anchor - start } : 'back', budgetOf(opts?.maxChars), host.sessionTexts, readOn),
        ...(cards.length ? { cards } : {}),
      }
    },
  }
}
