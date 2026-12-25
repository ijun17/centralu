import { useSyncExternalStore } from 'react'
import { activeTheme } from '../miniapp-frame/hostStyles.js'

function onThemeChange(heard: () => void): () => void {
  window.addEventListener('cc-themechange', heard)
  return () => window.removeEventListener('cc-themechange', heard)
}

export const useShownMode = () => useSyncExternalStore(onThemeChange, () => activeTheme())
