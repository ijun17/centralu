import { useNowUntil } from '../../app/useLabelNow.js'
import type { CacheStats, ToolName, UsageSnapshot, UsageWindow } from '@cc/protocol/client'
import { usePlatform } from '../../app/PlatformProvider.jsx'
import { Tooltip } from '../../components/primitives.jsx'
import { SkeletonLines } from '../../components/Skeleton.jsx'
import { useStore } from '../../store/store.js'
import { useMachineName, useToolMeta } from '../../store/selectors.js'
import { CacheSection } from './CacheSection.jsx'
import { formatCount, formatReadAt } from '../../app/format.js'
import { barWindow, resetText, snapshotBarWindow } from './weekly.js'
import { HistorySection } from './HistorySection.jsx'
import { SAME_ACCOUNT_LABEL } from './sameAccount.js'
import { useLoad } from '../../app/useLoad.js'

/**
 * Group windows into rows when a tool reports multiple distinct model scopes,
 * preserving the order emitted by the adapter so related limits sit together.
 */
function groupWindows(windows: UsageWindow[]): UsageWindow[][] {
  const scopes = windows.map((w) => w.scope).filter((s): s is string => typeof s === 'string' && s !== '')
  if (new Set(scopes).size >= 2) {
    const map = new Map<string, UsageWindow[]>()
    const unscoped: UsageWindow[] = []
    for (const w of windows) {
      if (w.scope) {
        const list = map.get(w.scope) ?? []
        list.push(w)
        map.set(w.scope, list)
      } else {
        unscoped.push(w)
      }
    }
    const rows: UsageWindow[][] = []
    if (unscoped.length > 0) rows.push(unscoped)
    for (const list of map.values()) rows.push(list)
    return rows
  }
  return [windows]
}

/** Usage (FR-9, docs/agent-host/usage.md): subscription limits only, drawn for however many windows a tool has */
export function UsagePanel({ tool, machine = null }: { tool: ToolName; /** A linked machine's limits (#82); null for this computer */ machine?: string | null }) {
  const platform = usePlatform()
  const meta = useToolMeta(tool)
  // A session the cache section names opens like a sidebar row, and the dropdown closes
  const focusSession = useStore((s) => s.focusSession)
  const toggleUsage = useStore((s) => s.toggleUsage)
  const openSession = (id: string) => {
    toggleUsage(false)
    focusSession(id)
  }

  const read = useLoad(() => platform.agents.usage(tool, machine ?? undefined), [platform, tool, machine])
  /*
   * A slow tool command answers `provisional` (#1623): asked once more to settle, which returns when the command ends.
   * Never again, so a host that ignores it cannot make a loop.
   */
  const provisional = read.data?.provisional === true
  const settled = useLoad(() => (provisional ? platform.agents.usage(tool, machine ?? undefined, { settle: true }) : null), [platform, tool, machine, provisional])
  const r = settled.data ?? read.data
  const state: { usage: UsageSnapshot | null; reason?: string; cache?: CacheStats; sameAccount?: boolean; notReported?: boolean } = r
    ? {
        usage: r.usage,
        reason: r.supported ? undefined : r.reason,
        cache: r.cache,
        sameAccount: r.sameAccountAsHub,
        notReported: !r.supported && r.notReported === true,
      }
    : { usage: null, reason: read.error ?? undefined }

  if (r === undefined && read.error === null) {
    return (
      <SkeletonLines lines={4} className="px-4 py-6" label="Loading usage" testId="usage-loading" />
    )
  }

  // What the host counted stands apart from the limits: a limit the tool would not tell does not hide it
  const cache = state.cache && (
    <CacheSection cache={state.cache} toolLabel={meta.label} canOpen={(id) => id in useStore.getState().sessions} onOpen={openSession} />
  )

  const preferredWindow = state.usage ? (barWindow(state.usage.windows)?.id ?? null) : null
  // The stored history, independent of the limits too; an older host or a failed read says so in a line
  const history = <HistorySection tool={tool} machine={machine} preferredWindow={preferredWindow} canOpen={(id) => id in useStore.getState().sessions} onOpen={openSession} />

  // A tool with no limits (#1623): docs/design-system.md §10. A failed read (no `notReported`) shows its reason
  if (state.notReported) {
    return (
      <>
        <NotReported label={meta.label} usage={state.usage} machine={machine} />
        {cache && <div className="px-4 pb-4 [&>section]:mt-0">{cache}</div>}
        <div className="px-4 pb-4 [&>section:first-child]:mt-0">{history}</div>
      </>
    )
  }

  // Failing to read it and there being none are different — the reason is shown as is, the plan kept when known (#2459)
  if (!state.usage || state.usage.windows.length === 0) {
    return (
      <>
        <p className="px-4 py-6 text-center text-sm leading-body text-ink-muted" data-testid="usage-unavailable">
          Usage unavailable
          {state.reason && <span className="mt-1 block text-xs text-ink-faint">{state.reason}</span>}
          {state.usage?.plan && (
            <span className="mt-1 block text-xs text-ink" data-testid="usage-plan">
              {NOT_REPORTED_COPY.plan(state.usage.plan)}
            </span>
          )}
        </p>
        {cache && <div className="px-4 pb-4 [&>section]:mt-0">{cache}</div>}
        <div className="px-4 pb-4 [&>section:first-child]:mt-0">{history}</div>
      </>
    )
  }

  const { plan, windows, daily } = state.usage
  const groups = groupWindows(windows)

  return (
    <div className="px-4 py-4" data-testid="usage-panel">
      {plan && (
        <p className="readout mb-3 text-xs text-ink-faint" data-testid="usage-plan">
          {plan} plan
        </p>
      )}
      {/* The last numbers a failed read keeps may no longer hold: its reason says so (#2459) */}
      {state.reason && (
        <p className="mb-3 text-xs text-ink-faint" data-testid="usage-reason">
          {state.reason}
        </p>
      )}
      {/* A linked machine's limits that are this computer's, because one account is signed in to both (#726) */}
      {state.sameAccount && (
        <p className="mb-3 text-xs text-ink-faint" data-testid="usage-same-account">
          {SAME_ACCOUNT_LABEL}
        </p>
      )}

      <div className="space-y-4">
        {groups.map((group) => (
          <div key={group[0]?.scope ?? 'unscoped'} className="flex flex-wrap justify-center gap-6">
            {group.map((w) => (
              <Donut key={`${w.id}-${w.scope ?? ''}`} window={w} />
            ))}
          </div>
        ))}
      </div>

      {/* Only some tools provide daily tokens (Codex does; Claude has no such window at all) */}
      {daily.length > 0 && <DailyTokens daily={daily} />}
      {cache}
      {history}
    </div>
  )
}

/** The copy for a tool that reports no limits (#1623), as the owner confirmed it */
export const NOT_REPORTED_COPY = {
  title: (tool: string) => `${tool} does not report usage limits.`,
  plan: (plan: string) => `${plan} plan`,
  totalsTitle: (scope: string) => `Local totals · ${scope}`,
  totalsNote: (tool: string, where: string) => `Counted by ${tool} on ${where}. These are totals, not a limit.`,
  totalsAsOf: (at: number, now: number) => `As of ${formatReadAt(at, now)}`,
}

/** Tokens abbreviated, dollars with cents, counts exact, in the person's locale */
function totalText(value: number | null, unit: 'count' | 'tokens' | 'usd'): string {
  // The tool printed it in a form that could not be read: a dash, never a number that may be wrong
  if (value === null) return '—'
  return unit === 'usd' ? `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : unit === 'count' ? value.toLocaleString() : formatCount(value)
}

function NotReported({ label, usage, machine }: { label: string; usage: UsageSnapshot | null; machine: string | null }) {
  const totals = usage?.totals
  const providerWindow = usage ? snapshotBarWindow(usage) !== null : false
  // The totals are what that machine counted: the words say where, as the dropdown's header does
  const machineName = useMachineName(machine)
  return (
    <div className="px-4 py-6" data-testid="usage-not-reported">
      {/* Each part fades in as it arrives; the totals are keyed by the read, so a settle fades them in whole */}
      {/* Beside a provider's window, here and on the top bar, "no limits" would contradict it */}
      {!providerWindow && (
        <p className="cc-row-in text-center text-sm leading-body text-ink-muted" data-testid="usage-not-reported-text">
          {NOT_REPORTED_COPY.title(label)}
        </p>
      )}
      {usage?.plan && (
        <p className="cc-row-in mt-4 text-center text-xs text-ink" data-testid="usage-plan">
          {NOT_REPORTED_COPY.plan(usage.plan)}
        </p>
      )}
      {/* Open, one per provider, above what the tool counted (owner's answer on #2462): each is a limit, the totals are not */}
      {usage?.providers?.map((p) => (
        <section key={p.id} className="cc-row-in mt-5 border-t border-line pt-3 first:mt-0 first:border-t-0 first:pt-0" data-testid={`usage-provider-${p.id}`}>
          <div className="flex items-baseline gap-2">
            <span className="text-xs uppercase text-ink-faint">{p.label}</span>
            {p.plan && <span className="ml-auto text-xs text-ink">{NOT_REPORTED_COPY.plan(p.plan)}</span>}
          </div>
          {p.reason ? (
            <p className="mt-2 text-xs text-ink-faint" data-testid={`usage-provider-reason-${p.id}`}>
              {p.reason}
            </p>
          ) : (
            <div className="mt-3 flex flex-wrap justify-center gap-6">
              {p.windows.map((w) => (
                <Donut key={`${w.id}-${w.scope ?? ''}`} window={w} />
              ))}
            </div>
          )}
        </section>
      ))}
      {totals && totals.rows.length > 0 && (
        <section key={totals.asOf ?? 'unread'} className="cc-row-in mt-5 border-t border-line pt-3" data-testid="usage-totals">
          <span className="text-xs uppercase text-ink-faint">{NOT_REPORTED_COPY.totalsTitle(totals.scope)}</span>
          <ul className="mt-2 space-y-1">
            {totals.rows.map((row) => (
              <li key={row.id} className="flex items-baseline gap-2" data-testid={`usage-total-${row.id}`}>
                <span className="text-xs text-ink-muted">{row.label}</span>
                <span className="readout ml-auto text-xs text-ink" data-unread={row.value === null ? '' : undefined}>
                  {totalText(row.value, row.unit)}
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-2xs text-ink-faint">{NOT_REPORTED_COPY.totalsNote(label, machineName ?? 'this computer')}</p>
          {totals.asOf !== undefined && (
            <p className="mt-1 text-2xs text-ink-faint" data-testid="usage-totals-as-of">
              {NOT_REPORTED_COPY.totalsAsOf(totals.asOf, Date.now())}
            </p>
          )}
        </section>
      )}
    </div>
  )
}

/** A donut: fuller is brighter (`usageTone`) */
function Donut({ window: w }: { window: UsageWindow }) {
  const R = 26
  const C = 2 * Math.PI * R
  const filled = (Math.max(0, Math.min(100, w.percent)) / 100) * C
  const tone = w.percent >= 90 ? 'text-ink-signal' : w.percent >= 70 ? 'text-ink' : 'text-ink-muted'

  return (
    <Tooltip
      testId={`usage-tip-${w.id}`}
      content={
        <span className="block">
          <span className="block text-ink">
            {w.label}
            {w.scope && ` · ${w.scope}`}
          </span>
          <span className="readout mt-1 block">{w.percent}% used</span>
          <span className="readout block text-ink-faint">
            <ResetTime resetsAt={w.resetsAt} />
          </span>
        </span>
      }
    >
      <span className="flex flex-col items-center gap-1" data-testid={`usage-window-${w.id}`}>
        <svg width="64" height="64" viewBox="0 0 64 64" aria-hidden>
          <circle cx="32" cy="32" r={R} fill="none" stroke="currentColor" strokeWidth="6" className="text-line" />
          <circle
            cx="32"
            cy="32"
            r={R}
            fill="none"
            stroke="currentColor"
            strokeWidth="6"
            strokeLinecap="round"
            strokeDasharray={`${filled} ${C - filled}`}
            // From 12 o'clock
            transform="rotate(-90 32 32)"
            className={tone}
          />
        </svg>
        <span className={`readout text-md leading-none ${tone}`}>{w.percent}%</span>
        {/*
          The window's name is written out: two 74% donuts side by side must say whose limit each is
        */}
        <span className="max-w-[92px] truncate text-2xs text-ink-faint" title={w.scope ?? undefined}>
          {w.label}
          {w.scope ? ` · ${w.scope}` : ''}
        </span>
      </span>
    </Tooltip>
  )
}

function ResetTime({ resetsAt }: { resetsAt: string | null }) {
  const at = resetsAt ? Date.parse(resetsAt) : NaN
  const now = useNowUntil(Number.isFinite(at) ? at : undefined)
  return <>{resetText(resetsAt, now)}</>
}

/** Daily tokens — only the most recent 7 days. Bar length is relative to that day's peak */
function DailyTokens({ daily }: { daily: { date: string; tokens: number }[] }) {
  const recent = daily.slice(-7)
  const peak = Math.max(...recent.map((d) => d.tokens), 1)
  const today = recent.at(-1)

  return (
    <section className="mt-5 border-t border-line pt-3" data-testid="usage-daily">
      <div className="flex items-baseline gap-2">
        <span className="text-xs uppercase text-ink-faint">Daily tokens</span>
        {today && (
          <span className="readout ml-auto text-xs text-ink">Today {formatCount(today.tokens)}</span>
        )}
      </div>
      <ul className="mt-2 space-y-1">
        {recent.map((d) => (
          <li key={d.date} className="flex items-center gap-2">
            <span className="readout w-12 shrink-0 text-2xs text-ink-faint">{d.date.slice(5)}</span>
            <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-line">
              <span
                className="block h-full rounded-full bg-ink-muted"
                style={{ width: `${Math.round((d.tokens / peak) * 100)}%` }}
              />
            </span>
            <span className="readout w-14 shrink-0 text-right text-2xs text-ink-faint">
              {formatCount(d.tokens)}
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}

