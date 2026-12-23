import type { AgentLook } from '@cc/protocol/client'
import { sessionLook } from '@cc/core'

export const FOLD_LOOKS = ['waiting', 'stopped', 'working', 'paused'] as const satisfies readonly AgentLook[]

export type FoldCount = { look: (typeof FOLD_LOOKS)[number]; count: number }

export function foldSummary(sessions: readonly Parameters<typeof sessionLook>[0][]): FoldCount[] {
  const looks = sessions.map(sessionLook)
  return FOLD_LOOKS.map((look) => ({ look, count: looks.filter((l) => l === look).length })).filter((c) => c.count > 0)
}
