import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { splitRunTogetherHeadings } from '@cc/core'
import { centraluCallOf, launchesSubagent } from '@cc/protocol/client'
import { messagesToChat, useStore, type ChatItem } from '../../../store/store.js'
import { ChevronIcon, FromArrowIcon, MarkIcon } from '../../../components/icons.jsx'
import { MarkLine } from '../../../components/MarkLine.jsx'
import { ZoomableImage } from '../ZoomableImage.jsx'
import { FileLink, Markdown } from '../Markdown.jsx'
import { titlePieces } from '../filePath.js'
import { formatCount, formatSaidAt } from '../../../app/format.js'
import { InlineViewSlot } from '../InlineView.jsx'
import { NoticeMark } from '../NoticeMark.jsx'
import { UserAttachment } from './attachments.jsx'
import { isRelayed, mineBubbleAttrs, mineBubbleLook } from './bubbleLook.js'
import { WorktreeProposalRow } from './delegation.jsx'
import { CentraluCallHeader } from './CentraluCall.jsx'
import { CentraluCallBody } from './CentraluCallBody.jsx'
import { Badge } from '../../../components/Badge.jsx'
import { Surface } from '../../../components/Surface.jsx'
import { EmptyState } from '../../../components/EmptyState.jsx'

export const ChatRow = memo(function ChatRow({
  item,
  projectRoot,
  projectId = null,
  sessionId,
  leaving = false,
  nested = false,
}: {
  item: ChatItem
  projectRoot: string | null
  projectId?: string | null
  sessionId: string
  leaving?: boolean
  nested?: boolean
}) {
  if (item.kind === 'user') {
    const relayed = isRelayed(item)
    return (
      <div className="flex flex-col items-end" data-testid="msg-user">
        {item.from && (
          <div className="pb-0.5 text-xs text-ink-muted" data-testid="msg-user-from">
            {item.from.name} <FromArrowIcon />
          </div>
        )}
        {item.fromApp && (
          <div className="pb-0.5 text-xs text-ink-muted" data-testid="msg-user-from-app">
            {item.fromApp.name} app <FromArrowIcon />
          </div>
        )}
        {item.fromScript && (
          <div className="pb-0.5 text-xs text-ink-muted" data-testid="msg-user-from-script">
            script {item.fromScript.credential} <FromArrowIcon />
          </div>
        )}
        {item.attachments && item.attachments.length > 0 && (
          <div className="flex max-w-[75%] flex-wrap justify-end gap-1.5 pb-0.5">
            {item.attachments.map((a, i) => (
              <UserAttachment key={`${a.path}-${i}`} att={a} />
            ))}
          </div>
        )}
        {(item.text || !item.attachments?.length) && (
          <div
            {...mineBubbleAttrs(relayed)}
            className={`max-w-[75%] whitespace-pre-wrap break-words ${mineBubbleLook(relayed)}`}
          >
            {item.text}
          </div>
        )}
        {item.at !== undefined && <SaidAt at={item.at} className="pr-2" />}
      </div>
    )
  }
  if (item.kind === 'assistant') {
    return (
      <div className="min-w-0" data-testid="msg-assistant">
        <Markdown text={item.text} projectRoot={projectRoot} projectId={projectId} sessionId={sessionId} linkSessionId={sessionId} />
      </div>
    )
  }
  if (item.kind === 'reasoning') {
    return (
      <div className="min-w-0" data-testid="msg-reasoning">
        <Markdown text={splitRunTogetherHeadings(item.text)} projectRoot={projectRoot} projectId={projectId} linkSessionId={sessionId} tone="muted" />
      </div>
    )
  }
  if (item.kind === 'approval') {
    if (!item.decision) return null
    return (
      <p className="readout text-xs text-ink-faint" data-testid="msg-approval-log">
        {item.decision === 'deny' ? 'Denied' : 'Allowed'} · {item.summary}
      </p>
    )
  }
  if (item.kind === 'mark') {
    if (item.notice) return <NoticeMark notice={item.notice} />
    return (
      <MarkLine
        icon={<MarkIcon kind={item.mark} />}
        failed={item.mark === 'failed'}
        data-mark={item.mark}
      >
        {item.text}
      </MarkLine>
    )
  }
  if (item.kind === 'image') {
    if (!item.data) return <ImageNote path={item.path} name={item.name} note={item.note} />
    return <ImageMessage mime={item.mime} data={item.data} path={item.path} name={item.name} />
  }
  if (/propose_worktree_session$/.test(item.tool)) return <WorktreeProposalRow item={item} />
  return (
    <>
      <ToolCard item={item} sessionId={sessionId} projectRoot={projectRoot} projectId={projectId} />
      {item.callId && !nested && (
        <InlineViewSlot sessionId={sessionId} callId={item.callId} leaving={leaving} />
      )}
    </>
  )
})

function ImageMessage({ mime, data, path, name }: { mime?: string; data: string; path?: string; name?: string }) {
  const [undrawable, setUndrawable] = useState(false)
  if (undrawable) return <ImageNote path={path} name={name} note="the window could not draw it" />
  return (
    <div className="min-w-0" data-testid="msg-image">
      <ZoomableImage
        src={`data:${mime};base64,${data}`}
        alt={path ?? 'agent image'}
        thumbClassName="max-h-80 max-w-full rounded-lg border border-line"
        onError={() => setUndrawable(true)}
        onLoad={(img) => {
          if (img.naturalWidth === 0 || img.naturalHeight === 0) setUndrawable(true)
        }}
      />
    </div>
  )
}

function ImageNote({ path, name: viewed, note }: { path?: string; name?: string; note?: string }) {
  const file = viewed ?? path
  const name = file?.split(/[\\/]/).filter(Boolean).pop()
  const reason = note ? ` (${note})` : ''
  return (
    <Surface className="cc-fade px-3 py-2 text-sm text-ink-faint" data-testid="msg-image-missing" title={file}>
      {name ? `Viewed an image: ${name} — could not be read${reason}` : `An image from the agent — could not be shown${reason}`}
    </Surface>
  )
}

function ToolCard({
  item,
  sessionId,
  projectRoot,
  projectId,
}: {
  item: Extract<ChatItem, { kind: 'tool' }>
  sessionId: string
  projectRoot: string | null
  projectId: string | null
}) {
  const [open, setOpen] = useState(false)
  const read = useMemo(() => centraluCallOf(item), [item])
  const knownApp = useStore(
    (s) => !read?.app || !!item.centralu || s.externalApps.some((a) => a.appId === read.app),
  )
  const call = knownApp ? read : null
  const pieces = useMemo(
    () => titlePieces(item.title, item.paths, projectRoot),
    [item.title, item.paths, projectRoot],
  )
  const linked = pieces.some((p) => p.ref)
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
      ) : linked ? (
        <div className="flex w-full items-center">
          <button
            className="flex min-w-0 shrink items-center py-2 pl-3 pr-2.5 text-left"
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
            data-testid="tool-card-toggle"
          >
            <span className="readout max-w-48 min-w-0 truncate rounded-md bg-surface-hover/50 px-1.5 py-0.5 text-2xs text-ink-muted" title={item.tool}>
              {item.tool}
            </span>
          </button>
          <span
            className="readout min-w-0 truncate py-2 text-xs text-ink-muted"
            data-testid="tool-card-title"
            title={item.title}
          >
            {pieces.map((p, i) =>
              p.ref ? (
                <FileLink key={i} refInfo={p.ref} projectId={projectId} sessionId={sessionId}>
                  {p.text}
                </FileLink>
              ) : (
                <span key={i}>{p.text}</span>
              ),
            )}
          </span>
          <div
            className="flex min-h-[2rem] flex-1 shrink-0 items-center justify-end gap-2.5 self-stretch px-3"
            onClick={() => setOpen((o) => !o)}
            aria-hidden
          >
            {running && <span className="size-1.5 shrink-0 rounded-full bg-ink-muted" />}
            {item.ok === false && <span className="text-2xs text-ink-muted">failed</span>}
            <span className="shrink-0 text-ink-faint">
              <ChevronIcon open={open} />
            </span>
          </div>
        </div>
      ) : (
        <button
          className="flex w-full items-center gap-2.5 px-3 py-2 text-left"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          data-testid="tool-card-toggle"
          title={item.title}
        >
          <span className="readout max-w-48 min-w-0 truncate rounded-md bg-surface-hover/50 px-1.5 py-0.5 text-2xs text-ink-muted" title={item.tool}>
            {item.tool}
          </span>
          <span className="readout min-w-0 flex-1 truncate text-xs text-ink-muted">
            {item.title === item.tool ? '' : item.title}
          </span>
          {running && <span className="size-1.5 shrink-0 rounded-full bg-ink-muted" aria-label="running" />}
          {item.ok === false && <span className="shrink-0 text-2xs text-ink-muted">failed</span>}
          <span className="shrink-0 text-ink-faint">
            <ChevronIcon open={open} />
          </span>
        </button>
      )}

      {showInput && (
        <div className="border-t border-line px-3 py-2" data-testid="tool-card-input">
          <Badge readout className="mb-1 block tracking-wide">
            Input
          </Badge>
          <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md bg-surface-hover/25 px-2.5 py-1.5 font-mono text-xs leading-body text-ink-muted">
            {item.tool === 'Bash' && <span className="select-none text-ink-faint">$ </span>}
            {item.title}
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

      {launchesSubagent(item.tool) && item.callId && (
        <SubagentSteps
          sessionId={sessionId}
          callId={item.callId}
          projectRoot={projectRoot}
          projectId={projectId}
        />
      )}
    </div>
  )
}

function growFrom(el: HTMLElement, height: number): void {
  if (el.scrollHeight <= height) return
  el.style.maxHeight = `${height}px`
  el.classList.add('cc-grow')
  el.scrollTop = el.scrollHeight
  void el.offsetHeight
  el.style.maxHeight = `${el.scrollHeight}px`
  const settle = (e?: TransitionEvent) => {
    if (e && e.propertyName !== 'max-height') return
    el.classList.remove('cc-grow')
    el.style.maxHeight = ''
    el.removeEventListener('transitionend', settle)
    el.removeEventListener('transitioncancel', settle)
  }
  if (el.getAnimations().length === 0) return settle()
  el.addEventListener('transitionend', settle)
  el.addEventListener('transitioncancel', settle)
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
      growFrom(el, liveHeight.current)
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

export function SubagentSteps({
  sessionId,
  callId,
  projectRoot,
  projectId,
}: {
  sessionId: string
  callId: string
  projectRoot: string | null
  projectId: string | null
}) {
  const steps = useStore((s) => s.subagentSteps[sessionId]?.[callId])
  const toggle = useStore((s) => s.toggleSubagentSteps)
  const loadMore = useStore((s) => s.loadMoreSubagentSteps)
  const rows = steps?.rows
  const items = useMemo(() => (rows ? messagesToChat(rows) : []), [rows])
  const open = !!steps?.open

  return (
    <div className="border-t border-line" data-testid="subagent-steps">
      <button
        className="flex w-full items-center gap-2 px-2.5 py-1 text-left"
        onClick={() => toggle(sessionId, callId)}
        aria-expanded={open}
        data-testid="subagent-steps-toggle"
      >
        <span className="shrink-0 text-ink-faint">
          <ChevronIcon open={open} />
        </span>
        <span className="readout text-xs text-ink-faint">Subagent&apos;s steps</span>
      </button>
      {open && (
        <div
          className="flex flex-col gap-2 border-t border-line px-2.5 py-2"
          data-testid="subagent-steps-list"
        >
          {items.map((it) => (
            <ChatRow
              key={it.seq}
              item={it}
              projectRoot={projectRoot}
              projectId={projectId}
              sessionId={sessionId}
              nested
            />
          ))}
          {steps?.loading && <p className="readout text-xs text-ink-faint">Loading the steps…</p>}
          {steps?.error && (
            <p className="text-xs text-ink" data-testid="subagent-steps-error">
              Could not load the steps — {steps.error}{' '}
              <button
                className="readout text-ink-faint underline hover:text-ink"
                onClick={() => void loadMore(sessionId, callId)}
              >
                Try again
              </button>
            </p>
          )}
          {steps && !steps.loading && !steps.error && !!steps.trashed && (
            <p className="text-xs text-ink-faint" data-testid="subagent-steps-trashed">
              {trashedLine(steps.trashed, items.length > 0)}
            </p>
          )}
          {steps && !steps.loading && !steps.error && !steps.trashed && items.length === 0 && (
            <EmptyState testId="subagent-steps-empty">
              No steps are kept for this agent: it ran before Centralu kept them, or its steps were deleted from the
              session archive.
            </EmptyState>
          )}
          {steps?.more && !steps.loading && (
            <button
              className="readout self-start text-2xs text-ink-faint transition-colors hover:text-ink"
              onClick={() => void loadMore(sessionId, callId)}
              data-testid="subagent-steps-more"
            >
              Show more steps
            </button>
          )}
        </div>
      )}
    </div>
  )
}

function trashedLine(trashed: number, more: boolean): string {
  const one = trashed === 1
  const what = more ? `${formatCount(trashed)} earlier ${one ? 'step was' : 'steps were'}` : one ? 'The step was' : 'The steps were'
  return `${what} archived. Settings → Archive restores ${one ? 'it' : 'them'}.`
}

export function SaidAt({ at, className = '' }: { at: number; className?: string }) {
  return (
    <div className={`pt-1 text-2xs text-ink-faint ${className}`} data-testid="said-at">
      {formatSaidAt(at)}
    </div>
  )
}
