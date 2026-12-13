import type { InboxItem } from '@cc/core'
import type { TurnStop } from '@cc/protocol/client'
import { interruptionLabel, stateLabel, turnStopLabel } from '../../components/primitives.jsx'

const NEEDS_ANSWER = 'Needs your answer'
const NEEDS_APPROVAL = 'Needs approval'

export const ANSWER_WORDS: ReadonlySet<string> = new Set([NEEDS_ANSWER, NEEDS_APPROVAL])

export function inboxStateLabel(
  it: Pick<InboxItem, 'state' | 'proposal' | 'interruption' | 'asking'>,
  stop: TurnStop | null,
  now = Date.now(),
): string {
  if (it.proposal) return NEEDS_ANSWER
  if (stop) return turnStopLabel(stop, now)
  if (it.interruption) return interruptionLabel(it.interruption)
  if (it.state === 'waiting_approval') return it.asking ? NEEDS_ANSWER : NEEDS_APPROVAL
  if (it.state === 'waiting_input') return 'Finished'
  return stateLabel(it.state)
}
