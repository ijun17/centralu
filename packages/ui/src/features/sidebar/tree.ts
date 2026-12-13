import { needsAnswer, type SessionSummary } from '@cc/core'
import { sidebarParentOf } from '@cc/protocol/client'

export type ProjectAppSessions = {
  project: SessionSummary[]
  byApp: Map<string, SessionSummary[]>
}

export function groupProjectAppSessions(
  sessions: SessionSummary[],
  appIds: readonly string[],
  projectId: string,
): ProjectAppSessions {
  const byApp = new Map(appIds.map((id) => [id, [] as SessionSummary[]]))
  const project: SessionSummary[] = []
  for (const session of sessions) {
    const owned = session.appId && session.projectId === projectId ? byApp.get(session.appId) : undefined
    if (owned) owned.push(session)
    else project.push(session)
  }
  return { project, byApp }
}

export function appSessionsNeedAttention(sessions: SessionSummary[]): boolean {
  return sessions.some(needsAnswer)
}

export function orderAsTree(sessions: SessionSummary[]): { s: SessionSummary; nested: boolean; depth: number }[] {
  const here = new Set(sessions.map((x) => x.id))
  const parentOf = (s: SessionSummary): string | null => sidebarParentOf(s, (id) => here.has(id))
  const kids = new Map<string, SessionSummary[]>()
  for (const s of sessions) {
    const parent = parentOf(s)
    if (parent) kids.set(parent, [...(kids.get(parent) ?? []), s])
  }
  const out: { s: SessionSummary; nested: boolean; depth: number }[] = []
  const placed = new Set<string>()
  const place = (s: SessionSummary, depth: number) => {
    if (placed.has(s.id)) return
    placed.add(s.id)
    out.push({ s, nested: depth > 0, depth })
    for (const c of kids.get(s.id) ?? []) place(c, depth + 1)
  }
  const roots = sessions.filter((s) => !parentOf(s))
  for (const s of [...roots.filter((r) => r.starred), ...roots.filter((r) => !r.starred)]) place(s, 0)
  for (const s of sessions) place(s, 0)
  return out
}

export type TreeRow = {
  s: SessionSummary
  nested: boolean
  depth: number
  children: SessionSummary[]
  folded: boolean
}

export function treeRows(sessions: SessionSummary[], isFolded: (parentId: string) => boolean): TreeRow[] {
  const ordered = orderAsTree(sessions)
  const rows: TreeRow[] = ordered.map(({ s, nested, depth }) => ({ s, nested, depth, children: [], folded: false }))
  const open: TreeRow[] = []
  for (const row of rows) {
    open.length = row.depth
    if (row.depth > 0) open[row.depth - 1]?.children.push(row.s)
    open[row.depth] = row
  }
  const out: TreeRow[] = []
  let hideBelow: number | null = null
  for (const row of rows) {
    if (hideBelow !== null && row.depth > hideBelow) continue
    hideBelow = null
    const folded = row.children.length > 0 && isFolded(row.s.id)
    out.push({ ...row, folded })
    if (folded) hideBelow = row.depth
  }
  return out
}
