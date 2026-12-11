import { useStore } from '../../store/store.js'
import { ApprovalCard } from '../approval/ApprovalCard.jsx'
import { QuestionCard } from '../approval/QuestionCard.jsx'
import { LastAnswer } from '../session/LastAnswer.jsx'
import { CompactHeader } from '../session/SessionHeader.jsx'

/**
 * A session row's pane in the Inbox (owner, 2026-12-11, #2728): only what the row waits on, its approval card, its question cards
 * or the turn's last answer, drawn with the conversation's own components, under the session's name and Open session.
 */
export function SessionWait({ sessionId, onOpenSession, onBack }: { sessionId: string; onOpenSession: () => void; onBack?: () => void }) {
  const session = useStore((s) => s.sessions[sessionId])
  if (!session) return null
  const { pendingApproval: approval, pendingQuestions: questions } = session
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-surface-floor" data-testid="inbox-session-wait">
      <CompactHeader session={session} onOpenSession={onOpenSession} onBack={onBack} />
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-3">
        {approval && <ApprovalCard sessionId={sessionId} requestId={approval.requestId} detail={approval.detail} />}
        {questions.map((q) => (
          <QuestionCard key={q.requestId} sessionId={sessionId} requestId={q.requestId} questions={q.questions} />
        ))}
        {!approval && questions.length === 0 && <LastAnswer sessionId={sessionId} />}
      </div>
    </div>
  )
}
