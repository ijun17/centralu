import { useEffect, useState } from 'react'
import { readStored, writeStored } from '../../../app/stored.js'
import { useStore } from '../../../store/store.js'

const CACHE_KEY = 'cc-sidebar-layout'

function cachedLayout(): string | null {
  const cached = readStored(CACHE_KEY)
  return typeof cached === 'string' ? cached : null
}

export function useShownLayout(): string | null {
  const ready = useStore((s) => s.workspaceReady)
  const held = useStore((s) => s.prefs.sidebarLayout?.now ?? null)
  const [cached] = useState(cachedLayout)
  useEffect(() => {
    if (ready) writeStored(CACHE_KEY, held)
  }, [ready, held])
  return ready ? held : (held ?? cached)
}
