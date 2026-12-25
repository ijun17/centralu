import { createContext, useContext, useEffect, useMemo, type RefObject } from 'react'

export type Layer = { inner: Set<Layer>; holds: (node: Node) => boolean }

export const OuterLayer = createContext<Layer | null>(null)

export const holdsInner = (layer: Layer, node: Node): boolean => [...layer.inner].some((l) => l.holds(node))

export function useLayer(surface: RefObject<Element | null>, open = true): { layer: Layer; inside: boolean } {
  const outer = useContext(OuterLayer)
  const layer = useMemo<Layer>(() => {
    const own: Layer = { inner: new Set(), holds: (node) => !!surface.current?.contains(node) || holdsInner(own, node) }
    return own
  }, [surface])
  useEffect(() => {
    if (!outer || !open) return
    outer.inner.add(layer)
    return () => void outer.inner.delete(layer)
  }, [outer, layer, open])
  return { layer, inside: outer !== null }
}
