import { createContext, useContext, type ReactNode } from 'react'
import type { Platform, PlatformCapabilities } from '@cc/platform/ports'

const PlatformContext = createContext<Platform | null>(null)

export function PlatformProvider({ platform, children }: { platform: Platform; children: ReactNode }) {
  return <PlatformContext.Provider value={platform}>{children}</PlatformContext.Provider>
}

export function usePlatform(): Platform {
  const p = useContext(PlatformContext)
  if (!p) throw new Error('usePlatform was called outside of PlatformProvider')
  return p
}

export function useCapability<K extends keyof PlatformCapabilities>(k: K): PlatformCapabilities[K] {
  return usePlatform().capabilities[k]
}
