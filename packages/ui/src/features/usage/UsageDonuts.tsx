import { usePresence } from '../../components/presence.js'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useDismiss } from '../../components/useDismiss.js'
import { errorMessage, notSignedIn, type ToolName } from '@cc/protocol/client'
import { usePlatform } from '../../app/PlatformProvider.jsx'
import { useWhileVisible } from '../../app/useWhileVisible.js'
import { useStore, usageTools } from '../../store/store.js'
import { useMachineName, useToolMeta } from '../../store/selectors.js'
import { Tooltip } from '../../components/primitives.jsx'
import { UsagePanel } from './UsagePanel.jsx'
import { changedSetupTools, setupStates, signedOutTools, withLiveSetups } from '../tools/setupLine.js'
import { ToolSetupLine } from '../tools/ToolSetupLine.jsx'
import { type Snap, toSnap, type Group, HERE, POLL_MS, RETRY_MS, EMPTY, connectedIds } from './useUsageGroups.js'
import { Donut, useDonutPresence } from './Donut.jsx'

type Open = { machine: string | null; tool: ToolName }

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
