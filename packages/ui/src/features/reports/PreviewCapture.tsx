import { useEffect, useRef, useState } from 'react'
import { usePlatform } from '../../app/PlatformProvider.jsx'
import { activeTheme } from '../miniapp-frame/hostStyles.js'
import { reportPostOf, reportPreviews, shotKey, useNextCapture } from './previews.js'

export const REPORT_FRAME_SANDBOX = 'allow-scripts allow-same-origin'

const CAPTURE_MS = 8000

export function PreviewCapture() {
  const platform = usePlatform()
  const shot = useNextCapture()
  const frame = useRef<HTMLIFrameElement>(null)
  const [url, setUrl] = useState<string | null>(null)

  useEffect(() => {
    if (!shot) return
    let live = true
    setUrl(null)
    const finish = () => {
      live = false
      reportPreviews.done(shot)
    }
    const timer = setTimeout(finish, CAPTURE_MS)
    const heard = (e: MessageEvent) => {
      const post = live && e.source === frame.current?.contentWindow ? reportPostOf(e.data) : null
      if (post?.kind !== 'preview') return
      clearTimeout(timer)
      if (post.png === null) return finish()
      live = false
      void platform.reports.savePreview({ id: shot.id, modifiedAt: shot.modifiedAt, png: post.png, machine: shot.machine }).catch(() => {})
      reportPreviews.put(shot, post.png)
    }
    window.addEventListener('message', heard)
    platform.reports.frame({ id: shot.id, hostOrigin: window.location.origin, capture: true, machine: shot.machine, modifiedAt: shot.modifiedAt, mode: activeTheme() }).then(
      (f) => (live && f.url ? setUrl(f.url) : finish()),
      finish,
    )
    return () => {
      live = false
      clearTimeout(timer)
      window.removeEventListener('message', heard)
    }
  }, [platform, shot])

  if (!shot || !url) return null
  return (
    <iframe
      key={shotKey(shot)}
      ref={frame}
      inert
      src={url}
      title="Report preview"
      aria-hidden
      tabIndex={-1}
      sandbox={REPORT_FRAME_SANDBOX}
      className="pointer-events-none fixed left-0 top-0 -z-10 border-0 opacity-0"
      style={{ width: 1280, height: 800 }}
      data-testid="report-capture"
    />
  )
}
