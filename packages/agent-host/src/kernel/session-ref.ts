import { sidebarParentOf, displayName } from '@cc/protocol'
import { trustedJsonText } from './json-value.js'
import { find } from './find.js'
import type { AcrossFact } from './across-fact.js'

/*
 * How every tool names a session (docs/agent-host/tool-profiles.md "Naming a session"): by its id, whole or as its short
 * form, and shows it as `"name" (short id)`, which reads back. A name where an id goes runs nothing: it is answered with
 * the sessions of that name, so a guess never sends work to the wrong session.
 */

/** A session as the tools see it: here or on a linked machine (`machine` set, `id` then `<machine>.<uuid>`), live or archived */
export type SessionRow = {
  id: string
  name: string
  project: string | null
  state: string
  machine?: string | null
  archived?: boolean
  isAssistant: boolean
  /** The session that started it */
  startedBy: string | null
  /** The person's star (#2633): no session archives it until it is taken off */
  starred?: boolean
}

/** A project as a heading: this computer's or a linked machine's */
export type ProjectRow = {
  id: string
  name: string
  /** The name of the linked machine it is on, and that machine's id; null for this computer's */
  machine: string | null
  machineId: string | null
  /** null when its machine does not say */
  trusted: boolean | null
  /** Why its machine could not be asked just now, as a fact the tools word, so its sessions are what was last known */
  away?: AcrossFact
  /** A place of this computer's project (`LinkedProject.placeOf`): its sessions are listed in that project (#2677) */
  placeOf?: string
}

/** A session as the list places it */
export type ListedSession = SessionRow & {
  /** Its parent in the sidebar's tree (`sidebarParentOf`), among the sessions of its project */
  parent: string | null
  /** When it last said or did something, in ms; 0 when unknown */
  lastActive: number
  starred: boolean
}

/**
 * A session as `sessions find` lists it, here or on a linked machine: its parent by the window's own rule (`sidebarParentOf`),
 * a worktree session's holder before the session that started it, among the sessions of its project on its machine (`inList`),
 * so the window and the agents draw one tree
 */
export function listedSession(row: SessionRow, parentSessionId: string | null, inList: (id: string) => boolean, lastActive: number): ListedSession {
  return { ...row, parent: sidebarParentOf({ id: row.id, parentSessionId, askedBy: row.startedBy }, inList), lastActive, starred: row.starred === true }
}

/** What resolving reads: the sessions here, the archive, the linked machines' mirror and the handoff record */
export type SessionDirectory = {
  /** Live sessions here, the Assistant's included */
  here(): readonly SessionRow[]
  /**
   * Archived sessions whose id starts with `prefix`: here, or for a linked machine's prefix (`<machine>.<id>`) the one it names, which the
   * hub cannot list: that machine answers for it (its archive, or that it shares no such session)
   */
  archived(prefix: string): readonly SessionRow[]
  /** The linked machines' sessions their mirror holds */
  remote(): readonly SessionRow[]
  /** The live session a handed-off one went to, or null */
  heir(id: string): string | null
  /** The projects here and on linked machines, and the live sessions placed as the sidebar places them: what `sessions find` lists */
  sidebar(): Promise<{ projects: ProjectRow[]; sessions: ListedSession[] }>
}

/** Characters of a session's UUID its short id keeps */
export const SHORT_ID_CHARS = 8

const UUID_PART = /^[0-9a-f-]+$/i
const FULL_ID_CHARS = 36

/** Whether `whole`, a session's full id, is the one `given` names as results show an id, whole or short, read as `resolve` reads it (any case) */
export function idCompletes(given: string, whole: string): boolean {
  const g = given.toLowerCase()
  return whole.length === FULL_ID_CHARS && UUID_PART.test(whole) && (g.length === SHORT_ID_CHARS || g.length === FULL_ID_CHARS) && UUID_PART.test(g) && whole.toLowerCase().startsWith(g)
}

/** `9b3e10f2`, or `lab.9b3e10f2` for a session on another machine */
export function shortId(id: string): string {
  const dot = id.lastIndexOf('.')
  return dot < 0 ? id.slice(0, SHORT_ID_CHARS) : `${id.slice(0, dot)}.${id.slice(dot + 1, dot + 1 + SHORT_ID_CHARS)}`
}

/**
 * `p_3f2a91c0`: a project's id as every answer shows it and takes it back (design §13 W24), on any machine: `p_` tells it from a
 * session's id. The first characters of its own id, after the machine's id a linked machine's carries
 */
export function projectShortId(p: Pick<ProjectRow, 'id'>): string {
  const own = p.id.slice(p.id.lastIndexOf('.') + 1)
  return `p_${own.slice(0, SHORT_ID_CHARS)}`
}

/** `web-shop (p_3f2a91c0)`: how every answer shows a project (design §6 "찾기 결과", W24) */
export function projectLabel(p: Pick<ProjectRow, 'id' | 'name'>): string {
  return `${displayName(p.name, 80)} (${projectShortId(p)})`
}

/** `"dev: mail" (9b3e10f2)`: how every answer and notice shows a session */
export function sessionLabel(s: Pick<SessionRow, 'id' | 'name'>): string {
  return `${trustedJsonText(displayName(s.name || 'Untitled', 80))} (${shortId(s.id)})`
}

/** One line of a list of sessions: its label, state and project */
export function sessionLine(s: SessionRow): string {
  return `${sessionLabel(s)} · ${s.archived ? 'archived' : s.state}${s.project ? ` · ${s.project}` : ''}${s.machine ? ` · on ${s.machine}` : ''}`
}

export type Resolved =
  | { ok: true; session: SessionRow; heir?: SessionRow }
  | { ok: false; why: 'name' | 'ambiguous' | 'unknown'; word: string; candidates: SessionRow[] }

/**
 * What `word` names among the sessions `reads` lets the caller see: an id as results show it, whole or short (another machine's
 * under its machine's prefix; design §4 resolve), here, archived or on a linked machine; a handed-off one with the session
 * that took over. Any other word, a name or part of an id, is answered with the sessions it may mean. A session out of view
 * is answered as one nobody had
 */
export function resolve(dir: SessionDirectory, word: string, reads: (s: SessionRow) => boolean): Resolved {
  const w = word.trim()
  const dot = w.lastIndexOf('.')
  const [machine, idPart] = dot > 0 ? [w.slice(0, dot), w.slice(dot + 1)] : [null, w]
  const whole = idPart.length > SHORT_ID_CHARS
  if ((idPart.length === SHORT_ID_CHARS || idPart.length === FULL_ID_CHARS) && UUID_PART.test(idPart)) {
    const p = idPart.toLowerCase()
    // One rule for an id here and another machine's: the live sessions of its place, then its archive
    const live = machine === null ? dir.here().filter((s) => !s.machine) : dir.remote().filter((s) => s.id.toLowerCase().startsWith(`${machine.toLowerCase()}.`))
    const pool = [...live, ...dir.archived(machine === null ? p : `${machine}.${p}`)]
    const own = (s: SessionRow) => s.id.slice(s.id.lastIndexOf('.') + 1).toLowerCase()
    const hits = pool.filter((s) => reads(s) && (whole ? own(s) === p : own(s).startsWith(p)))
    const [only] = hits
    if (hits.length > 1) return { ok: false, why: 'ambiguous', word: w, candidates: hits }
    if (!only) return { ok: false, why: 'unknown', word: w, candidates: [] }
    const heirId = only.archived ? dir.heir(only.id) : null
    const heir = heirId ? dir.here().find((s) => s.id === heirId && reads(s)) : undefined
    return { ok: true, session: only, ...(heir ? { heir } : {}) }
  }
  const named = find(w, [...dir.here(), ...dir.remote()].filter(reads), (s) => [s.name, shortId(s.id)])
  return { ok: false, why: 'name', word: w, candidates: named }
}

/** Why a word named no one session, and the sessions it may have meant */
export function unresolvedText(r: Extract<Resolved, { ok: false }>): string {
  const list = r.candidates.map((s) => `- ${sessionLine(s)}`).join('\n')
  if (r.why === 'ambiguous') return `${r.candidates.length} sessions have an id starting ${trustedJsonText(r.word)}:\n${list}`
  if (r.why === 'unknown') return `no session you can see has the id ${trustedJsonText(r.word)}.`
  return r.candidates.length
    ? `a session is named by its id. Sessions matching ${trustedJsonText(r.word)}:\n${list}`
    : `a session is named by its id, and no session you can see matches ${trustedJsonText(r.word)}.`
}
