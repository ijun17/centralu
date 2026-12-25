import type { AgentLook } from '@cc/protocol/client'
import { sessionLook, type SessionSummary } from '@cc/core'
import { inSentence, stateLabel, whyStopped } from '../../components/primitives.jsx'

export const FOLD_LOOKS = ['waiting', 'stopped', 'working', 'paused'] as const satisfies readonly AgentLook[]

export const LOOK_STATE = { waiting: 'waiting_approval', stopped: 'error', working: 'working', paused: 'background', finished: 'idle' } as const satisfies Record<AgentLook, string>

const lookWords = (look: AgentLook): string => (look === 'paused' ? 'Waiting on background work' : stateLabel(LOOK_STATE[look]))

export const lookLabel = (look: AgentLook): string => inSentence(lookWords(look))

export function standing(session: SessionSummary): string {
  const look = sessionLook(session)
  return look === 'stopped' ? (whyStopped(session) ?? stateLabel(session.state)) : lookWords(look)
}

export type FoldCount = { look: (typeof FOLD_LOOKS)[number]; count: number }

export function foldSummary(sessions: readonly Parameters<typeof sessionLook>[0][]): FoldCount[] {
  const looks = sessions.map(sessionLook)
  return FOLD_LOOKS.map((look) => ({ look, count: looks.filter((l) => l === look).length })).filter((c) => c.count > 0)
}
