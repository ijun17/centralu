import { memo } from 'react'
import type { MailItem } from '@cc/protocol/client'
import { DOCK_SHADOW } from './MessageDock.jsx'
import { ReplyStrip } from './ReplyStrip.jsx'
import { TextComposer } from './TextComposer.jsx'
import { useReply } from './useReply.js'

export const ReplyBox = memo(function ReplyBox({ mail, own, older, pressed, onClose }: { mail: MailItem; own: boolean; older: boolean; pressed: number; onClose: () => void }) {
  const { box, answered, release } = useReply(mail)
  const close = () => {
    if (answered) release()
    onClose()
  }
  const closes = own || answered
  return (
    <reply-box className={`block ${DOCK_SHADOW}`}>
      <TextComposer
        {...box}
        label="Your reply"
        placeholder="Reply"
        testId="mail-reply"
        sendTestId="mail-send"
        pressed={pressed}
        strip={<ReplyStrip mail={closes || older ? mail : null} answered={answered} onClose={closes ? close : undefined} />}
        onEscape={closes ? close : undefined}
      />
    </reply-box>
  )
})
