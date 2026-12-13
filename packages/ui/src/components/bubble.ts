export function bubbleLook(side: 'mine' | 'theirs'): string {
  return side === 'mine' ? 'border-line-bubble-mine bg-surface-hover text-ink' : 'border-line bg-surface-raised text-ink'
}

export const messageBubble = (side: 'mine' | 'theirs'): string => `rounded-bubble border px-3 py-2 ${bubbleLook(side)}`
