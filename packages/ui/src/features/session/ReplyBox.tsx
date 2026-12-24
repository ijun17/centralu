import { memo } from 'react'
import { TextComposer } from './TextComposer.jsx'
import { useReply, type MailReply } from './useReply.js'

export const ReplyBox = memo(function ReplyBox({ mode }: { mode: MailReply }) {
  return (
    <div className="border-t border-line-chrome">
      <TextComposer {...useReply(mode)} />
    </div>
  )
})
