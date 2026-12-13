import { mayTakeFocus } from '../../components/offerFocus.js'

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
