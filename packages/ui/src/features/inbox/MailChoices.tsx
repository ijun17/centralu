import type { MailItem } from '@cc/protocol/client'
import { ChoiceList } from '../../components/ChoiceList.js'
import { choicesLabel } from './mailLabels.js'
import { useMailPick } from './useMailPick.js'

export const pickedIn = (replies: readonly MailItem[], askId: string): number | null =>
  replies.find((r) => r.replyTo === askId && r.sender.kind === 'person' && r.choice !== null && r.choice.n > 0)?.choice?.n ?? null

export function MailChoices({ mail: m, open, pickedBefore, className }: { mail: MailItem; open: boolean; pickedBefore: number | null; className: string }) {
  const { picked: sending, pick } = useMailPick(m)
  if (!m.choices) return null
  const picked = sending ?? pickedBefore
  return (
    <div className={className}>
      <ChoiceList
        choices={m.choices}
        label={choicesLabel(m.answered, picked !== null, open)}
        picked={picked === null ? null : picked - 1}
        locked={sending !== null || !open}
        onPick={pick}
        testId={`mail-ask-choices-${m.id}`}
      />
    </div>
  )
}
