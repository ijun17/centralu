import { useMemo } from 'react'
import { centraluCallTitle, type ToolSummary } from '@cc/protocol/client'
import { useStore, type ChatItem } from '../../../store/store.js'
import { Pill } from '../../../components/Pill.jsx'
import { AddonIcon } from '../../../components/AddonIcon.jsx'
import { CentraluMarkIcon, ChevronIcon } from '../../../components/icons.jsx'
import { callName } from './callName.js'

type ToolItem = Extract<ChatItem, { kind: 'tool' }>

function useNamedSession(item: ToolItem, call: NonNullable<ToolSummary['centralu']>, selfId: string) {
  const fromAnswer = useMemo(() => (/^Started "/.test(item.result ?? '') ? (item.result?.match(/\(([0-9a-f]{8})\)/)?.[1] ?? null) : null), [item.result])
  return useStore((s) => {
    for (const x of [call.sessionId, fromAnswer]) {
      if (!x) continue
      const ids = s.sessions[x] ? [x] : x.length >= 8 ? Object.keys(s.sessions).filter((id) => id.startsWith(x)) : []
      const [only] = ids
      if (only && ids.length === 1 && only !== selfId) return s.sessions[only]
    }
    return undefined
  })
}

function failureReason(result: string | undefined): string | null {
  const first = result?.trim().split('\n')[0]?.trim()
  if (!first) return null
  const sentence = first.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? first
  return sentence.length > 160 ? `${sentence.slice(0, 159)}…` : sentence
}

export function CentraluCallDetail({ item, call }: { item: ToolItem; call: NonNullable<ToolSummary['centralu']> }) {
  const title = centraluCallTitle(item, call)
  const reason = item.ok === false ? failureReason(item.result) : null
  if (!title && !reason) return null
  return (
    <div className="border-t border-line px-3 py-2 text-xs text-ink-muted">
      {title && (
        <p className="break-words" data-testid="tool-card-title">
          {title}
        </p>
      )}
      {reason && (
        <p className="mt-0.5 break-words" data-testid="centralu-call-reason">
          {reason}
        </p>
      )}
    </div>
  )
}

export function CentraluCallHeader({
  item,
  call,
  sessionId,
  open,
  onToggle,
}: {
  item: ToolItem
  sessionId: string
  call: NonNullable<ToolSummary['centralu']>
  open: boolean
  onToggle: () => void
}) {
  const addon = useStore((s) => (call.app ? s.externalApps.find((a) => a.appId === call.app) : undefined))
  const named = useNamedSession(item, call, sessionId)
  const label = useStore((s) => callName(item, s.externalApps))
  const focus = useStore((s) => s.focusSession)
  const running = item.result === undefined && item.ok === undefined
  return (
    <div className="flex w-full items-center gap-2 py-2 pl-2.5 pr-2">
      <button
        className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
        onClick={onToggle}
        aria-expanded={open}
        data-testid="tool-card-toggle"
      >
        <span
          className="flex size-6 shrink-0 items-center justify-center rounded-md bg-surface-hover/60 text-ink"
          data-testid="centralu-call-mark"
          data-mark={call.app ? 'app' : 'centralu'}
        >
          {call.app ? <AddonIcon addon={addon} /> : <CentraluMarkIcon size={13} />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-baseline gap-x-1.5">
            <span
              className="max-w-full min-w-0 truncate text-sm font-medium text-ink"
              title={label}
              data-testid="centralu-call-label"
            >
              {label}
            </span>
            {running && <span className="readout shrink-0 text-2xs text-ink-faint" data-testid="centralu-call-running">running…</span>}
            {item.ok === false && (
              <Pill edge="quiet" size="label" tone="muted" data-testid="centralu-call-failed">
                Failed
              </Pill>
            )}
          </span>
        </span>
      </button>
      {named && (
        <button
          type="button"
          className="flex h-6 max-w-[30%] min-w-0 shrink items-center gap-1 rounded-full border border-line bg-surface-hover/30 px-2.5 text-xs text-ink-muted transition-colors hover:border-line-strong hover:text-ink"
          onClick={() => focus(named.id)}
          data-testid="centralu-call-open"
          title={`Open ${named.name}`}
        >
          <span className="truncate">{named.name}</span>
          <span aria-hidden>→</span>
        </button>
      )}
      <button
        type="button"
        className="ml-auto shrink-0 rounded-md p-1 text-ink-faint transition-colors hover:text-ink"
        onClick={onToggle}
        aria-label={open ? 'Hide the answer' : 'Show the answer'}
        tabIndex={-1}
      >
        <ChevronIcon open={open} />
      </button>
    </div>
  )
}
