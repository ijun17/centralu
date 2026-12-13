import { useCallback } from 'react'
import type { ShortcutKeys } from '@cc/platform/ports'
import { useCapability } from './PlatformProvider.jsx'

const TOKENS = { mod: 'mod', alt: 'alt' } as const

export function shortcut(keys: ShortcutKeys, ...parts: string[]): string {
  return parts
    .map((p) => (p === TOKENS.mod ? keys.mod : p === TOKENS.alt ? keys.alt : p))
    .join(keys.join)
}

export function useShortcut(): (...parts: string[]) => string {
  const keys = useCapability('shortcutKeys')
  return useCallback((...parts: string[]) => shortcut(keys, ...parts), [keys])
}

export function navShortcut(keys: ShortcutKeys, dir: -1 | 1): string {
  return keys.join === '' ? shortcut(keys, 'mod', dir < 0 ? '[' : ']') : shortcut(keys, 'alt', dir < 0 ? '←' : '→')
}

export function useNavShortcut(): (dir: -1 | 1) => string {
  const keys = useCapability('shortcutKeys')
  return useCallback((dir: -1 | 1) => navShortcut(keys, dir), [keys])
}
