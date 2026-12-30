import { errorMessage } from '@cc/protocol/client'
import { unsettled } from '../settledHere.js'
import type { AppState, StoreGet, StoreSet } from '../state.js'

export const stillSending = (what: 'answer' | 'message'): string => `Still sending your ${what} — Centralu is slow to respond`

export const outlivedBudget = (e: unknown): boolean => e instanceof Error && 'code' in e && e.code === 'timeout' && 'sent' in e && e.sent === true

export function inFlightKey(sessionId: string, requestId: string): string {
  return `${sessionId}\u0000${requestId}`
}

export async function answerOnce(flight: string, set: StoreSet, get: StoreGet, send: () => Promise<void>, marks: Partial<AppState> = {}): Promise<void> {
  if (get().approvalsInFlight[flight]) return
  set((s) => ({ approvalsInFlight: { ...s.approvalsInFlight, [flight]: true }, ...marks }))
  try {
    await send()
  } finally {
    set((s) => {
      const { [flight]: _done, ...rest } = s.approvalsInFlight
      return { approvalsInFlight: rest }
    })
  }
}

type AnswerActions = Pick<
  AppState,
  | 'respondApproval'
  | 'answerQuestion'
>

export const answerActions = (set: StoreSet, get: StoreGet): AnswerActions => ({
  async respondApproval(sessionId, requestId, decision) {
    const pending = get().sessions[sessionId]?.pendingApproval
    const flight = inFlightKey(sessionId, requestId)
    if (pending?.requestId !== requestId) return
    await answerOnce(flight, set, get, async () => {
      try {
        const { used } = await get().platform!.agents.respondApproval({ sessionId, requestId, decision })
        if (!used) return
        const changing = decision === 'allow' && (pending.detail.kind === 'file_edit' || pending.detail.kind === 'command')
        const projectId = get().sessions[sessionId]?.projectId
        if (changing && projectId) get().refreshProjectGit(projectId)
      } catch (e) {
        set((s) => ({ ...unsettled(s, flight), toast: errorMessage(e) || 'Could not send the approval' }))
      }
    }, { settledHere: { id: flight } })
  },

  async answerQuestion(sessionId, requestId, answers) {
    try {
      await get().platform!.agents.answerQuestion({ sessionId, requestId, answers })
      return 'sent'
    } catch (e) {
      if (outlivedBudget(e)) return 'unsure'
      set({ toast: errorMessage(e) || 'Could not send the answer' })
      return 'failed'
    }
  },
})
