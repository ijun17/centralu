import { memo } from 'react'
import { contextShare } from '@cc/protocol/client'
import { formatCount } from '../../app/format.js'
import { useStore } from '../../store/store.js'
import { SessionSettings } from './SessionSettings.jsx'

const WARN_BEFORE_COMPACT = 10

export const ComposerFooter = memo(function ComposerFooter({
  sessionId,
  onMenuOpenChange,
}: {
  sessionId: string
  onMenuOpenChange?: (open: boolean) => void
}) {
  const session = useStore((s) => s.sessions[sessionId])
  if (!session) return null
  const share = contextShare(session.context)
  const ctxPct = share ? Math.round(share.fraction * 100) : null
  const compactPct = share?.compactAt?.fraction != null ? Math.round(share.compactAt.fraction * 100) : null
  const estimated = session.context?.exactness === 'estimate'
  const warn = ctxPct !== null && ctxPct >= (compactPct !== null ? Math.max(1, compactPct - WARN_BEFORE_COMPACT) : 80)
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1.5">
      <SessionSettings
        sessionId={session.id}
        tool={session.tool}
        model={session.model}
        effort={session.effort}
        verbosity={session.verbosity}
        serviceTier={session.serviceTier}
        preset={session.permissionPreset}
        live={session.live}
        onOpenChange={onMenuOpenChange}
      />
      {session.worktree && (
        <span
          className="readout min-w-0 shrink-[9999] truncate text-2xs text-ink-faint"
          title={`Runs in a git worktree: ${session.worktree.path}`}
          data-testid="worktree-badge"
        >
          ⑂ {session.worktree.branch}
        </span>
      )}
      <span
        className={`ml-auto flex shrink-0 flex-col items-stretch gap-[1.5px] text-xs tabular-nums ${
          ctxPct === null ? 'text-ink-faint/50' : warn ? 'text-ink' : 'text-ink-faint'
        }`}
        data-testid="context-gauge"
        title={
          session.context
            ? `Context ${formatCount(session.context.used)} / ${formatCount(session.context.window)} tokens${
                estimated ? ' (estimated until the next turn ends)' : ''
              }${
                share?.capped
                  ? " — the model's full window is not known yet, so this is the share of a smaller window the tool reported: the real share is at most this"
                  : ''
              }${
                share?.compactAt
                  ? ` · compacts at ${formatCount(share.compactAt.tokens)} tokens${compactPct !== null ? ` (${compactPct}%)` : ''}`
                  : ''
              }`
            : 'Context unknown — this session has never reported one'
        }
      >
        <span className="leading-none">
          <span className="@max-[15rem]:hidden">Context </span>
          {ctxPct === null ? '—' : `${share?.capped ? '≤' : ''}${ctxPct}%`}
        </span>
        <span className="block h-1" aria-hidden>
          <span className="block h-full overflow-hidden rounded-full bg-line">
            {ctxPct !== null && (
              <span
                className={`block h-full rounded-full ${warn ? 'bg-ink' : 'bg-ink-faint'}`}
                style={{ width: `${Math.min(100, Math.max(0, ctxPct))}%` }}
                data-testid="context-gauge-fill"
              />
            )}
          </span>
        </span>
      </span>
    </div>
  )
})
