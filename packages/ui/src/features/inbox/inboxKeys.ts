import { composingKey, letterOf } from '../../app/keys.js'
import { isCovered, type CoveringLayers } from '../../store/layers.js'

export type InboxKeyAction = 'down' | 'up' | 'open' | 'done' | 'allow' | 'deny' | 'choose' | 'tab' | 'close'

export function inboxKeyAction(
  e: Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'> &
    Partial<Pick<KeyboardEvent, 'isComposing' | 'keyCode' | 'repeat'>>,
  ctx: { typing: boolean; covered: boolean; onButton?: boolean },
): InboxKeyAction | null {
  if (ctx.covered) return null
  if (composingKey({ key: e.key, isComposing: !!e.isComposing, keyCode: e.keyCode ?? 0 })) return null
  if (e.key === 'Tab') return e.metaKey || e.ctrlKey || e.altKey ? null : 'tab'
  if (ctx.typing) return null
  if (e.key === 'Escape') return 'close'
  if (e.metaKey || e.ctrlKey || e.altKey) return null
  if (e.key === 'ArrowDown') return 'down'
  if (e.key === 'ArrowUp') return 'up'
  if (e.key === 'Enter') return ctx.onButton ? null : 'open'
  if (/^[1-6]$/.test(e.key)) return e.shiftKey || e.repeat ? null : 'choose'
  const letter = letterOf(e)
  if (letter === 'y' || letter === 'n') return e.shiftKey || e.repeat ? null : letter === 'y' ? 'allow' : 'deny'
  if (e.shiftKey) return null
  if (letter === 'j') return 'down'
  if (letter === 'k') return 'up'
  if (letter === 'd') return e.repeat ? null : 'done'
  return null
}

export function inboxCovered(st: CoveringLayers): boolean {
  return isCovered(st, 'inbox')
}

