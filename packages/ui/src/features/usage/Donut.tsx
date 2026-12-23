import { LEAVE_MS } from '../../components/presence.js'
import { useEffect, useRef, useState } from 'react'
import type { ToolName } from '@cc/protocol/client'
import { cacheTooltipLine } from '@cc/core'
import { useNowUntil } from '../../app/useLabelNow.js'
import { useMachineName, useToolMeta } from '../../store/selectors.js'
import { Tooltip } from '../../components/primitives.jsx'
import { NOT_REPORTED_COPY } from './UsagePanel.jsx'
import { ReadAgo } from './ReadAgo.jsx'
import { SAME_ACCOUNT_LABEL } from './sameAccount.js'
import { isWeekly, providerReasons, resetText, snapshotBarWindow, usageTone } from './weekly.js'
import type { Snap } from './useUsageGroups.js'

const RING_FADE =
  'transition-[opacity,color,stroke-dasharray] duration-150 ease-out motion-reduce:transition-opacity'

export function Donut({
  tool,
  machine,
  snap,
  signedOut = false,
  entering = false,
  leaving = false,
  active,
  onClick,
}: {
  tool: ToolName
  machine: string | null
  snap?: Snap
  signedOut?: boolean
  entering?: boolean
  leaving?: boolean
  active: boolean
  onClick: (donut: HTMLElement) => void
}) {
  const meta = useToolMeta(tool)
  const machineName = useMachineName(machine)
  const id = machine ? `${machine}.${tool}` : tool
  const label = machineName ? `${meta.label} on ${machineName}` : meta.label
  const pick = !signedOut && snap?.usage ? snapshotBarWindow(snap.usage) : null
  const w = pick?.window ?? null
  const whose = pick?.provider ? `${pick.provider.label} · ` : ''
  const providerFailures = providerReasons(snap?.usage, signedOut)
  const known = w !== null
  const otherThanWeekly = w !== null && !isWeekly(w)
  const resetsAt = w?.resetsAt ? Date.parse(w.resetsAt) : NaN
  const now = useNowUntil(otherThanWeekly && Number.isFinite(resetsAt) ? resetsAt : undefined)
  const unsupported = !known && !signedOut && snap?.limits === 'never'
  const state = known ? 'known' : unsupported ? 'unsupported' : 'unknown'
  const look = signedOut ? 'signedOut' : state
  const percent = w?.percent ?? 0
  const R = 9
  const C = 2 * Math.PI * R
  const filled = (Math.max(0, Math.min(100, percent)) / 100) * C
  const tone = known ? usageTone(percent) : 'text-ink-faint'
  const ring = signedOut ? 'text-ink-signal' : 'text-line'
  const cacheLine = cacheTooltipLine(snap?.cache)

  return (
    <Tooltip
      testId={`usage-donut-tip-${id}`}
      content={
        <span className="block">
          <span className="block text-ink">{label}</span>
          {(signedOut || !unsupported) && (
            <span className="readout mt-1 block">
              {signedOut
                ? 'Not signed in'
                : known
                  ? `${whose}${w.label}${w.scope ? ` · ${w.scope}` : ''} — ${percent}% used${otherThanWeekly ? `, ${resetText(w.resetsAt, now)}` : ''}`
                  : 'Usage unknown'}
            </span>
          )}
          {!signedOut && known && snap?.readAt !== undefined && <ReadAgo at={snap.readAt} testId={`usage-donut-read-${id}`} />}
          {!signedOut && known && snap?.sameAccount && (
            <span className="readout block text-ink-faint" data-testid={`usage-donut-same-${id}`}>
              {SAME_ACCOUNT_LABEL}
            </span>
          )}
          {!signedOut && (unsupported || (snap?.reason && !pick?.provider)) && (
            <span className={`readout ${unsupported ? 'mt-1' : ''} block text-ink-faint`} data-testid={`usage-donut-reason-${id}`}>
              {unsupported ? NOT_REPORTED_COPY.title(meta.label) : snap.reason}
            </span>
          )}
          {providerFailures.map((p) => (
            <span key={p.id} className="readout block text-ink-faint" data-testid={`usage-donut-provider-reason-${id}-${p.id}`}>
              {p.reason}
            </span>
          ))}
          {!signedOut && cacheLine && (
            <span className="readout block text-ink-faint" data-testid={`usage-donut-cache-${id}`}>
              {cacheLine}
            </span>
          )}
        </span>
      }
    >
      <button
        type="button"
        onClick={(e) => onClick(e.currentTarget)}
        aria-label={
          signedOut
            ? `${label} not signed in`
            : `${label} ${unsupported ? 'reports no usage limits' : known ? `${whose}${otherThanWeekly ? w.label : 'weekly'} usage ${percent}%` : 'usage unknown'}`
        }
        data-testid={`usage-donut-${id}`}
        data-signed-out={signedOut || undefined}
        data-leaving={leaving || undefined}
        tabIndex={leaving ? -1 : undefined}
        data-percent={known ? percent : ''}
        data-state={signedOut ? 'signed-out' : state}
        className={`relative z-40 flex items-center rounded-full transition-colors hover:bg-surface-hover ${
          active ? 'bg-surface-hover' : ''
        } ${leaving ? 'cc-donut-out pointer-events-none' : entering ? 'cc-donut-in' : ''}`}
      >
        <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden>
          <circle
            data-ring="dashed"
            cx="12"
            cy="12"
            r={R}
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeDasharray="2 3"
            className={`${ring} ${RING_FADE} ${look === 'unknown' || look === 'signedOut' ? 'opacity-100' : 'opacity-0'}`}
          />
          <circle
            data-ring="solid"
            cx="12"
            cy="12"
            r={R}
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            className={`text-line ${RING_FADE} ${look === 'known' ? 'opacity-100' : 'opacity-0'}`}
          />
          <circle
            data-ring="dim"
            cx="12"
            cy="12"
            r={R}
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            className={`text-ink-faint ${RING_FADE} ${look === 'unsupported' ? 'opacity-50' : 'opacity-0'}`}
          />
          <circle
            data-ring="fill"
            cx="12"
            cy="12"
            r={R}
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinecap="round"
            transform="rotate(-90 12 12)"
            style={{ strokeDasharray: `${filled} ${C - filled}` }}
            className={`${tone} ${RING_FADE} ${known ? 'opacity-100' : 'opacity-0'}`}
          />
          <text
            x="12"
            y="11"
            textAnchor="middle"
            dominantBaseline="central"
            className={`fill-current font-sans font-semibold transition-colors duration-150 ease-out motion-reduce:transition-none ${signedOut ? 'text-ink-signal' : look === 'unknown' ? 'text-ink-faint' : 'text-ink'}`}
            style={{ fontSize: 'var(--text-2xs)' }}
          >
            {meta.mark}
          </text>
        </svg>
      </button>
    </Tooltip>
  )
}

export function useDonutPresence(order: ToolName[] | null): { tool: ToolName; entering: boolean; leaving: boolean }[] {
  const key = order === null ? null : order.join(',')
  const [state, setState] = useState<{ key: string | null; shown: ToolName[]; leaving: ToolName[] }>({ key, shown: order ?? [], leaving: [] })
  const first = useRef<Set<ToolName> | null>(null)
  if (first.current === null && order !== null && order.length > 0) first.current = new Set(order)
  if (state.key !== key) {
    const next = order ?? []
    const gone = state.shown.filter((t) => !next.includes(t))
    const merged = [...next]
    for (const t of gone) merged.splice(Math.min(state.shown.indexOf(t), merged.length), 0, t)
    setState({ key, shown: merged, leaving: gone })
  }
  const leavingKey = state.leaving.join(',')
  useEffect(() => {
    if (!leavingKey) return
    const t = setTimeout(() => setState((s) => ({ ...s, shown: s.shown.filter((x) => !s.leaving.includes(x)), leaving: [] })), LEAVE_MS)
    return () => clearTimeout(t)
  }, [leavingKey])
  return state.shown.map((tool) => ({ tool, entering: first.current !== null && !first.current.has(tool), leaving: state.leaving.includes(tool) }))
}
