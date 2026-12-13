import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { backgroundCount } from '@cc/core'
import type { BackgroundTask } from '@cc/protocol/client'
import { useAnchoredPlacement } from '../../components/anchored.js'
import { useDismiss } from '../../components/useDismiss.js'
import { BackgroundIcon, StopIcon } from '../../components/icons.jsx'
import { IconButton } from '../../components/IconButton.jsx'
import { Tooltip } from '../../components/primitives.jsx'
import { useHeld, usePresence } from '../../components/presence.js'
import { useStore } from '../../store/store.js'

const KIND: Record<BackgroundTask['kind'], string> = {
  agent: 'agent',
  shell: 'shell',
  mcp: 'mcp',
  other: 'task',
}
const STATUS: Record<BackgroundTask['status'], string> = {
  running: 'running',
  completed: 'done',
  failed: 'failed',
  stopped: 'stopped',
}

export function listCount(tasks: readonly BackgroundTask[]): string {
  return `${backgroundCount(tasks)} running`
}

export function BackgroundTasksBadge({
  sessionId,
  tasks,
  renderSteps,
}: {
  sessionId: string
  tasks: readonly BackgroundTask[]
  renderSteps?: (callId: string) => ReactNode
}) {
  const [open, setOpen] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const running = backgroundCount(tasks) > 0
  const shownTasks = useHeld(running ? tasks : null) ?? tasks
  const count = backgroundCount(shownTasks)

  useDismiss({ open, onClose: () => setOpen(false), refs: [buttonRef, listRef], returnFocusTo: buttonRef })
  useEffect(() => {
    if (!running) setOpen(false)
  }, [running])

  const capsule = usePresence(running)
  const { shown: listShown, leaving } = usePresence(open)

  if (!capsule.shown) return null
  return (
    <span className={`${capsule.leaving ? 'cc-fade-out pointer-events-none' : 'cc-fade'} flex shrink-0 items-center`}>
      <Tooltip
        align="right"
        content={
          <span className="block">
            <span className="block text-ink">
              {`${count} background task${count === 1 ? '' : 's'} running`}
            </span>
            <span className="mt-1 block text-ink-faint">Open the list to follow or stop them</span>
          </span>
        }
      >
        <button
          ref={buttonRef}
          type="button"
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-label={`${count} background`}
          onClick={() => setOpen((o) => !o)}
          data-testid="background-badge"
          data-count={count}
          className={`flex h-6 shrink-0 items-center gap-1.5 rounded-full border border-line bg-surface-hover/30 px-2 text-ink transition-colors hover:bg-surface-hover/60 hover:text-ink ${open ? 'bg-surface-hover/60' : ''}`}
        >
          <BackgroundIcon />
          <span className="readout translate-y-px text-xs leading-none">{count}</span>
        </button>
      </Tooltip>
      {listShown &&
        createPortal(
          <BackgroundTaskList
            sessionId={sessionId}
            tasks={shownTasks}
            renderSteps={renderSteps}
            anchorRef={buttonRef}
            listRef={listRef}
            leaving={leaving}
          />,
          document.body,
        )}
    </span>
  )
}

function BackgroundTaskList({
  sessionId,
  tasks,
  renderSteps,
  anchorRef,
  listRef,
  leaving = false,
}: {
  sessionId: string
  tasks: readonly BackgroundTask[]
  renderSteps?: (callId: string) => ReactNode
  anchorRef: RefObject<HTMLElement | null>
  listRef: RefObject<HTMLDivElement | null>
  leaving?: boolean
}) {
  const clear = useStore((s) => s.clearBackgroundTasks)
  const hasEnded = tasks.some((t) => t.status !== 'running')
  const at = useAnchoredPlacement(anchorRef, listRef, true)
  return (
    <div
      ref={listRef}
      role="dialog"
      aria-label="Background tasks"
      data-testid="background-list"
      className={`fixed z-40 w-[420px] max-w-[calc(100vw/var(--text-zoom)_-_1rem)] overflow-y-auto rounded-lg border border-line bg-surface-side shadow-(--shadow-modal) ${leaving ? 'cc-drop-out pointer-events-none' : 'cc-drop'}`}
      style={{
        top: at?.top ?? 0,
        left: at?.left ?? 0,
        maxHeight: at ? `min(24rem, ${at.maxHeight}px)` : '24rem',
        visibility: at ? 'visible' : 'hidden',
      }}
    >
      <header className="flex items-baseline gap-2 border-b border-line px-4 py-2.5">
        <h2 className="text-sm font-medium text-ink">Background</h2>
        <span className="readout text-xs text-ink-faint">
          {listCount(tasks)}
        </span>
        {hasEnded && (
          <button
            type="button"
            className="ml-auto rounded-md px-1.5 py-0.5 text-xs text-ink-faint transition-colors hover:bg-surface-hover/50 hover:text-ink"
            onClick={() => void clear(sessionId)}
            data-testid="background-clear"
          >
            Clear ended
          </button>
        )}
      </header>
      <ul className="flex flex-col py-1">
        {tasks.map((t) => (
          <BackgroundTaskRow key={t.id} sessionId={sessionId} task={t} renderSteps={renderSteps} />
        ))}
      </ul>
    </div>
  )
}

function BackgroundTaskRow({
  sessionId,
  task,
  renderSteps,
}: {
  sessionId: string
  task: BackgroundTask
  renderSteps?: (callId: string) => ReactNode
}) {
  const stop = useStore((s) => s.stopBackgroundTask)
  const [stopping, setStopping] = useState(false)
  const running = task.status === 'running'
  const record = task.kind === 'agent' && task.parentCallId && renderSteps ? task.parentCallId : null
  const withTurn = !running
    ? null
    : task.stopsWithTurn === true
      ? 'stops with the turn'
      : task.stopsWithTurn === false
        ? 'survives Stop'
        : null
  return (
    <li
      className="px-4 py-2 transition-colors hover:bg-surface-hover/20"
      data-testid={`background-task-${task.id}`}
      data-status={task.status}
    >
      <div className="flex items-center gap-2.5">
        <span className="flex size-3 shrink-0 items-center justify-center" aria-hidden>
          {running ? (
            <span className="size-1.5 rounded-full bg-ink-signal" />
          ) : task.status === 'completed' ? (
            <span className="size-2 rounded-full border border-ink-faint" />
          ) : (
            <span className="size-2 rounded-full border border-dashed border-ink-muted" />
          )}
        </span>
        <span className="min-w-0 flex-1">
          <span
            className={`block truncate text-sm leading-snug ${running ? 'text-ink' : 'text-ink-muted'}`}
            title={task.description}
            data-testid={`background-title-${task.id}`}
          >
            {task.description}
          </span>
          <span className="readout mt-0.5 block truncate text-2xs text-ink-faint">
            {KIND[task.kind]} ·{' '}
            <span data-testid={`background-status-${task.id}`}>
              {task.ambient && running ? 'ambient' : STATUS[task.status]}
            </span>
            {withTurn && <span data-testid={`background-note-${task.id}`}> · {withTurn}</span>}
          </span>
        </span>
        {running && task.stoppable && (
          <IconButton
            label={stopping ? 'Stopping…' : 'Stop this task'}
            disabled={stopping}
            onClick={() => {
              setStopping(true)
              void stop(sessionId, task.id).finally(() => setStopping(false))
            }}
            testId={`background-stop-${task.id}`}
            align="right"
          >
            <StopIcon />
          </IconButton>
        )}
      </div>
      {!running && task.summary && task.summary !== task.description && (
        <p
          className="mt-1 line-clamp-2 pl-[22px] text-2xs leading-body text-ink-faint"
          data-testid={`background-note-${task.id}`}
        >
          {task.summary}
        </p>
      )}
      {record && (
        <div className="-mx-4 mt-1" data-testid={`background-steps-${task.id}`}>
          {renderSteps!(record)}
        </div>
      )}
    </li>
  )
}

export function backgroundNote(tasks: readonly BackgroundTask[]): { summary: string; running: string[] } | null {
  const n = backgroundCount(tasks)
  if (n === 0) return null
  return {
    summary: `${n} background task${n === 1 ? '' : 's'} running (keeps the session awake)`,
    running: tasks.filter((t) => t.status === 'running' && !t.ambient).map((t) => `· ${t.description}`),
  }
}
