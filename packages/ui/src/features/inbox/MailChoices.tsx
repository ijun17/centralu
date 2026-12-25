import { closingFiles, osPathBaseName, type MailItem } from '@cc/protocol/client'
import { READING_WIDTH } from '../../components/bubble.js'
import { ChoiceList, type OwnRow } from '../../components/ChoiceList.js'
import { choicesLabel } from './mailLabels.js'
import { useMailPick } from './useMailPick.js'

export const answerIn = (mails: readonly MailItem[], askId: string): MailItem | null =>
  mails.reduce<MailItem | null>((first, m) => (m.replyTo === askId && m.sender.kind === 'person' && (first === null || m.createdAt < first.createdAt) ? m : first), null)

function ownWordsIn(answer: MailItem): string {
  const { text, attachments, secrets } = closingFiles(answer)
  return text || [...secrets.map((s) => s.name), ...attachments.map((a) => osPathBaseName(a.path))].join(', ')
}

export function MailChoices({ mail: m, open, answer, ownRow, className = '' }: { mail: MailItem; open: boolean; answer: MailItem | null; ownRow?: OwnRow | undefined; className?: string }) {
  const { picked: sending, pick } = useMailPick(m)
  if (!m.choices) return null
  const picked = sending ?? (answer?.choice?.n || null)
  return (
    <div className={`${READING_WIDTH} ${className}`}>
      <ChoiceList
        choices={m.choices}
        label={choicesLabel(m.answered, picked !== null, open)}
        picked={picked === null ? null : picked - 1}
        locked={sending !== null || !open}
        onPick={pick}
        ownRow={ownRow}
        ownWords={answer && picked === null ? ownWordsIn(answer) : null}
        testId={`mail-ask-choices-${m.id}`}
      />
    </div>
  )
}
