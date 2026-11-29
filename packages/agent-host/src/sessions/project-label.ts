/** How an agent-facing list names a project: '(none)' for no project, a word for an id whose row is gone */
export function projectLabel(id: string | null | undefined, nameOf: (id: string) => string | undefined): string {
  if (!id) return '(none)'
  return nameOf(id) ?? '(project no longer exists)'
}
