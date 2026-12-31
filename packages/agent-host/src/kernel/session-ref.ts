import { sidebarParentOf, sidebarProjectOf, displayName, saidState, type CardFacts } from '@cc/protocol'
import { trustedJsonText } from './json-value.js'
import { find } from './find.js'
import { call, FILL } from './call-shape.js'
import type { AcrossFact } from './across-fact.js'

export type SessionRow = CardFacts & {
  id: string
  name: string
  project: string | null
  state: string
  machine?: string | null
  archived?: boolean
  isAssistant: boolean
  startedBy: string | null
  starred?: boolean
}

export type ProjectRow = {
  id: string
  name: string
  machine: string | null
  machineId: string | null
  trusted: boolean | null
  away?: AcrossFact
  placeOf?: string
}

type PlacedRow = Pick<ProjectRow, 'id' | 'machine' | 'machineId' | 'placeOf'>

export const projectKey = (id: string | null, machine: string | null | undefined) => `${machine ?? ''}|${id ?? ''}`

export function placesInto(projects: readonly PlacedRow[]): Map<string, string> {
  const listed = new Set(projects.map((p) => projectKey(p.id, p.machine)))
  const into = new Map<string, string>()
  const firstPlaces = new Map<string, string>()
  for (const p of projects) {
    const own = projectKey(p.id, p.machine)
    if (p.placeOf === undefined) continue
    const drawn = sidebarProjectOf(own, projectKey(p.placeOf, null), (k) => listed.has(k))
    const sameProject = projectKey(p.placeOf, p.machineId)
    const first = firstPlaces.get(sameProject)
    if (drawn !== own) into.set(own, drawn)
    else if (first) into.set(own, first)
    else firstPlaces.set(sameProject, own)
  }
  return into
}

export const projectsToName = <P extends PlacedRow>(projects: readonly P[], into: ReadonlyMap<string, string> = placesInto(projects)): P[] => projects.filter((p) => !into.has(projectKey(p.id, p.machine)))

export type ListedSession = SessionRow & {
  parent: string | null
  lastActive: number
  starred: boolean
}

export function listedSession(row: SessionRow, parentSessionId: string | null, inList: (id: string) => boolean, lastActive: number): ListedSession {
  return { ...row, parent: sidebarParentOf({ id: row.id, parentSessionId, askedBy: row.startedBy }, inList), lastActive, starred: row.starred === true }
}

export type SessionDirectory = {
  here(): readonly SessionRow[]
  archived(prefix: string): readonly SessionRow[]
  remote(): readonly SessionRow[]
  ownIds?(): readonly string[]
  hubs?(): readonly { label: string; name: string }[]
  heir(id: string): string | null
  sidebar(): Promise<{ projects: ProjectRow[]; sessions: ListedSession[] }>
}

export const SHORT_ID_CHARS = 8

const UUID_PART = /^[0-9a-f-]+$/i
const FULL_ID_CHARS = 36

export function idCompletes(given: string, whole: string): boolean {
  const g = given.toLowerCase()
  return whole.length === FULL_ID_CHARS && UUID_PART.test(whole) && (g.length === SHORT_ID_CHARS || g.length === FULL_ID_CHARS) && UUID_PART.test(g) && whole.toLowerCase().startsWith(g)
}

export function shortId(id: string): string {
  const dot = id.lastIndexOf('.')
  return dot < 0 ? id.slice(0, SHORT_ID_CHARS) : `${id.slice(0, dot)}.${id.slice(dot + 1, dot + 1 + SHORT_ID_CHARS)}`
}

export function projectShortId(p: Pick<ProjectRow, 'id'>): string {
  const own = p.id.slice(p.id.lastIndexOf('.') + 1)
  return `p_${own.slice(0, SHORT_ID_CHARS)}`
}

export function projectLabel(p: Pick<ProjectRow, 'id' | 'name'>): string {
  return `${displayName(p.name, 80)} (${projectShortId(p)})`
}

export function sessionLabel(s: Pick<SessionRow, 'id' | 'name'>): string {
  return `${trustedJsonText(displayName(s.name || 'Untitled', 80))} (${shortId(s.id)})`
}

export function sessionLine(s: SessionRow): string {
  return `${sessionLabel(s)} · ${s.archived ? 'archived' : saidState(s)}${s.project ? ` · ${s.project}` : ''}${s.machine ? ` · on ${s.machine}` : ''}`
}

export type Resolved =
  | { ok: true; session: SessionRow; heir?: SessionRow }
  | { ok: false; why: 'name' | 'ambiguous' | 'unknown'; word: string; candidates: SessionRow[] }
  | { ok: false; why: 'on_hub'; word: string; hub: string; candidates: SessionRow[] }

export function resolve(dir: SessionDirectory, word: string, reads: (s: SessionRow) => boolean): Resolved {
  const w = word.trim()
  const dot = w.lastIndexOf('.')
  const [given, idPart] = dot > 0 ? [w.slice(0, dot), w.slice(dot + 1)] : [null, w]
  const whole = idPart.length > SHORT_ID_CHARS
  if ((idPart.length === SHORT_ID_CHARS || idPart.length === FULL_ID_CHARS) && UUID_PART.test(idPart)) {
    const p = idPart.toLowerCase()
    const ownPrefix = given !== null && dir.ownIds?.().some((id) => id.toLowerCase() === given.toLowerCase()) === true
    const own = (s: SessionRow) => s.id.slice(s.id.lastIndexOf('.') + 1).toLowerCase()
    const idMatches = (s: SessionRow) => (whole ? own(s) === p : own(s).startsWith(p))
    const matching = (pool: readonly SessionRow[]) => pool.filter((s) => reads(s) && idMatches(s))
    const herePool = given === null || ownPrefix ? [...dir.here().filter((s) => !s.machine), ...dir.archived(p)].filter(idMatches) : []
    const hereHits = matching(herePool)
    const prefixed = given === null ? [] : matching([...dir.remote().filter((s) => s.id.toLowerCase().startsWith(`${given.toLowerCase()}.`)), ...dir.archived(`${given}.${p}`)])
    const hits = given === null && herePool.length === 0 ? matching(dir.remote()) : [...hereHits, ...prefixed]
    const [only] = hits
    if (hits.length > 1) return { ok: false, why: 'ambiguous', word: w, candidates: hits }
    const hub = given === null ? undefined : dir.hubs?.().find((h) => h.label.toLowerCase() === given.toLowerCase())
    if (!only && hub) return { ok: false, why: 'on_hub', word: w, hub: hub.name, candidates: [] }
    if (!only) return { ok: false, why: 'unknown', word: w, candidates: [] }
    const heirId = only.archived ? dir.heir(only.id) : null
    const heir = heirId ? dir.here().find((s) => s.id === heirId && reads(s)) : undefined
    return { ok: true, session: only, ...(heir ? { heir } : {}) }
  }
  const named = find(w, [...dir.here(), ...dir.remote()].filter(reads), (s) => [s.name, shortId(s.id)])
  return { ok: false, why: 'name', word: w, candidates: named }
}

export function unresolvedText(r: Extract<Resolved, { ok: false }>): string {
  const list = r.candidates.map((s) => `- ${sessionLine(s)}`).join('\n')
  if (r.why === 'ambiguous') return `${r.candidates.length} sessions have an id starting ${trustedJsonText(r.word)}:\n${list}`
  if (r.why === 'unknown') return `no session you can see has the id ${trustedJsonText(r.word)}.`
  if (r.why === 'on_hub') return `${trustedJsonText(r.word)} is on ${r.hub}; this tool reaches it only there. Mail reaches it: ${call('mail', 'send', { to: r.word, kind: 'ask', text: FILL })}.`
  return r.candidates.length
    ? `a session is named by its id. Sessions matching ${trustedJsonText(r.word)}:\n${list}`
    : `a session is named by its id, and no session you can see matches ${trustedJsonText(r.word)}.`
}
