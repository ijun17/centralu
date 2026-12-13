export function listedProject(id: string | null | undefined, nameOf: (id: string) => string | undefined): string {
  if (!id) return '(none)'
  return nameOf(id) ?? '(project no longer exists)'
}
