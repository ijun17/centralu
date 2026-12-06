import type { InboxItem } from '@cc/core'
import type { TurnStop } from '@cc/protocol/client'
import { interruptionLabel, stateLabel, turnStopLabel } from '../../components/primitives.jsx'

const NEEDS_ANSWER = 'Needs your answer'
const NEEDS_APPROVAL = 'Needs approval'

/** The state words of a row that waits on the person's answer: drawn in `ink` at 500, every other in `ink-faint` (design-system.md §1) */
export const ANSWER_WORDS: ReadonlySet<string> = new Set([NEEDS_ANSWER, NEEDS_APPROVAL])

/**
 * What a waiting list row says it waits for. Why a stopped turn stopped says more than the state it stopped in (#698),
 * in the note's words (`turnStopLabel`), and an open question is listed as an approval is but is not one: it is
 * answered, not allowed, so it reads as the proposals do, "Needs your answer", not "Needs approval" (docs/ux-writing.md 1.12).
 * A finished turn is "Finished", the word the capsule's peek says of it ("<name> finished"), not the state's "Idle".
 */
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
