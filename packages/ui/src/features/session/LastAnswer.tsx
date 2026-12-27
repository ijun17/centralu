import { useEffect, useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { EmptyState } from '../../components/EmptyState.jsx'
import { SkeletonLines } from '../../components/Skeleton.jsx'
import { useSessionFolder, useWorkingSince } from '../../store/selectors.js'
import { missingAt, withGapRow } from '../../store/historyGap.js'
import { useStore } from '../../store/store.js'
import { ChatRow } from './chat-rows/ChatRow.jsx'
import { AnswerBubble } from './chat-stream/ChatStream.jsx'
import { bubbleOf, lastAnswer, reportLinks } from './chat-stream/answerBubble.js'
import { EMPTY_CHAT } from './empty.js'
import { useReadGiveUp } from './useReadGiveUp.js'
import { ReplyReports } from '../reports/ReplyReports.jsx'

export function LastAnswer({ sessionId }: { sessionId: string }) {
  const rows = useStore((s) => s.chat[sessionId] ?? EMPTY_CHAT)
  const gap = useStore(useShallow((s) => missingAt(s, sessionId, 'gap')))
  const chat = useMemo(() => withGapRow(rows, gap), [rows, gap])
  const loaded = useStore((s) => !!s.history[sessionId])
  const projectId = useStore((s) => s.sessions[sessionId]?.projectId ?? null)
  const projectRoot = useSessionFolder(sessionId)
  const workingSince = useWorkingSince(sessionId)
  useEffect(() => {
    if (!loaded) void useStore.getState().loadHistory(sessionId)
  }, [sessionId, loaded])
  const gaveUp = useReadGiveUp(!loaded, sessionId)
  const { rows: answer, from } = lastAnswer(chat)
  const links = reportLinks(chat, workingSince, chat)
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
          after={links.has(from + i) ? <ReplyReports sessionId={sessionId} written={links.get(from + i) ?? []} /> : undefined}
        >
          <ChatRow item={item} projectRoot={projectRoot} projectId={projectId} sessionId={sessionId} />
        </AnswerBubble>
      ))}
    </div>
  )
}
