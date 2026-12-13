export type ComposerKey = {
  key: string
  shiftKey: boolean
  metaKey: boolean
  ctrlKey: boolean
  composing: boolean
}

export function isComposerSendKey(e: ComposerKey, sendWithModifierEnter: boolean): boolean {
  if (e.composing || e.key !== 'Enter') return false
  if (sendWithModifierEnter) return e.metaKey || e.ctrlKey
  return !e.shiftKey
}

export type AutocompleteKeyAction = 'down' | 'up' | 'close' | 'pick'

export function autocompleteKeyAction(e: Pick<KeyboardEvent, 'key' | 'shiftKey'>): AutocompleteKeyAction | null {
  if (e.key === 'ArrowDown') return 'down'
  if (e.key === 'ArrowUp') return 'up'
  if (e.key === 'Escape') return 'close'
  if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey) return 'pick'
  return null
}
