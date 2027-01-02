import { useEffect, type RefObject } from 'react'
import { mayTakeFocus } from '../../components/offerFocus.js'
import { useStore } from '../../store/store.js'
import { isCovered } from '../../store/layers.js'

export type ComposerFocusAnswer = 'take' | 'decline' | 'wait'

export function composerFocusAnswer(x: {
  asked: boolean
  covered: boolean
  approval: boolean
  holder: EventTarget | null
  input: EventTarget | null
}): ComposerFocusAnswer {
  if (!x.asked || x.covered) return 'wait'
  if (x.approval || !mayTakeFocus(x.holder, x.input)) return 'decline'
  return 'take'
}

export function useComposerFocus(sessionId: string, inputRef: RefObject<HTMLTextAreaElement | null>): void {
  const asked = useStore((s) => s.composerFocusFor?.sessionId === sessionId)
  const covered = useStore((s) => s.composerFocusFor?.sessionId === sessionId && (isCovered(s, 'request') || (!s.replyingTo[sessionId] && s.focusedSessionId !== sessionId)))
  const approval = useStore((s) => s.composerFocusFor?.sessionId === sessionId && !s.replyingTo[sessionId] && !!s.sessions[sessionId]?.pendingApproval)
  const replying = useStore((s) => s.replyingTo[sessionId])
  useEffect(() => {
    const input = inputRef.current
    const answer = composerFocusAnswer({ asked, covered, approval, holder: document.activeElement, input })
    if (answer === 'wait') return
    const caret = useStore.getState().composerFocusFor?.caret
    if (answer === 'take') {
      input?.focus({ preventScroll: true })
      if (caret !== undefined) input?.setSelectionRange(caret, caret)
    }
    if (useStore.getState().composerFocusFor?.sessionId === sessionId) useStore.getState().askComposerFocus(null)
  }, [sessionId, asked, covered, approval, replying, inputRef])
}
