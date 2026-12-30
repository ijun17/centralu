import { useContext } from 'react'
import type { SessionSummary } from '@cc/core'
import { ApprovalCard } from './ApprovalCard.jsx'
import { ProposalCards } from './ProposalCard.jsx'
import { QuestionCard } from './QuestionCard.jsx'
import { RowsSettled } from './RowApproval.jsx'

type Requests = {
  sessionId: string
  approval: SessionSummary['pendingApproval']
  questions: SessionSummary['pendingQuestions']
  proposals?: boolean
  waits?: (pressedAt: number) => boolean
}

export function RequestCards({ sessionId, approval, questions, proposals = false, waits }: Requests) {
  const settled = useContext(RowsSettled)
  return (
    <>
      {approval && (
        <ApprovalCard key={approval.requestId} sessionId={sessionId} requestId={approval.requestId} detail={approval.detail} waits={waits} settled={settled} />
      )}
      {questions.map((q) => (
        <QuestionCard key={q.requestId} sessionId={sessionId} requestId={q.requestId} questions={q.questions} />
      ))}
      {proposals && <ProposalCards />}
    </>
  )
}
