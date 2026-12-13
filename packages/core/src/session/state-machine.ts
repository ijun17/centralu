import { needsAnswer, type SessionState } from '@cc/protocol/client'

export {
  isWaiting,
  isInTurn,
  needsAnswer,
  canTransition,
  nextStateFor,
  transition,
  stepSessionState,
  type TransitionResult,
  type SessionStateFacts,
  type SessionStateStep,
} from '@cc/protocol/client'

export function listedState(s: { state: SessionState; pendingQuestions: { readonly length: number }; pendingApproval?: unknown }): SessionState {
  return s.state !== 'error' && needsAnswer(s) ? 'waiting_approval' : s.state
}
