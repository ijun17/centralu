import { useEffect, useState } from 'react'

export function onThemeChange(heard: () => void): () => void {
  window.addEventListener('cc-themechange', heard)
  return () => window.removeEventListener('cc-themechange', heard)
}

export function textZoom(): number {
  const zoom = typeof document === 'undefined' ? 1 : Number(getComputedStyle(document.documentElement).getPropertyValue('--text-zoom'))
  return zoom > 0 ? zoom : 1
}

export function useTextZoom(): number {
  const [zoom, setZoom] = useState(textZoom)
  useEffect(() => {
    const read = () => setZoom(textZoom())
    read()
    return onThemeChange(read)
  }, [])
  return zoom
}
