import { useSyncExternalStore } from 'react'
import { onThemeChange } from '../../app/textZoom.js'
import { activeTheme } from '../miniapp-frame/hostStyles.js'

export const useShownMode = () => useSyncExternalStore(onThemeChange, () => activeTheme())
