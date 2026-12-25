export function bubbleLook(side: 'mine' | 'theirs', waits = false): string {
  if (side === 'mine') return 'border-line-bubble-mine bg-surface-hover text-ink'
  return `${waits ? 'border-ink-signal' : 'border-line'} bg-surface-raised text-ink`
}

export const messageBubble = (side: 'mine' | 'theirs', waits = false): string => `rounded-bubble border px-3 py-2 ${bubbleLook(side, waits)}`

export const mailBubble = (side: 'mine' | 'theirs', waits = false): string => `min-w-0 ${side === 'mine' ? 'max-w-[75%]' : 'w-full'} text-md ${messageBubble(side, waits)}`
