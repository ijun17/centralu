import { isRecord } from '@cc/protocol/client'

export type ImeKey = { key: string; isComposing: boolean; keyCode: number }

export function composingKey(e: ImeKey): boolean {
  return e.isComposing || e.key === 'Process' || e.keyCode === 229
}

export function isPlainEnter(e: ImeKey): boolean {
  return e.key === 'Enter' && !composingKey(e)
}

export function isPlainEscape(e: ImeKey): boolean {
  return e.key === 'Escape' && !composingKey(e)
}

export function letterOf(e: Pick<KeyboardEvent, 'key' | 'code'>): string | null {
  const key = e.key.toLowerCase()
  if (/^[a-z]$/.test(key)) return key
  const spot = /^Key([A-Z])$/.exec(e.code)
  return spot ? spot[1]!.toLowerCase() : null
}

export function isTextEntry(target: EventTarget | null): boolean {
  if (!isRecord(target) || typeof target.tagName !== 'string') return false
  const tag = target.tagName
  if (target.isContentEditable === true || tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (tag !== 'INPUT') return false
  const type = (typeof target.type === 'string' && target.type ? target.type : 'text').toLowerCase()
  return !['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file'].includes(type)
}

let box: Node | null = null
if (typeof window !== 'undefined') {
  const hold = (e: Event) => void (box = isTextEntry(e.target) && e.target instanceof Node ? e.target : null)
  for (const kind of ['focusin', 'pointerdown', 'submit']) window.addEventListener(kind, hold, true)
  window.addEventListener(
    'keydown',
    (e) => {
      const inBox = isTextEntry(e.target)
      if (inBox) hold(e)
      if (isPlainEscape(e) || (inBox ? isPlainEnter(e) && e.target instanceof HTMLInputElement : ['Tab', 'ArrowUp', 'ArrowDown'].includes(e.key))) box = null
    },
    true,
  )
}

export function isTyping(e: Pick<KeyboardEvent, 'target'>): boolean {
  return isTextEntry(e.target) || (box !== null && !box.isConnected)
}

export function pressesItself(target: EventTarget | null): boolean {
  return isRecord(target) && typeof target.closest === 'function' && target.closest.call(target, 'button, a[href], [role="button"]') !== null
}

export function confirmKeyAction(e: ImeKey & { onButton: boolean }): 'confirm' | 'cancel' | null {
  if (composingKey(e)) return null
  if (e.key === 'Escape') return 'cancel'
  if (e.key === 'Enter' && !e.onButton) return 'confirm'
  return null
}

export function navKeyOf(
  e: Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'isComposing' | 'target'>,
): -1 | 1 | null {
  if (e.isComposing || e.shiftKey || e.ctrlKey || isTextEntry(e.target)) return null
  if (e.metaKey && !e.altKey) {
    if (e.code === 'BracketLeft' || e.key === '[') return -1
    if (e.code === 'BracketRight' || e.key === ']') return 1
  }
  if (e.altKey && !e.metaKey) {
    if (e.key === 'ArrowLeft') return -1
    if (e.key === 'ArrowRight') return 1
  }
  return null
}

export function navButtonOf(button: number): -1 | 1 | null {
  return button === 3 ? -1 : button === 4 ? 1 : null
}

