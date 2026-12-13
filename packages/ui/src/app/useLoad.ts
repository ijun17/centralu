import { errorMessage } from '@cc/protocol/client'
import { useCallback, useEffect, useRef, useState, type DependencyList } from 'react'

export type Loaded<T> = {
  data: T | undefined
  error: string | null
  loading: boolean
}

export type Load<T> = Loaded<T> & {
  reload: () => Promise<void>
}

const IDLE: Loaded<never> = { data: undefined, error: null, loading: false }

export function loadErrorText(e: unknown): string {
  const text = errorMessage(e)
  return text.trim() || 'Unknown error'
}

export function createLoader<T>(show: (update: (shown: Loaded<T>) => Loaded<T>) => void) {
  let current = 0
  return {
    async read(ask: () => Promise<T> | null, keep: boolean): Promise<void> {
      const id = ++current
      let pending: Promise<T> | null
      try {
        pending = ask()
      } catch (e) {
        show(() => ({ data: undefined, error: loadErrorText(e), loading: false }))
        return
      }
      if (!pending) {
        show(() => IDLE)
        return
      }
      show((s) => (keep ? { ...s, loading: true } : { data: undefined, error: null, loading: true }))
      try {
        const data = await pending
        if (id === current) show(() => ({ data, error: null, loading: false }))
      } catch (e) {
        if (id === current) show((s) => ({ data: keep ? s.data : undefined, error: loadErrorText(e), loading: false }))
      }
    },
    drop(): void {
      current++
    },
  }
}

export function useLoad<T>(
  read: () => Promise<T> | null,
  deps: DependencyList,
  refresh: DependencyList = [],
  { delayMs = 0, keepLast = false }: { delayMs?: number; keepLast?: boolean } = {},
): Load<T> {
  const [shown, setShown] = useState<Loaded<T>>({ data: undefined, error: null, loading: true })
  const [loader] = useState(() => createLoader<T>(setShown))
  const latest = useRef(read)
  latest.current = read

  const start = (keep: boolean) => {
    if (delayMs <= 0) {
      void loader.read(latest.current, keep)
      return () => {}
    }
    const t = setTimeout(() => void loader.read(latest.current, keep), delayMs)
    return () => clearTimeout(t)
  }

  useEffect(() => {
    const cancel = start(keepLast)
    return () => {
      cancel()
      loader.drop()
    }
  }, deps)

  const refreshed = useRef(false)
  useEffect(() => {
    if (!refreshed.current) {
      refreshed.current = true
      return
    }
    return start(true)
  }, refresh)

  const reload = useCallback(() => loader.read(latest.current, true), [loader])
  return { ...shown, reload }
}
