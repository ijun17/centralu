import { forwardRef, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from 'react'
import { machineAway } from '@cc/core'
import { useStore } from '../../store/store.js'
import { useMachineName } from '../../store/selectors.js'
import { MachineMenu } from './MachineMenu.jsx'

const CHIP = 'shrink-0 truncate rounded-md border border-line bg-surface-raised px-1 text-2xs leading-body text-ink-faint'

export function MachineTag({ machine, testId, className = '' }: { machine: string | null | undefined; testId?: string; className?: string }) {
  const name = useMachineName(machine)
  if (!name) return null
  return (
    <span
      className={`${CHIP} ${className}`}
      data-testid={testId}
      data-machine={machine ?? undefined}
      title={`Runs on ${name}`}
    >
      {name}
    </span>
  )
}

const BADGE = 'shrink-0 truncate rounded-md border border-line bg-surface-raised px-1 pb-0.5 pt-px text-2xs leading-none text-ink max-w-24'

export function MachineBadge({
  machine,
  testId,
  className = '',
  style,
}: {
  machine: string
  testId?: string
  className?: string
  style?: CSSProperties
}) {
  const info = useStore((s) => s.machines[machine])
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLButtonElement>(null)
  const name = info?.name ?? machine
  const status = info?.status ?? 'unknown'
  const connected = !machineAway(info)
  return (
    <>
      <button
        ref={ref}
        type="button"
        className={`${BADGE} ${connected ? '' : 'border-dashed'} ${className}`}
        style={style}
        title={info === undefined ? name : connected ? `${name} — ${info.sshTarget}` : `${name} is not connected${info?.error ? ` — ${info.error}` : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        data-testid={testId}
        data-machine={machine}
        data-status={status}
        onClick={() => setOpen((v) => !v)}
      >
        {!connected && <span className="mr-1 inline-block size-1 -translate-y-px rounded-full bg-current align-middle" aria-hidden />}
        {name}
      </button>
      <MachineMenu open={open} machine={machine} anchorEl={ref.current} onClose={() => setOpen(false)} />
    </>
  )
}

export function NameBadge({ name, testId, className = '' }: { name: string; testId?: string; className?: string }) {
  return (
    <span className={`${BADGE} ${className}`} title={name} data-testid={testId}>
      {name}
    </span>
  )
}

export function useBadgePlace(): { ref: RefObject<HTMLSpanElement | null>; at: { left: number; top: number } | null } {
  const ref = useRef<HTMLSpanElement>(null)
  const [at, setAt] = useState<{ left: number; top: number } | null>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const place = () => setAt((was) => (was && was.left === el.offsetLeft && was.top === el.offsetTop ? was : { left: el.offsetLeft, top: el.offsetTop }))
    place()
    const watch = new ResizeObserver(place)
    if (el.parentElement) watch.observe(el.parentElement)
    watch.observe(el)
    return () => watch.disconnect()
  })
  return { ref, at }
}

export const MachineBadgePlaceholder = forwardRef<HTMLSpanElement, { machine: string }>(function MachineBadgePlaceholder({ machine }, ref) {
  const name = useMachineName(machine)
  return (
    <span ref={ref} aria-hidden className={`${BADGE} invisible`}>
      {name}
    </span>
  )
})

export function SessionMachineTag({ sessionId, testId, className }: { sessionId: string; testId?: string; className?: string }) {
  const machine = useStore((s) => s.sessions[sessionId]?.machine ?? null)
  return <MachineTag machine={machine} testId={testId} className={className} />
}
