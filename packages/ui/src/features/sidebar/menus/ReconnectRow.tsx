import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { machineProblem } from '@cc/core'
import { useStore } from '../../../store/store.js'
import { giveFocusBack } from '../../../components/focusReturn.js'
import { MenuDivider, MenuItem } from '../../../components/Menu.jsx'
import { menuTrigger, type RowMenuAnchor } from '../../../components/RowMenu.jsx'
import { connectAction, isTrying } from '../../machines/connectAction.js'

export function ReconnectRow({
  machine,
  projectName,
  anchorEl,
  onClose,
}: {
  machine: string
  projectName: string
  anchorEl: RowMenuAnchor
  onClose: () => void
}) {
  const resultId = useId()
  const info = useStore((s) => s.machines[machine])
  const [pressed, setPressed] = useState(false)
  const [began, setBegan] = useState(false)
  const stop = useRef<(() => void) | null>(null)
  useEffect(() => () => stop.current?.(), [])
  const status = info?.status
  useEffect(() => {
    if (pressed && status === 'connected') onClose()
  }, [pressed, status, onClose])
  const gone = !info || status === 'connected'
  const shown = useRef(false)
  useLayoutEffect(() => {
    if (!gone) {
      shown.current = true
      return
    }
    if (shown.current && (!document.activeElement || document.activeElement === document.body)) giveFocusBack(menuTrigger(anchorEl))
    shown.current = false
  }, [gone, anchorEl])
  if (!info || gone) return null
  const busy = !!info.operation
  const trying = isTrying(status)
  const action = connectAction(status ?? 'unreachable')
  const problem = pressed && began && !trying ? machineProblem(info) : null
  return (
    <>
      <MenuItem
        label={trying ? 'Connecting…' : action.label}
        title={busy ? 'Wait for the change under way there to finish' : trying ? undefined : action.title}
        disabled={busy}
        pending={trying}
        describedBy={problem ? resultId : undefined}
        onClick={() => {
          stop.current?.()
          setPressed(true)
          setBegan(false)
          stop.current = useStore.subscribe((s) => {
            if (isTrying(s.machines[machine]?.status)) setBegan(true)
          })
          void useStore.getState().reconnectMachine(machine)
        }}
        testId={`reconnect-${projectName}`}
      />
      <div
        id={resultId}
        aria-live="polite"
        className={problem ? 'px-2 pb-1.5 text-xs leading-body text-ink-muted' : undefined}
        data-testid={`reconnect-result-${projectName}`}
      >
        {problem && (
          <>
            Could not connect: {problem.title}
            {problem.fix ? `. ${problem.fix}` : ''}
            {problem.more ? `. ${problem.more}` : ''}
          </>
        )}
      </div>
      <MenuDivider />
    </>
  )
}
