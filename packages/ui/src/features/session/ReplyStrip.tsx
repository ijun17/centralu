import { useLayoutEffect, useState } from 'react'
import type { MailItem } from '@cc/protocol/client'
import { partyName } from '@cc/core'
import { Fold } from '../../components/Fold.js'
import { CloseIcon } from '../../components/icons.jsx'
import { IconButton } from '../../components/IconButton.jsx'
import { useHeld } from '../../components/presence.js'
import { firstSentence } from './firstSentence.js'

export function ReplyStrip({ mail, before, answered, onClose }: { mail: MailItem | null; before: MailItem | null; answered: boolean; onClose: () => void }) {
  const [drawn, setDrawn] = useState(before)
  useLayoutEffect(() => setDrawn(mail), [mail])
  const shown = useHeld(drawn)
  const words = shown && firstSentence(shown.body)
  return (
    <Fold open={drawn !== null}>
      {shown && (
        <div className="flex items-center gap-2 border-b border-line py-1.5 pl-3.5 pr-2.5 text-xs" data-testid="reply-strip">
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="flex min-w-0 gap-1 text-ink">
              <span className="min-w-0 truncate" data-testid="reply-strip-to" title={partyName(shown.sender)}>Reply to {partyName(shown.sender)}</span>
              <span className="shrink-0" role="status">{answered && <span className="cc-setup-swap text-ink-muted">· Already answered</span>}</span>
            </span>
            {words && <span className="truncate text-ink-faint" title={words}>{words}</span>}
          </div>
          <IconButton label="Close reply" onClick={onClose} testId="reply-strip-close" placement="top" align="right" className="shrink-0">
            <CloseIcon />
          </IconButton>
        </div>
      )}
    </Fold>
  )
}
