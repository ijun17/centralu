import type { KeyboardEvent } from 'react'
import { composingKey } from '../../app/keys.js'
import { useStore } from '../../store/store.js'
import { isComposerSendKey } from './composerKeys.js'

export function useSendKey(): (e: KeyboardEvent) => boolean {
  const sendWithModifierEnter = useStore((s) => s.prefs.sendWithModifierEnter)
  return (e) => {
    const key = { key: e.key, shiftKey: e.shiftKey, metaKey: e.metaKey, ctrlKey: e.ctrlKey, composing: composingKey(e.nativeEvent) }
    if (!isComposerSendKey(key, sendWithModifierEnter)) return false
    e.preventDefault()
    return true
  }
}
