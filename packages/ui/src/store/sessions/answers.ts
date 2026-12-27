import { errorMessage, alwaysAllowKey } from '@cc/protocol/client'
import { unsettled } from '../settledHere.js'
import type { AppState, StoreGet, StoreSet } from '../state.js'

export const stillSending = (what: 'answer' | 'message'): string => `Still sending your ${what} — Centralu is slow to respond`

export const outlivedBudget = (e: unknown): boolean => e instanceof Error && 'code' in e && e.code === 'timeout' && 'sent' in e && e.sent === true

export function inFlightKey(sessionId: string, requestId: string): string {
  return `${sessionId}\u0000${requestId}`
}

type AnswerActions = Pick<
  AppState,
  | 'respondApproval'
  | 'answerQuestion'
>

export const answerActions = (set: StoreSet, get: StoreGet): AnswerActions => ({
  async respondApproval(sessionId, requestId, decision, scope) {
    const pending = get().sessions[sessionId]?.pendingApproval
    const flight = inFlightKey(sessionId, requestId)
    if (get().approvalsInFlight[flight] || pending?.requestId !== requestId) return
    set((s) => ({ approvalsInFlight: { ...s.approvalsInFlight, [flight]: true }, settledHere: { id: flight } }))
    const matcher = (decision === 'always' && pending && alwaysAllowKey(pending.detail)) || undefined
    try {
      const { used } = await get().platform!.agents.respondApproval({ sessionId, requestId, decision, scope, matcher })
      if (!used) return
      if (decision === 'always') {
        const access = pending?.detail.kind === 'project_access' ? pending.detail : null
        set({
          toast: access
            ?
              `Always allowed: ${access.from.name} → ${access.to.name}.`
            : matcher
              ? `Always allow in ${scope === 'project' ? 'this project' : 'this session'}: ${matcher}`
              : 'Allowed once — this kind of request cannot be always-allowed yet',
        })
      }
      const changing =
        decision !== 'deny' && (pending?.detail.kind === 'file_edit' || pending?.detail.kind === 'command')
      const projectId = get().sessions[sessionId]?.projectId
      if (changing && projectId) get().refreshProjectGit(projectId)
    } catch (e) {
      set((s) => ({ ...unsettled(s, flight), toast: errorMessage(e) || 'Could not send the approval' }))
    } finally {
      set((s) => {
        const { [flight]: _done, ...rest } = s.approvalsInFlight
        return { approvalsInFlight: rest }
      })
    }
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
