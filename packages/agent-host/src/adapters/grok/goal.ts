import { z } from 'zod'
import type { SessionGoal } from '@cc/protocol'

const Goal = z.object({
  sessionId: z.string(),
  update: z.object({ sessionUpdate: z.literal('goal_updated'), objective: z.string(), status: z.string(), pause_message: z.string().nullish(), total_worker_rounds: z.number(), token_budget: z.number().nullish(), tokens_used: z.number() }),
})

const goalStatus = (status: string): string => (status.endsWith('_paused') ? 'paused' : status === 'budget_limited' ? 'budgetLimited' : status)

export function grokGoal(method: string, params: unknown): { conversation: string; goal: SessionGoal | null } | null {
  const read = method === '_x.ai/session_notification' ? Goal.safeParse(params).data : null
  if (!read) return null
  const { objective, status, pause_message: reason, total_worker_rounds: rounds, token_budget: tokenBudget, tokens_used: tokensUsed } = read.update
  const over = status === 'complete' || status === 'cleared'
  return { conversation: read.sessionId, goal: over ? null : { objective, status: goalStatus(status), tokensUsed, ...(rounds ? { iterations: rounds } : {}), ...(reason ? { reason } : {}), ...(tokenBudget ? { tokenBudget } : {}) } }
}
