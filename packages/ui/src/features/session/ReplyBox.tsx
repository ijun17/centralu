import { memo } from 'react'
import { DOCK_SHADOW, MessageDock } from './MessageDock.jsx'
import { TextComposer } from './TextComposer.jsx'
import { useReply, type MailReply } from './useReply.js'

export const ReplyBox = memo(function ReplyBox({ mode }: { mode: MailReply }) {
  return (
    <MessageDock>
      <div className={DOCK_SHADOW}>
        <TextComposer {...useReply(mode)} />
      </div>
    </MessageDock>
  )
})
