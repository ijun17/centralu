import { errorMessage } from '@cc/protocol/client'
import { pathText } from '../../app/format.js'
import { useStore } from '../../store/store.js'
import { readReplyImage, replyImageKey } from './localImages.js'
import { HeldImage, whyMissing } from './HeldImage.jsx'
import { Surface } from '../../components/Surface.jsx'

export function ReplyImage({ path, alt, sessionId }: { path: string; alt: string; sessionId: string }) {
  return (
    <HeldImage
      imageKey={replyImageKey(sessionId, path)}
      read={(platform) => readReplyImage(platform, sessionId, path)}
      sessionId={sessionId}
      alt={alt || path}
      look="max-h-80 max-w-full rounded-lg border border-line"
      maxRem={20}
      frame={(img) => (
        <span className="my-1 block min-w-0" data-testid="reply-image" data-path={path}>
          {img}
        </span>
      )}
      missing={(why) => (
        <ImageNotShown
          alt={alt}
          path={path}
          reason={why.reason}
          message={whyMissing(why)}
          file={why.file}
          sessionId={sessionId}
        />
      )}
    />
  )
}

function ImageNotShown({
  alt,
  path,
  reason,
  message,
  file,
  sessionId,
}: {
  alt: string
  path: string
  reason: string
  message: string
  file: string | undefined
  sessionId: string
}) {
  const platform = useStore((s) => s.platform)
  const setToast = useStore((s) => s.setToast)
  const remote = useStore((s) => !!s.sessions[sessionId]?.machine)
  const reveal = file && !remote && platform ? file : null
  return (
    <Surface
      as="span"
      className="my-1 block max-w-full px-3 py-2 text-sm text-ink-faint"
      data-testid="reply-image-refused"
      data-reason={reason}
    >
      <span className="block text-ink-muted">{alt ? `Image not shown: ${pathText(alt)}` : 'Image not shown'}</span>
      <span className="font-mono block truncate text-xs" title={path} data-testid="reply-image-path">
        {pathText(path)}
      </span>
      {message && (
        <span className="block text-xs" data-testid="reply-image-reason">
          {message}
        </span>
      )}
      {reveal && platform && (
        <button
          type="button"
          className="mt-1 text-xs text-ink-faint underline underline-offset-2 hover:text-ink"
          data-testid="reply-image-reveal"
          onClick={() => {
            platform.desktopFiles.revealMessageImage(reveal).then(
              (res) => {
                if (!res.supported) setToast(res.reason ?? 'Showing files is not available here')
              },
              (e: unknown) => setToast(`Could not show ${reveal}: ${errorMessage(e)}`),
            )
          }}
        >
          Reveal in {platform.capabilities.fileManagerName}
        </button>
      )}
    </Surface>
  )
}
