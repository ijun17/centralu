import { oneLineText } from '@cc/protocol'
import { trustedJsonText } from '../sessions/tool-answers.js'
import { call } from './answer.js'
import { find } from './find.js'
import { label, type SessionRow } from './session-ref.js'

/*
 * `sessions find` as the sidebar shows it (docs/agent-host/tool-profiles.md "Finding sessions"): each project under its
 * heading, its sessions under it as the sidebar nests them. What does not fit in LIST_LINES is folded into one count line
 * that names the call narrowing to it; nothing is cut without saying so, and there are no pages to turn.
 */

/** The lines a list may take, the folded counts and the next step included: about 1,000 tokens */
export const LIST_LINES = 40

/** The session lines one project shows when several are listed, so the first does not crowd the rest out */
export const LINES_PER_PROJECT = 8

/** A project as a heading: this computer's or a linked machine's */
export type ProjectRow = {
  id: string
  name: string
  /** The name of the linked machine it is on, and that machine's id; null for this computer's */
  machine: string | null
  machineId: string | null
  /** null when its machine does not say */
  trusted: boolean | null
  /** Why its machine could not be asked just now, so its sessions are what was last known */
  away?: string
}

/** A session as the list places it */
export type ListedSession = SessionRow & {
  /** Its parent in the sidebar's tree (`sidebarParentOf`), among the sessions of its project */
  parent: string | null
  /** When it last said or did something, in ms; 0 when unknown */
  lastActive: number
  starred: boolean
}

export type ListQuery = { words?: string; project?: string; since?: number }

/** The key a session's project and a project row share: one id can be on two machines */
const projectKey = (id: string | null, machine: string | null | undefined) => `${machine ?? ''}|${id ?? ''}`

/** A project's short id, as sessions' are shortened (`matchProjects` reads it back): what `project` takes */
export function projectShortId(p: Pick<ProjectRow, 'id' | 'machineId'>): string {
  return p.machineId ? `${p.machineId}.${p.id.slice(0, 8)}` : p.id.slice(0, 8)
}

const heading = (p: ProjectRow) =>
  [p.id ? `${p.name} (${projectShortId(p)})` : p.name, p.machine ?? 'this machine', p.trusted === null ? null : p.trusted ? 'trusted' : 'not trusted', p.away ? `away: ${p.away}` : null].filter(Boolean).join(' · ')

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

const line = ({ s, depth }: Tree[number]) => `${'  '.repeat(depth + 1)}${s.starred ? '★ ' : ''}${label(s)} · ${s.state}`

/** The line the folded sessions of a project become: their count, by state when they share one, and the call that lists them */
function foldedLine(rest: Tree[], project: ProjectRow, alone: boolean): string {
  const folded = rest.flat()
  if (alone) return `  +${folded.length} more: add words or since`
  const states = new Set(folded.map((x) => x.s.state))
  const [state] = states
  return `  +${folded.length} more${states.size === 1 && state ? ` ${state}` : ''}: ${call('sessions', 'find', { project: project.name })}`
}

/**
 * The list: the caller's project first, then the others by their latest activity. Each project shows its trees whole while
 * they fit, the rest folded into one line; the projects that do not fit fold into the last line
 */
export function sidebarList(listedProjects: readonly ProjectRow[], sessions: readonly ListedSession[], q: ListQuery, mine: string | null): string[] {
  const inProject = new Map<string, ListedSession[]>()
  const projects = [...listedProjects]
  const keys = new Map(projects.map((p) => [p, projectKey(p.id, p.machine)]))
  const known = new Set(keys.values())
  for (const s of sessions) {
    if (q.since !== undefined && s.lastActive < q.since) continue
    const k = projectKey(s.project, s.machine)
    inProject.set(k, [...(inProject.get(k) ?? []), s])
    // A session in no project, or in one its machine has not listed, keeps a heading of its own rather than leaving the list.
    // Its project is only the id a machine wrote, so the heading has no id to take back and is held to one line
    if (!known.has(k)) {
      known.add(k)
      const row: ProjectRow = { id: '', name: s.project ? oneLineText(s.project, 80) : 'no project', machine: s.machine ?? null, machineId: null, trusted: null }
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
      if (!named.has(k)) inProject.set(k, find(q.words, inProject.get(k) ?? [], (s) => [s.name, s.state, s.machine], Number.MAX_SAFE_INTEGER))
    }
    shown = shown.filter((p) => named.has(keyOf(p)) || (inProject.get(keyOf(p)) ?? []).length)
  }
  const ordered = [...shown].sort((a, b) => Number(b.id === mine && !b.machine) - Number(a.id === mine && !a.machine) || latest(b) - latest(a))
  const alone = ordered.length === 1
  const out: string[] = []
  // One line stays for the folded projects, one for the next step
  const room = () => LIST_LINES - 2 - out.length
  for (const [at, p] of ordered.entries()) {
    if (room() < 1) {
      out.push(`+${ordered.length - at} more projects: ${call('sessions', 'find', { words: '…' })}`)
      break
    }
    const all = trees(inProject.get(keyOf(p)) ?? [])
    if (!all.length) {
      out.push(`${heading(p)} · no sessions`)
      continue
    }
    out.push(heading(p))
    // The folded line needs one of this project's lines
    const cap = Math.min(alone ? LIST_LINES : LINES_PER_PROJECT, room() - 1)
    let used = 0
    let kept = 0
    for (const t of all) {
      if (used + t.length > cap) break
      out.push(...t.map(line))
      used += t.length
      kept++
    }
    if (kept < all.length) out.push(foldedLine(all.slice(kept), p, alone))
  }
  return out
}

/** Reads `since` as find takes it: "30m", "2h", "3d", or a date; null when it is neither */
export function sinceOf(text: string, now: number): number | null {
  const m = /^\s*(\d+)\s*([mhd])\s*$/i.exec(text)
  const unit = m?.[2]?.toLowerCase()
  if (m) return now - Number(m[1]) * (unit === 'd' ? 86_400_000 : unit === 'h' ? 3_600_000 : 60_000)
  const t = Date.parse(text.trim())
  return Number.isNaN(t) ? null : t
}

/** The names like `ref`, best first, for a refusal: none is named it exactly */
export function namesLike(names: readonly string[], ref: string): string[] {
  return find(ref.replace(/[^\p{L}\p{N}]+/gu, ' '), names, (n) => [n], 5)
}

/** Why no project was found by `ref`, with the names like it as `project` takes them */
export const noProjectNamed = (ref: string, like: readonly string[]) =>
  `no project is named ${trustedJsonText(ref)}.${like.length ? ` Projects with similar names: ${like.join(', ')}.` : ''}`

/** The project `ref` names as a heading shows it, or why none */
export function projectNamed(projects: readonly ProjectRow[], ref: string): ProjectRow | string {
  const hits = projects.filter((p) => namesProject(p, ref))
  const [one] = hits
  if (one && hits.length === 1) return one
  if (hits.length > 1) return `${hits.length} projects are named ${trustedJsonText(ref)}:\n${hits.map((p) => `- ${heading(p)}`).join('\n')}\nGive its id as the list shows it.`
  return noProjectNamed(ref, namesLike(projects.map((p) => (p.machine ? `${p.machine}/${p.name}` : p.name)), ref))
}

