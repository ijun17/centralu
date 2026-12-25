import type { AgentLook } from '@cc/protocol/client'
import { sessionLook } from '@cc/core'
import { stateLabel } from '../../components/primitives.jsx'

export const FOLD_LOOKS = ['waiting', 'stopped', 'working', 'paused'] as const satisfies readonly AgentLook[]

export const LOOK_STATE = { waiting: 'waiting_approval', stopped: 'error', working: 'working', paused: 'background', finished: 'idle' } as const satisfies Record<AgentLook, string>

export const lookLabel = (look: AgentLook): string => (look === 'paused' ? 'waiting on background work' : stateLabel(LOOK_STATE[look]).toLowerCase())

export type FoldCount = { look: (typeof FOLD_LOOKS)[number]; count: number }

export function foldSummary(sessions: readonly Parameters<typeof sessionLook>[0][]): FoldCount[] {
  const looks = sessions.map(sessionLook)
  return FOLD_LOOKS.map((look) => ({ look, count: looks.filter((l) => l === look).length })).filter((c) => c.count > 0)
}
