import { LEAVE_MS, usePresence } from '../../components/presence.js'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useDismiss } from '../../components/useDismiss.js'
import { errorMessage, notSignedIn, type CacheStats, type MachineInfo, type ToolName, type ToolStatus, type UsageSnapshot } from '@cc/protocol/client'
import { cacheTooltipLine } from '@cc/core'
import { usePlatform } from '../../app/PlatformProvider.jsx'
import { useWhileVisible } from '../../app/useWhileVisible.js'
import { useNowUntil } from '../../app/useLabelNow.js'
import { useStore, usageTools } from '../../store/store.js'
import { useMachineName, useToolMeta } from '../../store/selectors.js'
import { Tooltip } from '../../components/primitives.jsx'
import { NOT_REPORTED_COPY, UsagePanel } from './UsagePanel.jsx'
import { ReadAgo } from './ReadAgo.jsx'
import { SAME_ACCOUNT_LABEL } from './sameAccount.js'
import { isWeekly, providerReasons, resetText, snapshotBarWindow, usageTone } from './weekly.js'
import { changedSetupTools, setupStates, signedOutTools, withLiveSetups } from '../tools/setupLine.js'
import { ToolSetupLine } from '../tools/ToolSetupLine.jsx'

type Snap = {
  usage: UsageSnapshot | null
  reason?: string
  cache?: CacheStats
  sameAccount?: boolean
  readAt?: number
  limits: 'read' | 'never' | 'unknown'
}

export function toSnap(r: {
  supported?: boolean
  reason?: string
  notReported?: boolean
  usage: UsageSnapshot | null
  cache?: CacheStats
  sameAccountAsHub?: boolean
  readAgeMs?: number
}, now = Date.now()): Snap {
  return {
    usage: r.usage,
    reason: r.supported ? undefined : r.reason,
    cache: r.cache,
    sameAccount: r.sameAccountAsHub,
    readAt: r.readAgeMs === undefined ? undefined : now - r.readAgeMs,
    limits: r.supported === true ? 'read' : r.supported === false && r.notReported === true ? 'never' : 'unknown',
  }
}

type Group = {
  live: ToolName[] | null
  signedOut: ToolName[]
  tools: ToolStatus[]
  order: ToolName[]
  snap: Partial<Record<ToolName, Snap>>
}

const HERE = ''

type Open = { machine: string | null; tool: ToolName }

const POLL_MS = 5 * 60_000
const RETRY_MS = 15_000

const EMPTY: Group = { live: null, signedOut: [], tools: [], order: [], snap: {} }

function connectedIds(machines: Record<string, MachineInfo>): string[] {
  return Object.values(machines)
    .filter((m) => m.status === 'connected')
    .map((m) => m.id)
}

export function UsageDonuts() {
  const platform = usePlatform()
  const usageOpen = useStore((s) => s.usageOpen)
  const toggleUsage = useStore((s) => s.toggleUsage)
  const connection = useStore((s) => s.connection)
  const offline = connection !== 'connected'
  const machineOrder = useStore((s) => Object.keys(s.machines).join(','))
  const machineIds = machineOrder ? machineOrder.split(',') : []
  const connectedKey = useStore((s) => connectedIds(s.machines).join(','))
  const [groups, setGroups] = useState<Record<string, Group>>({})
  const [open, setOpen] = useState<Open | null>(null)
  const lastOpen = useRef<Open | null>(open)
  if (open) lastOpen.current = open
  const { shown: dropShown, leaving } = usePresence(open !== null)
  const drop = dropShown ? (open ?? lastOpen.current) : null
  const openMeta = useToolMeta(drop?.tool ?? '')
  const openMachineName = useMachineName(drop?.machine)
  const live = groups[HERE]?.live ?? null
  const here = groups[HERE] ?? EMPTY
  const hereDonuts = useDonutPresence(here.live === null ? null : here.order)

  const retries = useRef<ReturnType<typeof setTimeout>[]>([])
  const loadOne = useCallback(
    (machine: string | null, how: { poll?: boolean; fresh?: readonly ToolName[] } = {}) => {
      if (useStore.getState().connection !== 'connected') return
      const key = machine ?? HERE
      const on = machine ?? undefined
      const patch = (p: Partial<Group> | ((g: Group) => Partial<Group>)) =>
        setGroups((all) => {
          const g = all[key] ?? EMPTY
          return { ...all, [key]: { ...g, ...(typeof p === 'function' ? p(g) : p) } }
        })
      void platform.agents
        .detect(on)
        .then((read) => {
          const found = machine ? read : withLiveSetups(read, useStore.getState().toolSetups)
          const usable = found.filter((t) => t.installed && t.loggedIn).map((t) => t.name)
          const signedOut = signedOutTools(found).map((t) => t.name)
          patch({ live: usable, signedOut, tools: found, order: found.filter((t) => usable.includes(t.name) || signedOut.includes(t.name)).map((t) => t.name) })
          for (const tool of usable) {
            const put = (snap: Snap) => patch((g) => ({ snap: { ...g.snap, [tool]: snap } }))
            const failed = (reason: string) =>
              patch((g) => ({ snap: { ...g.snap, [tool]: { ...(g.snap[tool] ?? { usage: null, limits: 'unknown' }), reason } } }))
            const take = (r: Parameters<typeof toSnap>[0] & { provisional?: boolean }) => {
              put(toSnap(r))
              if (r.provisional) {
                void platform.agents
                  .usage(tool, on, { settle: true })
                  .then((s) => put(toSnap(s)))
                  .catch(() => {})
              }
            }
            const ask = how.poll && !how.fresh?.includes(tool) ? { poll: true } : undefined
            void platform.agents
              .usage(tool, on, ask)
              .then(take)
              .catch((e: unknown) => {
                failed(errorMessage(e))
                retries.current.push(
                  setTimeout(() => {
                    void platform.agents
                      .usage(tool, on, ask)
                      .then(take)
                      .catch(() => {})
                  }, RETRY_MS),
                )
              })
          }
        })
        .catch(() => {
          const t = setTimeout(() => loadOneRef.current?.(machine, how), RETRY_MS)
          retries.current.push(t)
        })
    },
    [platform],
  )
  const loadOneRef = useRef(loadOne)
  loadOneRef.current = loadOne
  useEffect(() => () => retries.current.forEach(clearTimeout), [])

  const setupState = useStore((s) => setupStates(s.toolSetups))
  const setupStateSeen = useRef(setupState)
  useEffect(() => {
    if (setupStateSeen.current === setupState) return
    const fresh = changedSetupTools(setupStateSeen.current, setupState)
    setupStateSeen.current = setupState
    loadOneRef.current?.(null, { poll: true, fresh })
  }, [setupState])

  const asked = useRef<Set<string>>(new Set())
  const loadAll = useCallback(() => {
    loadOne(null, { poll: true })
    const ids = connectedIds(useStore.getState().machines)
    for (const id of ids) loadOne(id, { poll: true })
    asked.current = new Set(ids)
  }, [loadOne])

  useWhileVisible(() => loadAll(), POLL_MS, { immediate: true }, [loadAll, connection])

  useEffect(() => {
    const now = new Set(connectedKey ? connectedKey.split(',') : [])
    for (const id of now) if (!asked.current.has(id)) loadOne(id, { poll: true })
    asked.current = now
  }, [connectedKey, loadOne])

  useEffect(() => {
    if (!usageOpen) {
      setOpen(null)
      return
    }
    setOpen((cur) => {
      if (cur) return cur
      const s = useStore.getState()
      const tool = usageTools(s)[0]
      const machine = s.focusedSessionId ? (s.sessions[s.focusedSessionId]?.machine ?? null) : null
      if (tool)
        return { machine: machine && s.machines[machine]?.status === 'connected' ? machine : null, tool }
      const first = here.order[0]
      return first ? { machine: null, tool: first } : null
    })
  }, [usageOpen, live, here.order])

  const show = (next: Open | null) => {
    setOpen(next)
    toggleUsage(next !== null)
    if (next) loadOne(next.machine, { poll: true, fresh: [next.tool] })
  }
  const isOpen = (machine: string | null, tool: ToolName) => open?.machine === machine && open.tool === tool

  useDismiss({ open: open !== null, onClose: () => show(null) })

  if (offline) {
    return (
      <span className="flex items-center gap-1.5 text-xs text-ink-signal" data-testid="connection">
        <span className="size-1.5 rounded-full bg-ink-signal breathe" aria-hidden />
        {connection === 'connecting' ? 'Connecting' : 'Disconnected'}
      </span>
    )
  }

  const noAgent =
    live !== null && live.length === 0 && here.signedOut.length === 0 ? (
      <Tooltip
        testId="usage-no-agent-tip"
        content={
          <span className="block">
            <span className="block text-ink">No agent connected</span>
            <span className="mt-1 block text-ink-faint">Install or sign in to Claude Code, Codex or another coding agent</span>
          </span>
        }
      >
        <span className="flex" data-testid="usage-no-agent" aria-label="No agent connected">
          <NoAgentMark />
        </span>
      </Tooltip>
    ) : null

  if (noAgent && machineIds.length === 0) return noAgent

  return (
    <span className="relative flex items-center gap-0.5" data-testid="usage-donuts">
      {noAgent}
      {hereDonuts.map((d) => (
        <Donut
          key={d.tool}
          tool={d.tool}
          machine={null}
          snap={here.snap[d.tool]}
          signedOut={here.signedOut.includes(d.tool)}
          entering={d.entering}
          leaving={d.leaving}
          active={isOpen(null, d.tool)}
          onClick={() => show(isOpen(null, d.tool) ? null : { machine: null, tool: d.tool })}
        />
      ))}
      {machineIds.map((id) => (
        <MachineGroup key={id} machineId={id} group={groups[id] ?? EMPTY} isOpen={isOpen} show={show} />
      ))}

      {drop && (
        <>
          {!leaving && (
            <div
              className="fixed inset-0 z-30 select-none"
              onMouseDown={() => show(null)}
              data-no-drag
              data-testid="usage-backdrop"
            />
          )}
          <div
            data-no-drag
            className={`${leaving ? 'cc-drop-out pointer-events-none' : 'cc-drop'} absolute right-0 top-full z-40 mt-1 w-[420px] max-w-[calc(92vw/var(--text-zoom))] overflow-hidden rounded-lg border border-line bg-surface-side shadow-(--shadow-modal)`}
            data-testid="usage-drop"
            data-machine={drop.machine ?? undefined}
          >
            <header className="flex items-center gap-2 border-b border-line px-4 py-2">
              <h2 className="text-md font-medium text-ink" data-testid="usage-drop-title">{openMeta.label}</h2>
              {openMachineName && (
                <span className="truncate text-xs text-ink-faint" data-testid="usage-drop-machine">
                  on {openMachineName}
                </span>
              )}
            </header>
            <div className="max-h-[calc(60vh/var(--text-zoom))] overflow-y-auto">
              {(groups[drop.machine ?? HERE] ?? EMPTY).signedOut.includes(drop.tool) ? (
                <SignedOutPanel tool={drop.tool} machine={drop.machine} group={groups[drop.machine ?? HERE] ?? EMPTY} redetect={() => loadOne(drop.machine, { poll: true, fresh: [drop.tool] })} />
              ) : (
                <UsagePanel key={`${drop.machine ?? ''}:${drop.tool}`} tool={drop.tool} machine={drop.machine} />
              )}
            </div>
          </div>
        </>
      )}
    </span>
  )
}

function MachineGroup({
  machineId,
  group,
  isOpen,
  show,
}: {
  machineId: string
  group: Group
  isOpen: (machine: string | null, tool: ToolName) => boolean
  show: (next: Open | null) => void
}) {
  const info = useStore((s) => s.machines[machineId])
  const donuts = useDonutPresence(group.order)
  if (!info || info.status !== 'connected' || (group.live === null && !donuts.length)) return null
  return (
    <span
      className={`cc-capsule-in ml-2 flex items-center gap-0.5 rounded-full border border-line py-0.5 pl-2 ${donuts.length ? 'pr-0.5' : 'pr-1.5'}`}
      data-testid={`usage-machine-${machineId}`}
      data-status={info.status}
    >
      <Tooltip
        testId={`usage-machine-tip-${machineId}`}
        align="right"
        content={
          <span className="block">
            <span className="block text-ink">{info.name}</span>
            {donuts.length > 0 && <span className="mt-1 block text-ink-faint">Usage on this machine</span>}
          </span>
        }
      >
        <span className="block max-w-[96px] truncate pr-0.5 text-2xs leading-body text-ink-faint">
          {info.name}
        </span>
      </Tooltip>
      {donuts.map((d) => (
        <Donut
          key={d.tool}
          tool={d.tool}
          machine={machineId}
          snap={group.snap[d.tool]}
          signedOut={group.signedOut.includes(d.tool)}
          entering={d.entering}
          leaving={d.leaving}
          active={isOpen(machineId, d.tool)}
          onClick={() => show(isOpen(machineId, d.tool) ? null : { machine: machineId, tool: d.tool })}
        />
      ))}
    </span>
  )
}

const RING_FADE =
  'transition-[opacity,color,stroke-dasharray] duration-150 ease-out motion-reduce:transition-opacity'

function Donut({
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
  onClick: () => void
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
        onClick={onClick}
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

function NoAgentMark() {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden className="shrink-0 text-ink-faint">
      <circle
        cx="12"
        cy="12"
        r="9"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeDasharray="2.2 2.6"
      />
    </svg>
  )
}

function useDonutPresence(order: ToolName[] | null): { tool: ToolName; entering: boolean; leaving: boolean }[] {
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

function SignedOutPanel({ tool, machine, group, redetect }: { tool: ToolName; machine: string | null; group: Group; redetect: () => void }) {
  const meta = useToolMeta(tool)
  return (
    <div className="px-4 py-4" data-testid="usage-signed-out">
      <ToolSetupLine
        status={group.tools.find((t) => t.name === tool)}
        label={meta.label}
        login={meta.login}
        machine={machine}
        shown
        terminal={{ login: (label, command) => notSignedIn({ label, login: command }), missing: (label) => `${label} is not installed` }}
        redetect={redetect}
        testId="usage-signed-out-line"
        className="text-sm leading-body text-ink-muted"
      />
    </div>
  )
}
