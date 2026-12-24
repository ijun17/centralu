import { useState, type CSSProperties } from 'react'
import { Modal } from '../../components/Modal.jsx'

export function ZoomableImage({
  src,
  alt,
  thumbClassName,
  style,
  onError,
  onLoad,
}: {
  src: string
  alt: string
  thumbClassName: string
  style?: CSSProperties
  onError?: () => void
  onLoad?: (img: HTMLImageElement) => void
}) {
  const [zoom, setZoom] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setZoom(true)} title={alt} className="block cursor-zoom-in">
        <img src={src} alt={alt} className={thumbClassName} style={style} onError={onError} onLoad={onLoad && ((e) => onLoad(e.currentTarget))} />
      </button>
      {zoom && (
        <Modal onClose={() => setZoom(false)} testId="image-lightbox">
          <img
            src={src}
            alt={alt}
            className="max-h-[calc(90vh/var(--text-zoom))] max-w-[calc(92vw/var(--text-zoom))] rounded-lg border border-line"
          />
        </Modal>
      )}
    </>
  )
}
