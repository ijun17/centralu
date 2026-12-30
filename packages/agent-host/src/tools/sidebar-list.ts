import { displayName, sidebarProjectOf } from '@cc/protocol'
import { trustedJsonText } from '../kernel/json-value.js'
import { find } from '../kernel/find.js'
import { sessionLabel, projectLabel, projectShortId, type ListedSession, type ProjectRow } from '../kernel/session-ref.js'
import { noProjectNamed } from './project-texts.js'
import { notAskedWhy } from '../links/machine-reach.js'

export const LIST_LINES = 40

export const LINES_PER_PROJECT = 8

export type ListQuery = { words?: readonly string[]; project?: string; since?: number; lines?: number }

const projectKey = (id: string | null, machine: string | null | undefined) => `${machine ?? ''}|${id ?? ''}`

const heading = (p: ProjectRow) =>
  [p.id ? projectLabel(p) : p.name, p.machine ?? 'this machine', p.trusted === null ? null : p.trusted ? 'trusted' : 'not trusted', p.away ? `away: ${notAskedWhy(p.away)}` : null].filter(Boolean).join(' · ')

function placesInto(projects: readonly ProjectRow[]): Map<string, string> {
  const listed = new Set(projects.map((p) => projectKey(p.id, p.machine)))
  const into = new Map<string, string>()
  const firstPlaces = new Map<string, string>()
  for (const p of projects) {
    const own = projectKey(p.id, p.machine)
    if (p.placeOf === undefined) continue
    const drawn = sidebarProjectOf(own, projectKey(p.placeOf, null), (k) => listed.has(k))
    const sameProject = projectKey(p.placeOf, p.machine)
    const first = firstPlaces.get(sameProject)
    if (drawn !== own) into.set(own, drawn)
    else if (first) into.set(own, first)
    else firstPlaces.set(sameProject, own)
  }
  return into
}

const headed = (projects: readonly ProjectRow[], into: ReadonlyMap<string, string>) => projects.filter((p) => !into.has(projectKey(p.id, p.machine)))

export const namesProject = (p: ProjectRow, ref: string) => {
  const r = ref.trim().toLowerCase()
  return [p.name.toLowerCase(), p.id.toLowerCase(), projectShortId(p).toLowerCase()].includes(r)
}

type SidebarSession = ListedSession & { you?: boolean }

const stateText = (s: SidebarSession) => `${s.state}${s.you ? ' · you' : ''}`

const before = (a: SidebarSession, b: SidebarSession) =>
  Number(b.starred) - Number(a.starred) || Number(b.state === 'working') - Number(a.state === 'working') || b.lastActive - a.lastActive

type Tree = { s: SidebarSession; depth: number }[]

function trees(sessions: readonly SidebarSession[]): Tree[] {
  const ids = new Set(sessions.map((s) => s.id))
  const kids = new Map<string, SidebarSession[]>()
  for (const s of sessions) if (s.parent && ids.has(s.parent)) kids.set(s.parent, [...(kids.get(s.parent) ?? []), s])
  const seen = new Set<string>()
  const walk = (s: SidebarSession, depth: number): Tree => {
    if (seen.has(s.id)) return []
    seen.add(s.id)
    return [{ s, depth }, ...[...(kids.get(s.id) ?? [])].sort(before).flatMap((c) => walk(c, depth + 1))]
  }
  return sessions
    .filter((s) => !s.parent || !ids.has(s.parent))
    .sort(before)
    .map((root) => walk(root, 0))
}

const treeLine = ({ s, depth }: Tree[number], p: ProjectRow) =>
  `${'  '.repeat(depth + 1)}${s.starred ? '★ ' : ''}${sessionLabel(s)} · ${stateText(s)}${s.machine && s.machine !== p.machine ? ` · on ${s.machine}` : ''}`

function foldedLine(rest: Tree[], project: ProjectRow, alone: boolean): string {
  const folded = rest.flat()
  if (alone) return `  +${folded.length} older: add words or since`
  const states = new Set(folded.map((x) => stateText(x.s)))
  const [state] = states
  return `  +${folded.length} more${states.size === 1 && state ? ` ${state}` : ''}: find {project: ${JSON.stringify(project.name)}}`
}

export function sidebarList(listedProjects: readonly ProjectRow[], sessions: readonly SidebarSession[], q: ListQuery, mine: string | null): string[] {
  const inProject = new Map<string, SidebarSession[]>()
  const into = placesInto(listedProjects)
  const projects = headed(listedProjects, into)
  const keys = new Map(projects.map((p) => [p, projectKey(p.id, p.machine)]))
  const known = new Set(keys.values())
  for (const listed of sessions) {
    if (q.since !== undefined && listed.lastActive < q.since) continue
    const own = projectKey(listed.project, listed.machine)
    const k = into.get(own) ?? own
    const s = k === own ? listed : { ...listed, parent: listed.parent ?? listed.startedBy }
    inProject.set(k, [...(inProject.get(k) ?? []), s])
    if (!known.has(k)) {
      known.add(k)
      const row: ProjectRow = { id: '', name: s.project ? displayName(s.project, 80) : 'no project', machine: s.machine ?? null, machineId: null, trusted: null }
      projects.push(row)
      keys.set(row, k)
    }
  }
  const keyOf = (p: ProjectRow) => keys.get(p) ?? projectKey(p.id, p.machine)
  const latest = (p: ProjectRow) => Math.max(0, ...(inProject.get(keyOf(p)) ?? []).map((s) => s.lastActive))
  let shown = projects.filter((p) => (q.project ? namesProject(p, q.project) : q.since === undefined || inProject.has(keyOf(p))))
  if (q.words) {
    const named = new Set(find(q.words, shown, (p) => [p.name]).map((p) => keyOf(p)))
    for (const p of shown) {
      const k = keyOf(p)
      if (!named.has(k)) inProject.set(k, find(q.words, inProject.get(k) ?? [], (s) => [s.name, stateText(s), s.machine]))
    }
    shown = shown.filter((p) => named.has(keyOf(p)) || (inProject.get(keyOf(p)) ?? []).length)
  }
  const ordered = [...shown].sort((a, b) => Number(b.id === mine && !b.machine) - Number(a.id === mine && !a.machine) || latest(b) - latest(a))
  const alone = ordered.length === 1
  const limit = q.lines ?? LIST_LINES
  const out: string[] = []
  const room = () => limit - 2 - out.length
  for (const [at, p] of ordered.entries()) {
    if (room() < 1) {
      out.push(`+${ordered.length - at} more projects: find {words: "…"}`)
      break
    }
    const all = trees(inProject.get(keyOf(p)) ?? [])
    if (!all.length) {
      out.push(`${heading(p)} · no sessions`)
      continue
    }
    out.push(heading(p))
    const cap = Math.min(alone ? limit : LINES_PER_PROJECT, room() - 1)
    let used = 0
    let kept = 0
    for (const t of all) {
      if (used + t.length > cap) break
      out.push(...t.map((x) => treeLine(x, p)))
      used += t.length
      kept++
    }
    if (kept < all.length) out.push(foldedLine(all.slice(kept), p, alone))
  }
  return out
}

export function headingProject(listed: readonly ProjectRow[], ref: string): ProjectRow | string {
  const projects = headed(listed, placesInto(listed))
  const hits = projects.filter((p) => namesProject(p, ref))
  const [one] = hits
  if (one && hits.length === 1) return one
  if (hits.length > 1) return `${hits.length} projects are named ${trustedJsonText(ref)}:\n${hits.map((p) => `- ${heading(p)}`).join('\n')}\nGive its id as the list shows it.`
  return noProjectNamed(ref, likeHeadings(projects, find(ref, projects.map(nameAsTaken), (n) => [n])))
}

const nameAsTaken = (p: ProjectRow) => (p.machine ? `${p.machine}/${p.name}` : p.name)

export function likeHeadings(projects: readonly ProjectRow[], names: readonly string[]): string[] {
  return names.map((n) => {
    const p = projects.find((x) => nameAsTaken(x) === n)
    return p ? heading(p) : n
  })
}

