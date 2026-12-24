import { useEffect } from 'react'
import { isInTurn } from '@cc/core'
import { EmptyState } from '../../components/EmptyState.jsx'
import { SkeletonLines } from '../../components/Skeleton.jsx'
import { useSessionFolder } from '../../store/selectors.js'
import { useStore } from '../../store/store.js'
import { ChatRow } from './chat-rows/ChatRow.jsx'
import { AnswerBubble } from './chat-stream/ChatStream.jsx'
import { answerTexts, bubbleOf, lastAnswer } from './chat-stream/answerBubble.js'
import { EMPTY_CHAT } from './empty.js'
import { useReadGiveUp } from './useReadGiveUp.js'
import { ReplyReports } from '../reports/ReplyReports.jsx'

export function LastAnswer({ sessionId }: { sessionId: string }) {
  const chat = useStore((s) => s.chat[sessionId] ?? EMPTY_CHAT)
  const loaded = useStore((s) => !!s.history[sessionId])
  const projectId = useStore((s) => s.sessions[sessionId]?.projectId ?? null)
  const projectRoot = useSessionFolder(sessionId)
  const running = useStore((s) => isInTurn(s.sessions[sessionId]?.state))
  useEffect(() => {
    if (!loaded) void useStore.getState().loadHistory(sessionId)
  }, [sessionId, loaded])
  const gaveUp = useReadGiveUp(!loaded, sessionId)
  const answer = lastAnswer(chat)
  if (answer.length === 0) {
    if (loaded) return <EmptyState form="pane" className="flex-1" testId="last-answer-none" title="No answer in words" hint="Open the session to see what it did" />
    if (gaveUp) return <EmptyState form="pane" className="flex-1" testId="last-answer-failed" title="Could not load the answer" hint="Open the session to see it" />
    return <SkeletonLines lines={3} label="Loading the answer" testId="last-answer-loading" />
  }
  return (
    <div data-testid="last-answer">
      {answer.map((item, i) => (
        <AnswerBubble
          key={i}
          part={bubbleOf(answer, i)}
          at={i === answer.length - 1 ? item.at : undefined}
          after={running ? undefined : <ReplyReports sessionId={sessionId} texts={answerTexts(answer, i)} />}
        >
          <ChatRow item={item} projectRoot={projectRoot} projectId={projectId} sessionId={sessionId} />
        </AnswerBubble>
      ))}
    </div>
  )
}
