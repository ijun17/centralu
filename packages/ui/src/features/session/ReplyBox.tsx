import { memo } from 'react'
import type { MailItem } from '@cc/protocol/client'
import { DOCK_SHADOW } from './MessageDock.jsx'
import { ReplyStrip } from './ReplyStrip.jsx'
import { TextComposer } from './TextComposer.jsx'
import { useReply } from './useReply.js'

export const ReplyBox = memo(function ReplyBox({ mail, own, pressed, onClose }: { mail: MailItem; own: boolean; pressed: number; onClose: () => void }) {
  const { box, answered, release } = useReply(mail)
  const close = () => {
    if (answered) release()
    onClose()
  }
  const strip = own || answered
  return (
    <div className={DOCK_SHADOW}>
      <TextComposer
        {...box}
        label="Your reply"
        placeholder="Reply"
        testId="mail-reply"
        sendTestId="mail-send"
        pressed={pressed}
        strip={<ReplyStrip key={mail.id} mail={strip ? mail : null} answered={answered} onClose={close} />}
        onEscape={strip ? close : undefined}
      />
    </div>
  )
})
