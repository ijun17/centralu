import { createContext, useContext, useEffect, type ReactNode } from 'react'
import { useAutoApplyUpdate, type InstalledUpdate } from '../features/settings/apply-update.js'
import { numberOnIcon } from '../store/inbox.js'
import { useStore } from '../store/store.js'
import { usePlatform } from './PlatformProvider.jsx'

const Installed = createContext<InstalledUpdate>({ update: null, relaunch: undefined, waiting: null })
export const useInstalledUpdate = (): InstalledUpdate => useContext(Installed)

export function WindowDuties({ children }: { children: ReactNode }) {
  const { system } = usePlatform()
  const onIcon = useStore(numberOnIcon)
  useEffect(() => void system.setBadge(onIcon), [system, onIcon])
  return <Installed.Provider value={useAutoApplyUpdate()}>{children}</Installed.Provider>
}
