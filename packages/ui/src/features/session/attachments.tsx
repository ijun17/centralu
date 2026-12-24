import { memo } from 'react'
import type { ReactNode } from 'react'
import type { ChatAttachment, DraftSecret } from '../../store/store.js'
import { CloseIcon } from '../../components/icons.jsx'
import { attachmentKey, readRowImage, type ImageAnswer } from '../../store/images.js'
import { HeldImage, whyMissing } from './HeldImage.jsx'
import { SecretMark } from './SecretMark.jsx'
import { IconButton } from '../../components/IconButton.jsx'

type StoredAt = { sessionId: string; seq: number }

function AttachmentThumb({
  att,
  stored,
  look,
  maxRem,
  chip,
  frame,
}: {
  att: ChatAttachment
  stored?: StoredAt
  look: string
  maxRem?: number
  chip: (failure?: string) => ReactNode
  frame: (img: ReactNode) => ReactNode
}) {
  const { data, mime = '' } = att
  if (att.kind !== 'image' || !(data || (att.readable && stored))) return chip()
  const key = attachmentKey(att.path)
  return (
    <HeldImage
      imageKey={key}
      read={async (platform): Promise<ImageAnswer> =>
        data || !stored ? { ok: true, mime, data: data ?? '' } : readRowImage(platform, stored.sessionId, stored.seq, key)
      }
      sessionId={stored?.sessionId}
      alt={att.name}
      look={look}
      maxRem={maxRem}
      frame={frame}
      missing={(why) => chip(why.reason === 'failed' ? whyMissing(why) : undefined)}
    />
  )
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

export function UserAttachment({ att, stored }: { att: ChatAttachment; stored?: StoredAt }) {
  return (
    <AttachmentThumb
      att={att}
      stored={stored}
      look="max-h-48 max-w-full rounded-lg border border-line-strong"
      maxRem={12}
      chip={(failure) => (
        <span
          className="flex items-center gap-1.5 rounded-md border border-line bg-surface-raised px-2 py-1 text-xs text-ink-muted"
          data-testid="msg-user-attachment"
          title={att.name}
        >
          <AttachmentLabel att={att} />
          {failure && <span className="min-w-0 text-ink-faint">{failure}</span>}
        </span>
      )}
      frame={(img) => <span data-testid="msg-user-attachment">{img}</span>}
    />
  )
}

export type DraftSecrets = { held: readonly DraftSecret[]; remove: (name: string) => void }

const NO_SECRETS: DraftSecrets = { held: [], remove: () => {} }

export const AttachmentStrip = memo(function AttachmentStrip({
  attachments,
  uploading,
  onRemove,
  secrets = NO_SECRETS,
}: {
  attachments: ChatAttachment[]
  uploading: number
  onRemove: (index: number) => void
  secrets?: DraftSecrets
}) {
  if (attachments.length === 0 && uploading === 0 && secrets.held.length === 0) return null
  return (
    <ul className="flex flex-wrap items-center gap-1.5 px-3.5 pt-2.5" data-testid="attachment-list">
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
      {secrets.held.map(({ name }) => (
        <li key={name} className="flex h-12 items-center">
          <SecretMark name={name} onRemove={() => secrets.remove(name)} />
        </li>
      ))}
      {attachments.map((a, i) => {
        const remove = (
          <IconButton label={`Remove attachment ${a.name}`} onClick={() => onRemove(i)} placement="top">
            <CloseIcon size={11} />
          </IconButton>
        )
        return (
          <li key={`${a.path}-${i}`} className="flex h-12 items-center" data-testid="attachment-item">
            <AttachmentThumb
              att={a}
              look="h-12 w-auto min-w-12 max-w-24 rounded-md border border-line object-cover"
              chip={() => (
                <span
                  className="flex items-center gap-1.5 rounded-md border border-line bg-surface-raised px-2 py-1 text-xs text-ink-muted"
                  data-testid="attachment-chip"
                  title={a.name}
                >
                  <AttachmentLabel att={a} />
                  {remove}
                </span>
              )}
              frame={(img) => (
                <span className="relative block" data-testid="attachment-thumb">
                  {img}
                  <span className="absolute right-0 top-0 rounded-md bg-surface-floor/80">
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
