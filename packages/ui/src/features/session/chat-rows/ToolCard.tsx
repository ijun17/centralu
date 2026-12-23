import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { centraluCallOf } from '@cc/protocol/client'
import { useStore, type ChatItem } from '../../../store/store.js'
import { ChevronIcon } from '../../../components/icons.jsx'
import { growFrom } from '../../../components/grow.js'
import { FileLink } from '../Markdown.jsx'
import { titlePieces } from '../filePath.js'
import { CentraluCallDetail, CentraluCallHeader } from './CentraluCall.jsx'
import { CentraluCallBody } from './CentraluCallBody.jsx'
import { Badge } from '../../../components/Badge.jsx'

export function ToolCard({
  item,
  sessionId,
  projectRoot,
  projectId,
  hit,
  children,
}: {
  item: Extract<ChatItem, { kind: 'tool' }>
  sessionId: string
  projectRoot: string | null
  projectId: string | null
  hit: boolean
  children: ReactNode
}) {
  const [open, setOpen] = useState(hit)
  const [wasHit, setWasHit] = useState(hit)
  if (hit !== wasHit) {
    setWasHit(hit)
    if (hit) setOpen(true)
  }
  const read = useMemo(() => centraluCallOf(item), [item])
  const knownApp = useStore(
    (s) => !read?.app || !!item.centralu || s.externalApps.some((a) => a.appId === read.app),
  )
  const call = knownApp ? read : null
  const pieces = useMemo(
    () => titlePieces(item.title, item.paths, projectRoot),
    [item.title, item.paths, projectRoot],
  )
  const words = pieces.map((p, i) =>
    p.ref ? (
      <FileLink key={i} refInfo={p.ref} projectId={projectId} sessionId={sessionId}>
        {p.text}
      </FileLink>
    ) : (
      <span key={i}>{p.text}</span>
    ),
  )
  const output = (item.result ?? item.live ?? '').replace(/\s+$/, '')
  const showInput =
    !call && open && item.title !== item.tool && (item.title.includes('\n') || item.title.length > 60)
  const running = item.result === undefined && item.ok === undefined

  return (
    <div
      className={
        call
          ? `rounded-lg border bg-surface-hover/15 ${item.ok === false ? 'border-dashed border-ink-muted' : 'border-line-strong'}`
          : `rounded-lg border bg-surface-raised/40 ${item.ok === false ? 'border-dashed border-line-strong' : 'border-line'}`
      }
      data-testid="tool-card"
      data-call={item.callId}
      data-centralu-call={call ? (call.app ? 'app' : 'centralu') : undefined}
    >
      {call ? (
        <CentraluCallHeader
          item={item}
          call={call}
          sessionId={sessionId}
          open={open}
          onToggle={() => setOpen((o) => !o)}
        />
      ) : (
        <button
          className="flex w-full items-center gap-2.5 px-3 py-2 text-left"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          data-testid="tool-card-toggle"
        >
          <span className="readout max-w-48 min-w-0 truncate rounded-md bg-surface-hover/50 px-1.5 py-0.5 text-2xs text-ink-muted" title={item.tool}>
            {item.tool}
          </span>
          <span className="flex-1" />
          {running && <span className="size-1.5 shrink-0 rounded-full bg-ink-muted" aria-label="running" />}
          {item.ok === false && <span className="shrink-0 text-2xs text-ink-muted">failed</span>}
          <span className="shrink-0 text-ink-faint">
            <ChevronIcon open={open} />
          </span>
        </button>
      )}

      {call && open && <CentraluCallDetail item={item} call={call} />}

      {!call && open && item.title !== item.tool && !showInput && (
        <p className="readout break-words border-t border-line px-3 py-2 text-xs text-ink-muted" data-testid="tool-card-title">
          {words}
        </p>
      )}

      {showInput && (
        <div className="border-t border-line px-3 py-2" data-testid="tool-card-input">
          <Badge readout className="mb-1 block tracking-wide">
            Input
          </Badge>
          <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md bg-surface-hover/25 px-2.5 py-1.5 font-mono text-xs leading-body text-ink-muted">
            {item.tool === 'Bash' && <span className="select-none text-ink-faint">$ </span>}
            {words}
          </pre>
        </div>
      )}

      {call && open && item.result && item.result.trim() && (
        <div className="border-t border-line px-3 py-2" data-testid="tool-card-output">
          <CentraluCallBody result={item.result} open={open} onOpen={() => setOpen(true)} />
        </div>
      )}

      {!call && open && output && (
        <div className="border-t border-line px-2.5 py-1.5">
          {showInput && (
            <Badge readout className="mb-1 block px-0.5 tracking-wide">
              Output
            </Badge>
          )}
          <ToolOutput text={output} live={running} />
        </div>
      )}

      {children}
    </div>
  )
}

function ToolOutput({ text, live }: { text: string; live: boolean }) {
  const ref = useRef<HTMLPreElement>(null)
  const liveHeight = useRef<number | null>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    if (live) {
      liveHeight.current = el.clientHeight
      el.scrollTop = el.scrollHeight
    } else if (liveHeight.current !== null) {
      growFrom(el, liveHeight.current, 'bottom')
      liveHeight.current = null
    }
  }, [text, live])
  return (
    <pre
      ref={ref}
      className={`whitespace-pre-wrap break-words font-mono text-xs leading-body transition-colors ${live ? 'max-h-64 overflow-hidden text-ink-faint' : 'text-ink-muted'}`}
      data-testid={live ? 'tool-card-live' : 'tool-card-output'}
    >
      {text}
    </pre>
  )
}
