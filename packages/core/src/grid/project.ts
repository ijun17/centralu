import { isRecord } from '@cc/protocol/client'

export type ProjectArrangement = {
  panels: string[]
}

export const sessionPanelId = (sessionId: string): string => `session:${sessionId}`
export const appPanelId = (appId: string): string => `app:${appId}`

export function parsePanelId(id: string): { kind: 'session' | 'app'; id: string } | null {
  const at = id.indexOf(':')
  const kind = id.slice(0, at)
  if (at <= 0 || (kind !== 'session' && kind !== 'app')) return null
  return { kind, id: id.slice(at + 1) }
}

export function arrangePanels(present: readonly string[], saved: ProjectArrangement | undefined): string[] {
  const here = new Set(present)
  return [...new Set(saved?.panels ?? [])].filter((id) => here.has(id))
}

export function withOrder(
  present: readonly string[],
  saved: ProjectArrangement | undefined,
  order: readonly string[],
): ProjectArrangement {
  const here = new Set(present)
  const previous = [...new Set(saved?.panels ?? [])]
  const ordered = [...new Set([...order, ...previous])].filter((id) => here.has(id))
  let at = 0
  const panels = previous.map((id) => (here.has(id) ? (ordered[at++] ?? id) : id))
  panels.push(...ordered.slice(at))
  return { panels }
}

export function withPanel(
  present: readonly string[],
  saved: ProjectArrangement | undefined,
  id: string,
  add: boolean,
): ProjectArrangement {
  const previous = [...new Set(saved?.panels ?? [])]
  if (add && !present.includes(id)) return { panels: previous }
  const panels = previous.filter((x) => x !== id)
  if (add) panels.push(id)
  return { panels }
}

export function sanitizeArrangements(raw: unknown): Record<string, ProjectArrangement> {
  if (!isRecord(raw)) return {}
  const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
  const out: Record<string, ProjectArrangement> = {}
  for (const [projectId, value] of Object.entries(raw)) {
    if (isRecord(value)) out[projectId] = { panels: strings(value.panels) }
  }
  return out
}
