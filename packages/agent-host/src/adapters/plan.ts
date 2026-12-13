import type { NormalizedEvent } from '@cc/protocol'
import { asObj } from '../kernel/json-value.js'

type PlanStep = { text: string; status: 'pending' | 'inProgress' | 'completed' }

function stepStatus(raw: unknown): PlanStep['status'] {
  if (raw === 'inProgress' || raw === 'in_progress') return 'inProgress'
  return raw === 'completed' ? 'completed' : 'pending'
}

export function planUpdate(sessionId: string, raw: unknown, textField: string): NormalizedEvent {
  const steps = (Array.isArray(raw) ? raw : []).map((s): PlanStep => {
    const it = asObj(s)
    const text = it[textField]
    return { text: typeof text === 'string' ? text : '', status: stepStatus(it.status) }
  })
  return { type: 'plan_update', sessionId, steps }
}

export function todoWritePlan(sessionId: string, name: string, input: unknown): NormalizedEvent[] {
  if (name !== 'TodoWrite') return []
  const todos = asObj(input).todos
  return Array.isArray(todos) ? [planUpdate(sessionId, todos, 'content')] : []
}
