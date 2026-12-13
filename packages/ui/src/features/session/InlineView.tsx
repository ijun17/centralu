import { useCallback, useEffect, useRef } from 'react'
import { registerInlineFrame, useStore, type InlineView as InlineViewState } from '../../store/store.js'
import { useExternalApp } from '../../store/app-catalog.js'
import { AppFrame, type AppFrameHandle } from '../app-frame/AppFrame.jsx'
import { useMessageAsk } from '../pinned-app/useMessageAsk.js'
import { UpdatedCue } from '../pinned-app/UpdatedCue.jsx'
import { AppIcon } from '../../components/icons.jsx'
import { Button } from '../../components/Button.jsx'

export function InlineViewSlot({ sessionId, callId, leaving = false }: { sessionId: string; callId: string; leaving?: boolean }) {
  const view = useStore((s) => s.inlineViews[sessionId]?.[callId])
  if (!view) return null
  return <InlineViewBody key={`${sessionId}:${callId}`} sessionId={sessionId} view={view} leaving={leaving} />
}

function InlineViewBody({ sessionId, view, leaving }: { sessionId: string; view: InlineViewState; leaving: boolean }) {
  const machine = useStore((s) => (view.projectId === null ? (s.sessions[sessionId]?.machine ?? null) : null))
  const app = useExternalApp(view.projectId, view.appId, machine)
  const pinnable = !!app?.info.home
  const title = app?.title ?? view.appId
  const frame = useRef<AppFrameHandle>(null)
  const close = useStore((s) => s.closeInlineView)
  const reopen = useStore((s) => s.reopenInlineView)
  const openApp = useStore((s) => s.openApp)
  const sendViewMessage = useStore((s) => s.sendViewMessage)
  const reload = useStore((s) => s.reloadInlineView)
  const callId = view.callId

  const showFrame = (view.state === 'live' || view.state === 'closing') && view.instanceId !== null
  useEffect(() => {
    if (!showFrame) return
    return registerInlineFrame(sessionId, callId, {
      teardown: () => frame.current?.teardown() ?? Promise.resolve('not-connected'),
    })
  }, [showFrame, sessionId, callId])

  useEffect(() => {
    if (leaving && view.state === 'live' && showFrame) void close(sessionId, callId, 'Closed when it scrolled out of view')
  }, [leaving, view.state, showFrame, close, sessionId, callId])

  const onFailed = useCallback(
    (message: string) => void close(sessionId, callId, `This view could not be shown: ${message}`),
    [close, sessionId, callId],
  )

  const { ask, onMessage, take, settle: settleAsk } = useMessageAsk()
  const answer = async (send: boolean) => {
    const a = take()
    if (!a) return
    if (!send || !view.instanceId) return a.resolve(false)
    a.resolve(await sendViewMessage(sessionId, view.instanceId, a.text))
  }
  useEffect(() => {
    if (view.state !== 'live') settleAsk(false)
  }, [view.state, settleAsk])

  return (
    <div
      className="mt-1.5 rounded-md border border-line bg-surface-raised/60"
      data-testid="inline-view"
      data-call={view.callId}
      data-state={view.state}
    >
      <div className="flex items-center gap-2 px-2.5 py-1 text-xs">
        <span className="shrink-0 text-ink-faint">
          <AppIcon size={12} />
        </span>
        <span className="truncate text-ink-muted" data-testid="inline-view-title">
          {title}
        </span>
        {view.state === 'live' && view.updatedAt && <UpdatedCue key={view.updatedAt} at={view.updatedAt} testId="inline-view-updated" />}
        {view.state === 'live' && view.stale && (
          <button
            type="button"
            className="shrink-0 rounded-md px-1.5 py-0.5 text-ink-muted transition-colors hover:bg-surface-hover/60 hover:text-ink"
            onClick={() => void reload(sessionId, callId)}
            title="The app now runs new code. It changed several times in a row, so this view was not reopened on its own"
            data-testid="inline-view-stale"
          >
            Changed · Reload
          </button>
        )}
        {pinnable && !view.rejected && (
          <button
            type="button"
            className="ml-auto shrink-0 rounded-md px-1.5 py-0.5 text-ink-faint transition-colors hover:bg-surface-hover/60 hover:text-ink"
            onClick={() => openApp(view.projectId, view.appId, { machine })}
            title={`Open ${title} in its own view, beside your sessions`}
            data-testid="inline-view-pin"
          >
            Pin
          </button>
        )}
      </div>
      <div className="px-2 pb-2">
        {showFrame ? (
          <AppFrame
            ref={frame}
            key={view.instanceId}
            appId={view.appId}
            projectId={view.projectId}
            machine={machine}
            instanceId={view.instanceId!}
            toolInput={view.toolInput}
            toolResult={view.toolResult}
            toolCancelled={view.toolResult === undefined ? view.cancelled : undefined}
            onMessage={onMessage}
            onFailed={onFailed}
          />
        ) : (
          <Placeholder
            view={view}
            title={title}
            canOpen={pinnable}
            onOpen={() => openApp(view.projectId, view.appId, { machine })}
            onReopen={() => void reopen(sessionId, callId)}
          />
        )}
        {ask && (
          <div className="mt-1.5 rounded-md border border-line bg-surface-side px-3 py-2 text-sm" role="dialog" data-testid="inline-view-ask">
            <p className="text-ink">{title} wants to send this to this conversation:</p>
            <pre
              className="mt-1.5 max-h-40 overflow-y-auto whitespace-pre-wrap break-words rounded-md border border-line bg-surface-floor px-2.5 py-2 font-sans text-sm text-ink-muted"
              data-testid="inline-view-ask-text"
            >
              {ask.text}
            </pre>
            {ask.dropped > 0 && (
              <p className="mt-1 text-xs text-ink-faint">
                {ask.dropped} non-text part{ask.dropped > 1 ? 's' : ''} will not be sent.
              </p>
            )}
            <p className="mt-1.5 text-xs text-ink-faint">The agent will see it as the app&apos;s message, not as yours.</p>
            <div className="mt-2 flex justify-end gap-2">
              <button
                type="button"
                className="rounded-md px-2 py-1 text-ink-faint transition-colors hover:text-ink"
                onClick={() => void answer(false)}
                data-testid="inline-view-ask-cancel"
              >
                Cancel
              </button>
              <Button variant="primary" onRaised size="md" onClick={() => void answer(true)} data-testid="inline-view-ask-send">
                Send
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

function Placeholder({
  view,
  title,
  canOpen,
  onOpen,
  onReopen,
}: {
  view: InlineViewState
  title: string
  canOpen: boolean
  onOpen: () => void
  onReopen: () => void
}) {
  if (view.rejected) {
    return (
      <p className="px-1 py-1 text-sm text-ink-muted" role="note" data-testid="inline-view-rejected">
        This view was not shown: <span className="text-ink-faint">{view.rejected}</span>
      </p>
    )
  }
  return (
    <div className="flex items-center gap-3 rounded-md border border-dashed border-line px-3 py-2 text-sm" data-testid="inline-view-placeholder">
      <p className="min-w-0 flex-1 text-ink-muted">
        {title}&apos;s view is closed
        {view.reason && <span className="text-ink-faint" data-testid="inline-view-reason"> · {view.reason}</span>}
      </p>
      {view.kept && (
        <Button
          variant="primary"
          onRaised
          size="md"
          className="shrink-0"
          onClick={onReopen}
          title="Show this call's view again, with the same input and result. The tool is not called again."
          data-testid="inline-view-reopen"
        >
          Reopen
        </Button>
      )}
      {canOpen && (
        <button
          type="button"
          className="shrink-0 rounded-md px-2 py-0.5 text-ink-faint transition-colors hover:bg-surface-hover/60 hover:text-ink"
          onClick={onOpen}
          data-testid="inline-view-open-app"
        >
          Open app
        </button>
      )}
    </div>
  )
}
