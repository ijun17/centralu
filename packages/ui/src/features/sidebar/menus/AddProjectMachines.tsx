import { useStore } from '../../../store/store.js'
import { MachineStatusMark } from '../../machines/MachineStatusMark.jsx'
import { RowMenu } from '../../../components/RowMenu.jsx'
import { MenuItem } from '../../../components/Menu.jsx'

export function AddProjectMachines({
  open,
  machines,
  anchorEl,
  onClose,
  onPick,
}: {
  open: boolean
  machines: string[]
  anchorEl: HTMLElement | null
  onClose: () => void
  onPick: (machine: string | null) => void
}) {
  const info = useStore((s) => s.machines)
  return (
    <RowMenu open={open} anchorEl={anchorEl} testId="add-project-machines" onClose={onClose}>
      <MenuItem label="This computer" onClick={() => onPick(null)} testId="add-project-on-local" />
      {machines.map((m) => {
        const machine = info[m]
        const name = machine?.name ?? m
        const connected = machine?.status === 'connected'
        return (
          <MenuItem
            key={m}
            label={name}
            onClick={() => onPick(m)}
            testId={`add-project-on-${m}`}
            disabled={!connected}
            title={connected ? `Add a project on ${name}` : `${name} is not connected`}
            trailing={machine && <MachineStatusMark status={machine.status} testId={`add-project-status-${m}`} />}
          />
        )
      })}
    </RowMenu>
  )
}
