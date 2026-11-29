/**
 * How a list names a session's or consent's project: '(none)' for no project, a word for an id whose row is gone.
 * Mail names the sender's project by its id instead (`MailReach.projectLabel`), as an address the agent can reuse.
 */
export function listedProject(id: string | null | undefined, nameOf: (id: string) => string | undefined): string {
  if (!id) return '(none)'
  return nameOf(id) ?? '(project no longer exists)'
}
