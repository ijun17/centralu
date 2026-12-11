/**
 * The colours of a message bubble, for every conversation (docs/design-system.md §7): the person's own words or anyone
 * else's. Never dashed (#1629). An answer's pieces take their own edges (`AnswerBubble`); one message takes `messageBubble`.
 */
export function bubbleLook(side: 'mine' | 'theirs'): string {
  return side === 'mine' ? 'border-line-bubble-mine bg-surface-hover text-ink' : 'border-line bg-surface-raised text-ink'
}

/** One message's bubble, wherever a message is drawn alone (the person's in a conversation, a mail): corner, edge, padding and colours; width stays with the caller */
export const messageBubble = (side: 'mine' | 'theirs'): string => `rounded-bubble border px-3 py-2 ${bubbleLook(side)}`
