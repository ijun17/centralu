import type { MailItem } from '@cc/protocol/client'
import { Button } from '../../components/Button.js'
import { ChoiceList } from '../../components/ChoiceList.js'
import { RelativeAge } from '../../components/RelativeAge.js'
import { WaitingCard, WaitingFooter } from '../../components/WaitingCard.js'
import { useStore } from '../../store/store.js'
import { projectLabelOf } from '../../store/names.js'
import { Markdown } from '../session/Markdown.js'
import { choicesLabel } from './mailLabels.js'
import { PartyName } from './PartyName.js'
import { useMailPick } from './useMailPick.js'

/**
 * A mail waiting on the person's reply, where a session pane in the Inbox puts what waits on them (design §8): who sent it and
 * their project, its words, its choices as buttons, and Done, so it is set aside without a reply. A press sends that choice by its
 * number; the person's own words go through the pane's reply box under it. While a pick is on its way the list is locked; a refused
 * one unlocks it.
 */
export function WaitingMail({ mail: m }: { mail: MailItem }) {
  const done = useStore((s) => s.doneMail)
  const project = useStore((s) => {
    const own = m.sender.sessionId === null ? undefined : s.sessions[m.sender.sessionId]
    return own ? projectLabelOf(s.projects, own.projectId) : ''
  })
  const { picked, pick } = useMailPick(m)
  return (
    // Every such mail waits on the person, so a state word would say nothing: the card names who sent it, their project and its age
    <WaitingCard
      pill={null}
      testId={`mail-ask-${m.id}`}
      subtitleTestId={`mail-ask-from-${m.id}`}
      subtitle={
        <span className="flex items-baseline gap-2">
          <PartyName party={m.sender} />
          {project && <span data-testid={`mail-ask-project-${m.id}`}>{project}</span>}
          <span className="readout">
            <RelativeAge when={m.createdAt} />
          </span>
        </span>
      }
    >
      <div className="px-3 pt-2 text-md text-ink" data-testid={`mail-ask-text-${m.id}`}>
        <Markdown text={m.body} projectRoot={null} />
      </div>
      {m.choices && (
        <div className="px-3">
          <ChoiceList
            choices={m.choices}
            label={choicesLabel(false, picked !== null, true)}
            picked={picked === null ? null : picked - 1}
            locked={picked !== null}
            onPick={pick}
            testId={`mail-ask-choices-${m.id}`}
          />
        </div>
      )}
      {/* Done: it needs nothing from the person, and leaves the list without a reply; its sender is told (design §5.4) */}
      <WaitingFooter>
        <Button size="sm" variant="quiet" disabled={picked !== null} onClick={() => void done(m.id)} data-testid={`mail-done-${m.id}`}>
          Done
        </Button>
      </WaitingFooter>
    </WaitingCard>
  )
}
