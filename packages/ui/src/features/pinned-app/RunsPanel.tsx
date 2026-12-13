import { useState } from 'react'
import { appKeyOf } from '@cc/core'
import { errorMessage, sameApp, type AgentUse, type AppPermission, type AppRun, type AppUsage } from '@cc/protocol/client'
import { usePlatform } from '../../app/PlatformProvider.jsx'
import { useLoad } from '../../app/useLoad.js'
import { formatClock, formatCount, formatDuration } from '../../app/format.js'
import { appTitleOf } from '../../store/names.js'
import { isApp, useStore } from '../../store/store.js'
import { Badge } from '../../components/Badge.jsx'
import { EmptyState } from '../../components/EmptyState.jsx'

export function RunsPanel({ appId, projectId, machine }: { appId: string; projectId: string | null; machine?: string | null }) {
  const platform = usePlatform()
  const changed = useStore((s) => s.externalAppRunChanges[appKeyOf(projectId, appId)] ?? 0)
  const sessions = useStore((s) => s.sessions)
  const apps = useStore((s) => s.externalApps)
  const focusSession = useStore((s) => s.focusSession)
  const read = useLoad(() => platform.apps.runs(appId, projectId, 100, machine), [platform, appId, projectId, machine], [changed])
  const runs = read.data ?? null
  const error = read.error
  const load = read.reload
  const nameOf = (r: AppRun) => appTitleOf(apps.find((a) => isApp(a, r.projectId, r.appId, machine)) ?? r)

  return (
    <aside className="flex w-[300px] shrink-0 flex-col border-l border-line bg-surface-side" data-testid="runs-panel" aria-label="Runs">
      <header className="flex h-8 shrink-0 items-center gap-2 border-b border-line px-3">
        <Badge readout>Runs</Badge>
        <button
          type="button"
          className="ml-auto rounded-md px-1.5 py-0.5 text-xs text-ink-faint transition-colors hover:text-ink"
          onClick={() => void load()}
          data-testid="runs-refresh"
        >
          Refresh
        </button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <Permissions appId={appId} projectId={projectId} machine={machine} changed={changed} />
        <AgentUseSection appId={appId} projectId={projectId} machine={machine} runs={runs} />
        {error && (
          <p className="px-3 py-2 text-xs text-ink-muted" role="alert">
            Could not read runs: {error}
          </p>
        )}
        {runs && runs.length === 0 && <EmptyState className="px-3 py-3">No runs yet.</EmptyState>}
        <ol>
          {runs &&
            chainRuns(runs).map(({ run: r, depth }) => (
              <RunRow
                key={r.id}
                run={r}
                depth={depth}
                own={sameApp(r, { appId, projectId })}
                appName={nameOf(r)}
                sessionName={r.callerSessionId ? sessions[r.callerSessionId]?.name : undefined}
                onOpenSession={r.sessionId && sessions[r.sessionId] ? () => focusSession(r.sessionId) : undefined}
              />
            ))}
        </ol>
      </div>
    </aside>
  )
}

function Permissions({ appId, projectId, machine, changed }: { appId: string; projectId: string | null; machine?: string | null; changed: number }) {
  const platform = usePlatform()
  const setToast = useStore((s) => s.setToast)
  const [again, setAgain] = useState(0)
  const list: AppPermission[] | undefined = useLoad(
    () => platform.apps.permissions(appId, projectId, machine),
    [platform, appId, projectId, machine],
    [changed, again],
  ).data
  const forget = async (p: AppPermission) => {
    try {
      await platform.apps.forgetPermission(appId, projectId, p.capability, machine)
    } catch (e) {
      setToast(`Could not forget: ${errorMessage(e)}`)
    }
    setAgain((n) => n + 1)
  }
  if (!list || list.length === 0) return null
  return (
    <section className="border-b border-line px-3 py-2" data-testid="runs-permissions">
      <Badge as="p" readout>
        Permissions
      </Badge>
      <ul className="mt-1 space-y-1">
        {list.map((p) => (
          <li key={p.capability} className="flex items-baseline gap-2 text-xs" data-testid="permission-row" data-capability={p.capability} data-decision={p.decision}>
            <span className={`min-w-0 flex-1 break-words ${p.current ? 'text-ink-muted' : 'text-ink-faint line-through'}`} title={p.capability}>
              {p.text}
            </span>
            <span className={`readout shrink-0 ${p.decision === 'deny' ? 'text-ink' : 'text-ink-faint'}`} data-testid="permission-decision">
              {p.current ? 'denied' : 'outdated'}
            </span>
            <button
              type="button"
              className="shrink-0 rounded-md px-1 text-2xs text-ink-faint transition-colors hover:text-ink"
              onClick={() => void forget(p)}
              data-testid="permission-forget"
            >
              Forget
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}

function AgentUseSection({ appId, projectId, machine, runs }: { appId: string; projectId: string | null; machine?: string | null; runs: AppRun[] | null }) {
  const platform = usePlatform()
  const use: AppUsage | undefined = useLoad(() => platform.apps.usage(appId, projectId, machine), [platform, appId, projectId, machine], [runs]).data
  if (!use || use.month.runs === 0) return null
  return (
    <section className="border-b border-line px-3 py-2" data-testid="runs-agent-use">
      <Badge as="p" readout>
        Agent use
      </Badge>
      <dl className="mt-1 space-y-0.5 text-xs">
        <UseLine label="24 h" use={use.day} testId="agent-use-day" />
        <UseLine label="30 days" use={use.month} testId="agent-use-month" />
      </dl>
    </section>
  )
}

function UseLine({ label, use, testId }: { label: string; use: AgentUse; testId: string }) {
  const parts = [`${use.runs} ${use.runs === 1 ? 'run' : 'runs'}`, formatDuration(use.durationMs)]
  if (use.tokens) parts.push(`${formatCount(use.tokens.input + use.tokens.output)} tokens`)
  return (
    <div className="flex items-baseline gap-2">
      <dt className="readout w-12 shrink-0 text-ink-faint">{label}</dt>
      <dd className="min-w-0 truncate text-ink-muted" data-testid={testId} title={use.tokens ? `in ${use.tokens.input} · out ${use.tokens.output}` : undefined}>
        {parts.join(' · ')}
      </dd>
    </div>
  )
}

export function chainRuns(runs: AppRun[]): { run: AppRun; depth: number }[] {
  const ids = new Set(runs.map((r) => r.id))
  const kids = new Map<string, AppRun[]>()
  const roots: AppRun[] = []
  for (const r of runs) {
    if (r.parentRunId && r.parentRunId !== r.id && ids.has(r.parentRunId)) kids.set(r.parentRunId, [...(kids.get(r.parentRunId) ?? []), r])
    else roots.push(r)
  }
  const out: { run: AppRun; depth: number }[] = []
  const seen = new Set<string>()
  const walk = (r: AppRun, depth: number) => {
    if (seen.has(r.id)) return
    seen.add(r.id)
    out.push({ run: r, depth })
    for (const c of [...(kids.get(r.id) ?? [])].reverse().sort((a, b) => a.createdAt - b.createdAt)) walk(c, depth + 1)
  }
  for (const r of roots) walk(r, 0)
  for (const r of runs) walk(r, 0)
  return out
}

const STATUS: Record<AppRun['status'], string> = {
  running: 'running',
  ok: 'ok',
  error: 'failed',
  rejected: 'refused',
  cancelled: 'cancelled',
}

const CALLER: Record<AppRun['callerKind'], string> = { view: 'View', session: 'Session', app: 'App' }

function RunRow({
  run,
  depth,
  own,
  appName,
  sessionName,
  onOpenSession,
}: {
  run: AppRun
  depth: number
  own: boolean
  appName: string
  sessionName: string | undefined
  onOpenSession: (() => void) | undefined
}) {
  const failed = run.status === 'error' || run.status === 'rejected'
  const when = new Date(run.createdAt)
  const broker = run.kind === 'broker'
  const caller = broker
    ? `Asked by ${appName}`
    : run.callerKind === 'session' && sessionName
      ? `${CALLER.session} · ${sessionName}`
      : CALLER[run.callerKind]
  const tool = !broker && !own ? `${appName} · ${run.tool}` : run.tool
  return (
    <li
      className={`border-b border-l-2 border-line py-1.5 pr-3 text-xs ${failed ? 'border-l-ink' : 'border-l-transparent'}`}
      style={{ paddingLeft: 12 + depth * 14 }}
      data-testid="run-row"
      data-status={run.status}
      data-failed={failed || undefined}
      data-kind={run.kind ?? 'tool'}
      data-depth={depth}
    >
      <div className="flex items-baseline gap-2">
        {depth > 0 && (
          <span className="-ml-3 w-2 shrink-0 text-ink-faint" aria-hidden="true">
            ↳
          </span>
        )}
        <time className="readout shrink-0 text-ink-faint" dateTime={when.toISOString()} data-testid="run-time">
          {formatClock(when, { seconds: true })}
        </time>
        <span className="min-w-0 truncate font-mono text-ink" data-testid="run-tool">
          {tool}
        </span>
        <span className={`readout ml-auto shrink-0 ${failed ? 'text-ink' : 'text-ink-faint'}`} data-testid="run-status">
          {STATUS[run.status]}
        </span>
      </div>
      <div className="mt-0.5 flex items-baseline gap-2 text-ink-faint">
        <span className="truncate" data-testid="run-caller">
          {caller}
        </span>
        {run.tokens && (
          <span className="readout shrink-0" data-testid="run-tokens" title={`in ${run.tokens.input} · out ${run.tokens.output}`}>
            {formatCount(run.tokens.input + run.tokens.output)} tokens
          </span>
        )}
        {onOpenSession && (
          <button
            type="button"
            className="shrink-0 rounded-md px-1 text-2xs text-ink-faint underline-offset-2 transition-colors hover:text-ink hover:underline"
            onClick={onOpenSession}
            data-testid="run-open-session"
          >
            Open session
          </button>
        )}
        {!onOpenSession && run.kept && (
          <span className="shrink-0 text-2xs text-ink-faint" data-testid="run-kept">
            in Settings → Archive
          </span>
        )}
        <span className="readout ml-auto shrink-0" data-testid="run-duration">
          {run.durationMs === null ? '…' : formatDuration(run.durationMs)}
        </span>
      </div>
      {failed && run.error && (
        <p className="mt-0.5 line-clamp-2 break-words text-ink-muted" title={run.error} data-testid="run-error">
          {run.error}
        </p>
      )}
    </li>
  )
}
