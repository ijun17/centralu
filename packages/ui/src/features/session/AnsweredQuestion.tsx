import { useEffect } from 'react'
import { usePlatform } from '../../app/PlatformProvider.js'
import { useLoad } from '../../app/useLoad.js'
import { Button } from '../../components/Button.js'
import { StepIcon } from '../../components/icons.js'
import { useStore } from '../../store/store.js'
import { mailIdsIn } from '../../store/transcript.js'
import { firstSentence } from './firstSentence.js'

export function AnsweredQuestion({ mailId, sessionId }: { mailId: string; sessionId: string }) {
  const platform = usePlatform()
  const peekMail = useStore((s) => s.peekMail)
  const words = useStore((s) => {
    const peek = s.mailPeeks[mailId]
    return peek?.state === 'read' ? firstSentence(peek.mail.body) : ''
  })
  const loaded = useStore((s) => s.chat[sessionId]?.find((it) => it.storedSeq !== undefined && mailIdsIn([it]).includes(mailId))?.storedSeq)
  const away = loaded === undefined
  const asked = useLoad(() => (away ? platform.messages.mailRow({ sessionId, mailId }) : null), [platform, sessionId, mailId, away])
  useEffect(() => void peekMail([mailId]), [mailId, peekMail])
  const seq = loaded ?? asked.data?.seq ?? null
  if (!words) return null
  const line = (
    <>
      <span className="flex -rotate-90">
        <StepIcon dir={1} size={10} />
      </span>
      <span className="min-w-0 truncate">{words}</span>
    </>
  )
  const place = 'flex min-w-0 max-w-full items-center gap-1.5 text-left'
  return (
    <div className="-mx-3 mb-1.5 border-b border-line-bubble-mine px-3 pb-1.5 text-xs text-ink-faint" title={words} data-testid="answered-question">
      {seq === null ? (
        <span className={`py-0.5 ${place}`}>{line}</span>
      ) : (
        <Button variant="ghost" size="sm" className={`-mx-2 ${place}`} onClick={() => useStore.getState().goToRow(sessionId, seq)} data-testid="answered-question-go">
          {line}
        </Button>
      )}
    </div>
  )
}
