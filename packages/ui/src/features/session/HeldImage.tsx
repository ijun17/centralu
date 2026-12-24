import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react'
import type { Platform } from '@cc/platform/ports'
import { Surface } from '../../components/Surface.jsx'
import { images, UNDRAWABLE, type ImageAnswer, type ImageMissing, type ImageShown, type ImageSize } from '../../store/images.js'
import { sessionReachable } from '../../store/selectors.js'
import { useStore } from '../../store/store.js'
import { ZoomableImage } from './ZoomableImage.jsx'

export function useHeldImage(key: string): ImageShown {
  const hold = useCallback((changed: () => void) => images.hold(key, changed), [key])
  const shown = () => images.shown(key)
  return useSyncExternalStore(hold, shown, shown)
}

function reserved({ width, height }: ImageSize, maxRem: number): CSSProperties {
  return { aspectRatio: `auto ${width} / ${height}`, width: `min(${width}px + 2px, (${maxRem}rem - 2px) * ${width / height} + 2px)`, objectFit: 'contain' }
}

export const whyMissing = ({ reason, message }: ImageMissing): string => (reason === 'failed' ? `Could not ask for this image: ${message}` : message)

export function HeldImage({
  imageKey,
  read,
  sessionId,
  alt,
  look,
  maxRem,
  frame,
  missing,
}: {
  imageKey: string
  read: (platform: Platform) => Promise<ImageAnswer>
  sessionId?: string
  alt: string
  look: string
  maxRem?: number
  frame: (img: ReactNode) => ReactNode
  missing: (why: ImageMissing) => ReactNode
}) {
  const platform = useStore((s) => s.platform)
  const reachable = useStore((s) => sessionReachable(s, sessionId ?? ''))
  const shown = useHeldImage(imageKey)
  const [near, setNear] = useState(() => typeof IntersectionObserver === 'undefined')
  const [broken, setBroken] = useState(false)
  const waiting = shown === null
  const box = useRef<HTMLSpanElement>(null)
  const latestRead = useRef(read)
  latestRead.current = read

  useEffect(() => {
    if (near || !box.current) return
    const io = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && setNear(true), {
      root: box.current.closest('.cc-scroll-overlay'),
      rootMargin: '400px 0px',
    })
    io.observe(box.current)
    return () => io.disconnect()
  }, [near, waiting])

  useEffect(() => {
    if (platform && near) void images.want(imageKey, () => latestRead.current(platform))
  }, [near, platform, reachable, imageKey])

  const size = maxRem === undefined ? undefined : images.sizeOf(imageKey)
  const style = size && maxRem !== undefined ? reserved(size, maxRem) : undefined
  if (broken) return missing(UNDRAWABLE)
  if (shown?.ok) {
    return frame(
      <ZoomableImage
        src={shown.url}
        alt={alt}
        thumbClassName={look}
        style={style}
        onError={() => setBroken(true)}
        onLoad={(img) => {
          if (img.naturalWidth === 0 || img.naturalHeight === 0) setBroken(true)
          else images.measured(imageKey, { width: img.naturalWidth, height: img.naturalHeight })
        }}
      />,
    )
  }
  if (shown) return missing(shown)
  return frame(
    <Surface
      as="span"
      ref={box}
      className={`block max-w-full ${style ? '' : 'h-20 w-60'}`}
      style={style}
      data-testid="image-waiting"
      aria-label={`Loading the image ${alt}`}
    />,
  )
}
