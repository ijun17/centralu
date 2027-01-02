import { sessionLook, type SessionSummary } from '@cc/core'

export const sessionFacts = (s: Pick<SessionSummary, 'id' | 'name' | 'tool'> & Parameters<typeof sessionLook>[0], project: string) => ({ session: s.id, name: s.name, project, agent: s.tool, state: sessionLook(s) })
export type SessionFacts = ReturnType<typeof sessionFacts>
export const factText = (text: string): string => text.slice(0, 400)
