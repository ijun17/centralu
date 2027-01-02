import { useEffect, type RefObject } from 'react'

export function useKeepInView(root: RefObject<HTMLElement | null>, cursor: number): void {
  useEffect(() => {
    root.current?.querySelector<HTMLElement>('[selected]')?.scrollIntoView({ block: 'nearest' })
  }, [root, cursor])
}
