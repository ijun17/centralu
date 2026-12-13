import { frameDragEndInPage } from './engine.js'
import type { PlatformCapabilities, ShortcutKeys } from './ports/index.js'

export const MAC_SHORTCUT_KEYS: ShortcutKeys = { mod: '⌘', alt: '⌥', join: '' }

export const ANY_FILE_MANAGER = 'file manager'

export function defaultCapabilities(over: Partial<PlatformCapabilities> = {}): PlatformCapabilities {
  return {
    windowControlsInset: 0,
    shortcutKeys: MAC_SHORTCUT_KEYS,
    fileManagerName: ANY_FILE_MANAGER,
    windowControls: false,
    servesHost: false,
    frameDragEndInPage: frameDragEndInPage(),
    ...over,
  }
}

export function badgeCount(count: number): number {
  return Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0
}
