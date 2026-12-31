export const PROJECT_MIME = 'application/x-cc-project'
export const SESSION_MIME = 'application/x-cc-session'
export const PANEL_MIME = 'application/x-cc-panel'
export const APP_MIME = 'application/x-cc-app'

export function projectItemMime(projectId: string): string {
  return `application/x-cc-of-project.${encodeURIComponent(projectId)}`.toLowerCase()
}

export function siblingsMime(parentId: string | null): string {
  return `application/x-cc-under.${encodeURIComponent(parentId ?? '')}`.toLowerCase()
}

export function moveTo(ids: readonly string[], dragged: string, target: string, before: boolean): string[] {
  if (dragged === target) return [...ids]
  if (!ids.includes(dragged) || !ids.includes(target)) return [...ids]

  const rest = ids.filter((id) => id !== dragged)
  const at = rest.indexOf(target)
  rest.splice(before ? at : at + 1, 0, dragged)
  return rest
}

export function ownOrder(
  listed: readonly { id: string; projectId: string | null }[],
  projectId: string,
  dragged: string,
  target: string,
  before: boolean,
): string[] | null {
  const own = listed.filter((x) => x.projectId === projectId).map((x) => x.id)
  return own.includes(dragged) && own.includes(target) ? moveTo(own, dragged, target, before) : null
}

export function dropsBefore(rect: { top: number; height: number }, clientY: number): boolean {
  return clientY < rect.top + rect.height / 2
}

export function dropsLeft(rect: { left: number; width: number }, clientX: number): boolean {
  return dropsBefore({ top: rect.left, height: rect.width }, clientX)
}
