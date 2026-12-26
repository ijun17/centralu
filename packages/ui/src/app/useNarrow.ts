import { createRef, useEffect, useState, type RefObject } from 'react'
import { NARROW_BELOW, projectScreenOf, useStore, type AppState } from '../store/store.js'
import { useDismiss } from '../components/useDismiss.js'

const QUERY = `(max-width: ${NARROW_BELOW - 0.02}px)`

export function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(() => window.matchMedia(QUERY).matches)
  useEffect(() => {
    const media = window.matchMedia(QUERY)
    const onChange = () => setNarrow(media.matches)
    media.addEventListener('change', onChange)
    onChange()
    return () => media.removeEventListener('change', onChange)
  }, [])
  return narrow
}

export function useSidebarShown(): boolean {
  const narrow = useNarrow()
  return useStore((s) => (narrow ? s.over === 'sidebar' : !s.sidebarHidden))
}

export const OVER_SLIDE = 'transition-[translate,opacity] duration-200 ease-out motion-reduce:transition-none'

export type Over = NonNullable<AppState['over']>

export const overToggles: Record<Over, RefObject<HTMLButtonElement | null>> = { sidebar: createRef(), evidence: createRef(), 'assistant-sessions': createRef() }

type Leaves = (now: AppState, before: AppState) => boolean

export const screenChanged: Leaves = (now, before) =>
  now.focusedSessionId !== before.focusedSessionId || now.view !== before.view || projectScreenOf(now) !== projectScreenOf(before)

export function useOver(which: Over, layer: RefObject<HTMLElement | null>, leaves: Leaves): { narrow: boolean; over: boolean } {
  const narrow = useNarrow()
  const over = useStore((s) => narrow && s.over === which)
  const closeOver = useStore((s) => s.closeOver)
  useDismiss({ open: over, onClose: closeOver, refs: [layer, overToggles[which]], closeOnBlur: false })
  useEffect(() => {
    if (!over) return
    return useStore.subscribe((now, before) => {
      if (leaves(now, before)) now.closeOver()
    })
  }, [over, leaves])
  return { narrow, over }
}
