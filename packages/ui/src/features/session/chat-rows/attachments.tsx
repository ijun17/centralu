import { memo, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { type ChatAttachment } from '../../../store/store.js'
import { CloseIcon } from '../../../components/icons.jsx'
import { ZoomableImage } from '../ZoomableImage.jsx'

function AttachmentThumb({
  att,
  thumbClassName,
  chip,
  frame,
}: {
  att: ChatAttachment
  thumbClassName: string
  chip: ReactNode
  frame: (img: ReactNode) => ReactNode
}) {
  const [broken, setBroken] = useState(false)
  const src = useMemo(() => (att.data ? `data:${att.mime};base64,${att.data}` : null), [att.mime, att.data])
  if (att.kind !== 'image' || !src || broken) return <>{chip}</>
  return frame(<ZoomableImage src={src} alt={att.name} thumbClassName={thumbClassName} onError={() => setBroken(true)} />)
}

function AttachmentLabel({ att }: { att: ChatAttachment }) {
  return (
    <>
      <span className="readout text-2xs text-ink-faint" title={att.kind === 'image' ? 'Image' : 'File'}>
        {att.kind === 'image' ? 'IMG' : 'DOC'}
      </span>
      <span className="max-w-40 truncate">{att.name}</span>
    </>
  )
}

export function UserAttachment({ att }: { att: ChatAttachment }) {
  return (
    <AttachmentThumb
      att={att}
      thumbClassName="max-h-48 max-w-full rounded-lg border border-line-strong"
      chip={
        <span
          className="flex items-center gap-1.5 rounded-md border border-line bg-surface-raised px-2 py-1 text-xs text-ink-muted"
          data-testid="msg-user-attachment"
          title={att.name}
        >
          <AttachmentLabel att={att} />
        </span>
      }
      frame={(img) => <span data-testid="msg-user-attachment">{img}</span>}
    />
  )
}

export const AttachmentStrip = memo(function AttachmentStrip({
  attachments,
  uploading,
  onRemove,
}: {
  attachments: ChatAttachment[]
  uploading: number
  onRemove: (index: number) => void
}) {
  return (
    <ul className="mb-1.5 flex flex-wrap items-center gap-1.5" data-testid="attachment-list">
      {uploading > 0 && (
        <li className="flex h-12 items-center">
          <span
            className="flex items-center gap-1.5 rounded-md border border-dashed border-line px-2 py-1 text-xs text-ink-faint"
            data-testid="attachment-uploading"
          >
            Attaching {uploading === 1 ? 'a file' : `${uploading} files`}…
          </span>
        </li>
      )}
      {attachments.map((a, i) => {
        const remove = (
          <button
            type="button"
            className="text-ink-faint transition-colors hover:text-ink"
            onClick={() => onRemove(i)}
            aria-label={`Remove attachment ${a.name}`}
          >
            <CloseIcon size={11} />
          </button>
        )
        return (
          <li key={`${a.path}-${i}`} className="flex h-12 items-center" data-testid="attachment-item">
            <AttachmentThumb
              att={a}
              thumbClassName="h-12 w-auto min-w-12 max-w-24 rounded-md border border-line object-cover"
              chip={
                <span
                  className="flex items-center gap-1.5 rounded-md border border-line bg-surface-raised px-2 py-1 text-xs text-ink-muted"
                  data-testid="attachment-chip"
                  title={a.name}
                >
                  <AttachmentLabel att={a} />
                  {remove}
                </span>
              }
              frame={(img) => (
                <span className="relative block" data-testid="attachment-thumb">
                  {img}
                  <span className="absolute right-0.5 top-0.5 flex h-4 w-4 items-center justify-center rounded-md bg-surface-floor/80">
                    {remove}
                  </span>
                </span>
              )}
            />
          </li>
        )
      })}
    </ul>
  )
})
