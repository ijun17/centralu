import { useMemo } from 'react'
import { centraluCallLabel, centraluCallTitle, type ToolSummary } from '@cc/protocol/client'
import { useStore, type ChatItem } from '../../../store/store.js'
import { Pill } from '../../../components/Pill.jsx'
import { AppIcon, CentraluMarkIcon, ChevronIcon } from '../../../components/icons.jsx'

type ToolItem = Extract<ChatItem, { kind: 'tool' }>

/**
 * The session a Centralu call names (#730): the one in its arguments (`sessionId`, whole or its short id), else, for a
 * start, the `(short id)` its answer names first (`Started "name" (9b3e10f2)`). Any other answer may name many (a find's
 * list): its first id is an arbitrary session, so only the one its arguments name is linked. Only a session the window
 * has, named by one id alone (a deleted one gets no link), never the one it is in. The answer is read once per answer.
 */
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

/**
 * Why a failed call failed, in the host's own words: the first sentence of its answer, cut short. The rest of the answer
 * is in the card once opened (#1544: the row said only that the call failed).
 */
function failureReason(result: string | undefined): string | null {
  const first = result?.trim().split('\n')[0]?.trim()
  if (!first) return null
  const sentence = first.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? first
  return sentence.length > 160 ? `${sentence.slice(0, 159)}…` : sentence
}

/**
 * The title row of a call to Centralu's own tools (#730): the Centralu mark (an app's window icon and name for an app's
 * tool) and what the call did in words, where an ordinary card shows the raw tool name; the argument the call is
 * followed by; and the way to the session it names. The person most wants to follow these calls: they are where an
 * agent reaches other sessions, projects, machines or apps. The rest of the card (output, folding) is the ordinary
 * card's.
 */
export function CentraluCallHeader({
  item,
  call,
  sessionId,
  open,
  onToggle,
}: {
  item: ToolItem
  /** The session this card is in: a call naming it gets no link to where the person already is */
  sessionId: string
  call: NonNullable<ToolSummary['centralu']>
  open: boolean
  onToggle: () => void
}) {
  const appName = useStore((s) => (call.app ? (s.externalApps.find((a) => a.appId === call.app)?.name ?? undefined) : undefined))
  const named = useNamedSession(item, call, sessionId)
  const label = centraluCallLabel(call, appName)
  const title = centraluCallTitle(item, call)
  const focus = useStore((s) => s.focusSession)
  const running = item.result === undefined && item.ok === undefined
  const reason = item.ok === false ? failureReason(item.result) : null
  return (
    /*
     * One row, never wrapped: the chevron stays at the right end however long the words or the session's name are
     * (owner, 2026-11-06); inside the words, the Failed capsule may still drop under a long label. What gives way is the long part: the words and the chip's name are cut with an ellipsis, the
     * chip taking at most 30% of the row so the words keep their room in a narrow card (#1544), and the whole text stays
     * in the tooltip (`title`).
     */
    <div className="flex w-full items-center gap-2 py-2 pl-2.5 pr-2">
      <button
        className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
        onClick={onToggle}
        aria-expanded={open}
        data-testid="tool-card-toggle"
      >
        {/* The mark on its own small tile: Centralu's, or the app's window for an app's tool */}
        <span
          className="flex size-6 shrink-0 items-center justify-center rounded-md bg-surface-hover/60 text-ink"
          data-testid="centralu-call-mark"
          data-mark={call.app ? 'app' : 'centralu'}
        >
          {call.app ? <AppIcon size={13} /> : <CentraluMarkIcon size={13} />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-baseline gap-x-1.5">
            {/* A project's name is the person's own and may be long, and a narrow card has little room: the words are cut with an ellipsis before the mark and the chevron give way */}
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
          {title && (
            <span className="mt-0.5 block truncate text-xs text-ink-muted" title={title} data-testid="tool-card-title">
              {title}
            </span>
          )}
          {reason && (
            <span className="mt-0.5 line-clamp-2 block text-xs text-ink-muted" data-testid="centralu-call-reason">
              {reason}
            </span>
          )}
        </span>
      </button>
      {named && (
        /* The session it reached, as a chip that opens it: where the person most wants to go from here */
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
