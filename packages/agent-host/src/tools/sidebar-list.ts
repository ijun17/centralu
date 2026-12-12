import { displayName, sidebarProjectOf } from '@cc/protocol'
import { trustedJsonText } from '../kernel/json-value.js'
import { find } from '../kernel/find.js'
import { sessionLabel, projectLabel, projectShortId, type ListedSession, type ProjectRow } from '../kernel/session-ref.js'
import { noProjectNamed } from './project-texts.js'
import { notAskedWhy } from './remote-texts.js'

/*
 * `sessions find` as the sidebar shows it (docs/agent-host/tool-profiles.md "Finding sessions"): each project under its
 * heading, its sessions under it as the sidebar nests them. What does not fit in LIST_LINES is folded into one count line
 * that names the call narrowing to it; nothing is cut without saying so, and there are no pages to turn.
 */

/** The lines a list may take, the folded counts and the next step included: about 1,000 tokens */
export const LIST_LINES = 40

/** The session lines one project shows when several are listed, so the first does not crowd the rest out */
export const LINES_PER_PROJECT = 8

/** `lines`: what the list may take, LIST_LINES when not given (less when past conversations share the answer, sessions-find.ts) */
export type ListQuery = { words?: readonly string[]; project?: string; since?: number; lines?: number }

/** The key a session's project and a project row share: one id can be on two machines */
const projectKey = (id: string | null, machine: string | null | undefined) => `${machine ?? ''}|${id ?? ''}`

const heading = (p: ProjectRow) =>
  [p.id ? projectLabel(p) : p.name, p.machine ?? 'this machine', p.trusted === null ? null : p.trusted ? 'trusted' : 'not trusted', p.away ? `away: ${notAskedWhy(p.away)}` : null].filter(Boolean).join(' · ')

/** Where each place's sessions are listed: in the project it was made of while that is listed, as the window draws it (`sidebarProjectOf`, #2677) */
function placesInto(projects: readonly ProjectRow[]): Map<string, string> {
  const listed = new Set(projects.map((p) => projectKey(p.id, p.machine)))
  const into = new Map<string, string>()
  for (const p of projects) {
    const own = projectKey(p.id, p.machine)
    const drawn = sidebarProjectOf(own, p.placeOf === undefined ? undefined : projectKey(p.placeOf, null), (k) => listed.has(k))
    if (drawn !== own) into.set(own, drawn)
  }
  return into
}

/** The projects with a heading of their own: every one but a place listed in its project */
const headed = (projects: readonly ProjectRow[], into: ReadonlyMap<string, string>) => projects.filter((p) => !into.has(projectKey(p.id, p.machine)))

/** Whether `ref` names the project as a heading shows it: its name, its id or its short id */
export const namesProject = (p: ProjectRow, ref: string) => {
  const r = ref.trim().toLowerCase()
  return [p.name.toLowerCase(), p.id.toLowerCase(), projectShortId(p).toLowerCase()].includes(r)
}

/** Starred first, then working, then the most recent */
const before = (a: ListedSession, b: ListedSession) =>
  Number(b.starred) - Number(a.starred) || Number(b.state === 'working') - Number(a.state === 'working') || b.lastActive - a.lastActive

/** One tree: its root and its descendants, each with how far in the sidebar nests it */
type Tree = { s: ListedSession; depth: number }[]

/** A project's sessions as trees, best first */
function trees(sessions: readonly ListedSession[]): Tree[] {
  const ids = new Set(sessions.map((s) => s.id))
  const kids = new Map<string, ListedSession[]>()
  for (const s of sessions) if (s.parent && ids.has(s.parent)) kids.set(s.parent, [...(kids.get(s.parent) ?? []), s])
  const seen = new Set<string>()
  const walk = (s: ListedSession, depth: number): Tree => {
    if (seen.has(s.id)) return []
    seen.add(s.id)
    return [{ s, depth }, ...[...(kids.get(s.id) ?? [])].sort(before).flatMap((c) => walk(c, depth + 1))]
  }
  return sessions
    .filter((s) => !s.parent || !ids.has(s.parent))
    .sort(before)
    .map((root) => walk(root, 0))
}

/** A session on another machine than its heading's, a place's (#2677), names that machine (owner 12-07, B12) */
const treeLine = ({ s, depth }: Tree[number], p: ProjectRow) =>
  `${'  '.repeat(depth + 1)}${s.starred ? '★ ' : ''}${sessionLabel(s)} · ${s.state}${s.machine && s.machine !== p.machine ? ` · on ${s.machine}` : ''}`

/** The line the folded sessions of a project become: their count, by state when they share one, and the call that lists them */
function foldedLine(rest: Tree[], project: ProjectRow, alone: boolean): string {
  const folded = rest.flat()
  if (alone) return `  +${folded.length} older: add words or since`
  const states = new Set(folded.map((x) => x.s.state))
  const [state] = states
  return `  +${folded.length} more${states.size === 1 && state ? ` ${state}` : ''}: find {project: ${JSON.stringify(project.name)}}`
}

/**
 * The list: the caller's project first, then the others by their latest activity. Each project shows its trees whole while
 * they fit, the rest folded into one line; the projects that do not fit fold into the last line
 */
export function sidebarList(listedProjects: readonly ProjectRow[], sessions: readonly ListedSession[], q: ListQuery, mine: string | null): string[] {
  const inProject = new Map<string, ListedSession[]>()
  const into = placesInto(listedProjects)
  const projects = headed(listedProjects, into)
  const keys = new Map(projects.map((p) => [p, projectKey(p.id, p.machine)]))
  const known = new Set(keys.values())
  for (const listed of sessions) {
    if (q.since !== undefined && listed.lastActive < q.since) continue
    const own = projectKey(listed.project, listed.machine)
    const k = into.get(own) ?? own
    // Among that project's sessions, the session that started it is in the list too (`sidebarParentOf`'s second choice)
    const s = k === own ? listed : { ...listed, parent: listed.parent ?? listed.startedBy }
    inProject.set(k, [...(inProject.get(k) ?? []), s])
    // A session in no project, or in one its machine has not listed, keeps a heading of its own rather than leaving the list.
    // Its project is only the id a machine wrote, so the heading has no id to take back and is held to one line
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
    // A project whose name matches shows all its sessions; any other shows only those that match
    const named = new Set(find(q.words, shown, (p) => [p.name]).map((p) => keyOf(p)))
    for (const p of shown) {
      const k = keyOf(p)
      if (!named.has(k)) inProject.set(k, find(q.words, inProject.get(k) ?? [], (s) => [s.name, s.state, s.machine]))
    }
    shown = shown.filter((p) => named.has(keyOf(p)) || (inProject.get(keyOf(p)) ?? []).length)
  }
  const ordered = [...shown].sort((a, b) => Number(b.id === mine && !b.machine) - Number(a.id === mine && !a.machine) || latest(b) - latest(a))
  const alone = ordered.length === 1
  const limit = q.lines ?? LIST_LINES
  const out: string[] = []
  // One line stays for the folded projects, one for the next step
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
    // The folded line needs one of this project's lines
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

/** The project `ref` names as a heading shows it, or why none */
export function headingProject(listed: readonly ProjectRow[], ref: string): ProjectRow | string {
  const projects = headed(listed, placesInto(listed))
  const hits = projects.filter((p) => namesProject(p, ref))
  const [one] = hits
  if (one && hits.length === 1) return one
  if (hits.length > 1) return `${hits.length} projects are named ${trustedJsonText(ref)}:\n${hits.map((p) => `- ${heading(p)}`).join('\n')}\nGive its id as the list shows it.`
  return noProjectNamed(ref, likeHeadings(projects, find(ref, projects.map(nameAsTaken), (n) => [n])))
}

/** A project's name as `project` takes it: a linked machine's as `<machine>/<name>` */
const nameAsTaken = (p: ProjectRow) => (p.machine ? `${p.machine}/${p.name}` : p.name)

/** The headings of the projects named `names` (as `project` takes them), for the lines of a refusal */
export function likeHeadings(projects: readonly ProjectRow[], names: readonly string[]): string[] {
  return names.map((n) => {
    const p = projects.find((x) => nameAsTaken(x) === n)
    return p ? heading(p) : n
  })
}

