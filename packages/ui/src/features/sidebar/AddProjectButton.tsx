import { errorMessage } from '@cc/protocol/client'
import { useRef, useState } from 'react'
import { usePlatform } from '../../app/PlatformProvider.jsx'
import { useStore } from '../../store/store.js'
import { FolderPlusIcon } from '../../components/icons.jsx'
import { IconButton } from '../../components/IconButton.jsx'
import { AddRemoteProjectDialog } from '../machines/AddRemoteProjectDialog.jsx'
import { AddProjectMachines } from './menus/AddProjectMachines.jsx'

export function AddProjectButton() {
  const machineIds = useStore((s) => Object.keys(s.machines).join(','))
  const machines = machineIds ? machineIds.split(',') : []
  const [addingOn, setAddingOn] = useState<string | null>(null)
  const [choosing, setChoosing] = useState(false)
  const addAnchor = useRef<HTMLSpanElement>(null)
  const platform = usePlatform()
  const [adding, setAdding] = useState(false)
  const pickHere = async () => {
    setAdding(true)
    try {
      const picked = await platform.system.pickDirectory()
      if (picked) await useStore.getState().addProject(picked)
    } catch (e) {
      useStore.getState().setToast(errorMessage(e))
    } finally {
      setAdding(false)
    }
  }

  return (
    <>
      <span ref={addAnchor} className="-my-0.5 flex">
        <IconButton
          label="Add a folder as a project"
          onClick={() => {
            if (machines.length > 0) setChoosing((v) => !v)
            else void pickHere()
          }}
          disabled={adding}
          haspopup={machines.length > 0 ? 'menu' : undefined}
          testId="add-project"
          align="right"
        >
          <FolderPlusIcon size={18} />
        </IconButton>
      </span>
      <AddProjectMachines
        open={choosing}
        machines={machines}
        anchorEl={addAnchor.current}
        onClose={() => setChoosing(false)}
        onPick={(machine) => {
          setChoosing(false)
          if (machine) setAddingOn(machine)
          else void pickHere()
        }}
      />
      {addingOn && <AddRemoteProjectDialog machine={addingOn} onClose={() => setAddingOn(null)} />}
    </>
  )
}
