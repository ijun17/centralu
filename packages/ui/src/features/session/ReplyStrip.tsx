import type { MailItem, MailParty } from '@cc/protocol/client'
import { Fold } from '../../components/Fold.js'
import { CloseIcon } from '../../components/icons.jsx'
import { IconButton } from '../../components/IconButton.jsx'
import { useHeld } from '../../components/presence.js'
import { usePartyName } from './PartyName.js'
import { firstSentence } from './firstSentence.js'

export function ReplyStrip({ mail, answered, onClose }: { mail: MailItem | null; answered: boolean; onClose?: () => void }) {
  const shown = useHeld(mail)
  const words = shown && firstSentence(shown.body)
  return (
    <Fold open={mail !== null}>
      {shown && (
        <div className="flex items-center gap-2 border-b border-line py-1.5 pl-3.5 pr-2.5 text-xs" data-testid="reply-strip">
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="flex min-w-0 gap-1 text-ink">
              <ReplyTo party={shown.sender} />
              <span className="shrink-0" role="status">{answered && <span className="cc-setup-swap text-ink-muted">· Already answered</span>}</span>
            </span>
            {words && <span className="truncate text-ink-faint" title={words}>{words}</span>}
          </div>
          {onClose && (
            <IconButton label="Close reply" onClick={onClose} testId="reply-strip-close" placement="top" align="right" className="shrink-0">
              <CloseIcon />
            </IconButton>
          )}
        </div>
      )}
    </Fold>
  )
}

function ReplyTo({ party }: { party: MailParty }) {
  const name = usePartyName(party)
  return <span className="min-w-0 truncate" data-testid="reply-strip-to" title={name}>Reply to {name}</span>
}
