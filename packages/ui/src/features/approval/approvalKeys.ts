import { useEffect, useState } from 'react'
import { isRecord } from '@cc/protocol/client'
import { isCovered, type CoveringLayers } from '../../store/layers.js'
import { composingKey, letterOf } from '../../app/keys.js'

export type Answer = 'allow' | 'deny'

export function approvalCardCovered(
  st: CoveringLayers & { focusedSessionId: string | null },
  sessionId: string,
): boolean {
  return isCovered(st) || st.focusedSessionId !== sessionId
}

export function approvalKeyAction(
  e: Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'> &
    Partial<Pick<KeyboardEvent, 'isComposing' | 'keyCode'>> & { repeat?: boolean },
  ctx: {
    typing: boolean
    covered: boolean
    inComposer?: boolean
  },
): Answer | null {
  if (e.repeat || ctx.covered) return null
  if (composingKey({ key: e.key, isComposing: !!e.isComposing, keyCode: e.keyCode ?? 0 })) return null
  const combo = approvalComboOf(e)
  if (combo) return ctx.inComposer || !ctx.typing ? combo : null
  if (e.metaKey || e.ctrlKey || e.shiftKey) return null
  if (ctx.typing) return null
  const k = letterOf(e)
  if (k === 'y') return 'allow'
  if (k === 'n') return 'deny'
  return null
}

export const APPROVAL_COMBOS = {
  allow: ['mod', '⇧Y'],
  deny: ['mod', '⇧D'],
} as const

function approvalComboOf(
  e: Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>,
): Answer | null {
  if (!(e.metaKey || e.ctrlKey) || !e.shiftKey || e.altKey) return null
  const k = letterOf(e)
  if (k === 'y') return 'allow'
  if (k === 'd') return 'deny'
  return null
}

export function composerOf(target: EventTarget | null): string | null {
  const id = isRecord(target) && isRecord(target.dataset) ? target.dataset.composerSession : null
  return typeof id === 'string' ? id : null
}

export function useComposerFocused(sessionId: string): boolean {
  const [focused, setFocused] = useState(
    () => composerOf(typeof document === 'undefined' ? null : document.activeElement) === sessionId,
  )
  useEffect(() => {
    let live = true
    const update = () =>
      queueMicrotask(() => {
        if (live) setFocused(composerOf(document.activeElement) === sessionId)
      })
    update()
    document.addEventListener('focusin', update)
    document.addEventListener('focusout', update)
    return () => {
      live = false
      document.removeEventListener('focusin', update)
      document.removeEventListener('focusout', update)
    }
  }, [sessionId])
  return focused
}

export type AnswerKeys = Record<Answer, string>

export const BARE_KEYS: AnswerKeys = { allow: 'y', deny: 'n' }
