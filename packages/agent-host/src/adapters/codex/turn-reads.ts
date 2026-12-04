/** `{turn: {id}}` — the turn/started notification and the turn/start response give it in the same shape */
export function turnIdOf(payload: unknown): string | null {
  const turn = (payload as { turn?: { id?: unknown } } | undefined)?.turn
  return typeof turn?.id === 'string' ? turn.id : null
}

export function threadIdOf(res: Record<string, unknown> | undefined): string | null {
  if (!res) return null
  const thread = res.thread as Record<string, unknown> | undefined
  const id = (thread?.id ?? res.threadId) as string | undefined
  return typeof id === 'string' ? id : null
}
