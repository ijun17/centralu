import { useContext } from 'react'
import type { SessionSummary } from '@cc/core'
import type { ApprovalDetail } from '@cc/protocol/client'
import type { CardFacts } from '../../components/WaitingCard.jsx'
import { ApprovalCard } from './ApprovalCard.jsx'
import { ProposalCards } from './ProposalCard.jsx'
import { QuestionCard } from './QuestionCard.jsx'
import { RowsSettled, rowView } from './RowApproval.jsx'
import { factText } from '../../page/facts.js'

type Requests = {
  sessionId: string
  approval: SessionSummary['pendingApproval']
  questions: SessionSummary['pendingQuestions']
  proposals?: boolean
  waits?: (pressedAt: number) => boolean
}

function cardFacts(detail: ApprovalDetail): CardFacts {
  const { verb, line } = rowView(detail, null)
  return { kind: detail.kind, action: verb, text: factText(line) }
}

export function RequestCards({ sessionId, approval, questions, proposals = false, waits }: Requests) {
  const settled = useContext(RowsSettled)
  return (
    <>
      {approval && (
        <ApprovalCard key={approval.requestId} sessionId={sessionId} requestId={approval.requestId} detail={approval.detail} facts={cardFacts(approval.detail)} waits={waits} settled={settled} />
      )}
      {questions.map((q) => (
        <QuestionCard key={q.requestId} sessionId={sessionId} requestId={q.requestId} questions={q.questions} />
      ))}
      {proposals && <ProposalCards />}
    </>
  )
}
