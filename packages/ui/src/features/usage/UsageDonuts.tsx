import { Popover } from '../../components/Popover.jsx'
import { useHeld } from '../../components/presence.js'
import { useEffect, useRef, useState } from 'react'
import { notSignedIn, type ToolName } from '@cc/protocol/client'
import { useStore, usageTools } from '../../store/store.js'
import { useMachineName, useToolMeta } from '../../store/selectors.js'
import { Tooltip } from '../../components/primitives.jsx'
import { UsagePanel } from './UsagePanel.jsx'
import { ToolSetupLine } from '../tools/ToolSetupLine.jsx'
import { EMPTY, HERE, useUsageGroups, type Group } from './useUsageGroups.js'
import { Donut, useDonutPresence } from './Donut.jsx'

type Open = { machine: string | null; tool: ToolName; donut?: HTMLElement }

export function UsageDonuts() {
  const usageOpen = useStore((s) => s.usageOpen)
  const toggleUsage = useStore((s) => s.toggleUsage)
  const connection = useStore((s) => s.connection)
  const offline = connection !== 'connected'
  const machineOrder = useStore((s) => Object.keys(s.machines).join(','))
  const machineIds = machineOrder ? machineOrder.split(',') : []
  const { groups, loadOne } = useUsageGroups()
  const [open, setOpen] = useState<Open | null>(null)
  const donutsRef = useRef<HTMLSpanElement>(null)
  const drop = useHeld(open)
  const openMeta = useToolMeta(drop?.tool ?? '')
  const openMachineName = useMachineName(drop?.machine)
  const live = groups[HERE]?.live ?? null
  const here = groups[HERE] ?? EMPTY
  const hereDonuts = useDonutPresence(here.live === null ? null : here.order)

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
    if (next) void loadOne(next.machine, { poll: true, fresh: [next.tool] })
  }
  const isOpen = (machine: string | null, tool: ToolName) => open?.machine === machine && open.tool === tool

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
    <span ref={donutsRef} className="flex items-center gap-0.5" data-testid="usage-donuts">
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
          onClick={(donut) => show(isOpen(null, d.tool) ? null : { machine: null, tool: d.tool, donut })}
        />
      ))}
      {machineIds.map((id) => (
        <MachineGroup key={id} machineId={id} group={groups[id] ?? EMPTY} isOpen={isOpen} show={show} />
      ))}

      {drop && (
        <Popover
          open={open !== null}
          onClose={() => show(null)}
          anchor={donutsRef}
          trigger={drop.donut}
          closeOnBlur="into-frame"
          align="right"
          role="dialog"
          label={openMachineName ? `${openMeta.label} usage on ${openMachineName}` : `${openMeta.label} usage`}
          testId="usage-drop"
          className="w-[420px] max-w-[calc(92vw/var(--text-zoom))]"
        >
          <header className="-mx-1 flex items-center gap-2 border-b border-line px-4 pb-2 pt-1">
            <h2 className="text-md font-medium text-ink" data-testid="usage-drop-title">{openMeta.label}</h2>
            {openMachineName && (
              <span className="truncate text-xs text-ink-faint" data-testid="usage-drop-machine">
                on {openMachineName}
              </span>
            )}
          </header>
          <div className="-mx-1 max-h-[calc(60vh/var(--text-zoom))] overflow-y-auto">
            {(groups[drop.machine ?? HERE] ?? EMPTY).signedOut.includes(drop.tool) ? (
              <SignedOutPanel tool={drop.tool} machine={drop.machine} group={groups[drop.machine ?? HERE] ?? EMPTY} redetect={() => loadOne(drop.machine, { poll: true, fresh: [drop.tool] })} />
            ) : (
              <UsagePanel key={`${drop.machine ?? ''}:${drop.tool}`} tool={drop.tool} machine={drop.machine} />
            )}
          </div>
        </Popover>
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
          onClick={(donut) => show(isOpen(machineId, d.tool) ? null : { machine: machineId, tool: d.tool, donut })}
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

function SignedOutPanel({ tool, machine, group, redetect }: { tool: ToolName; machine: string | null; group: Group; redetect: () => Promise<void> }) {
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
