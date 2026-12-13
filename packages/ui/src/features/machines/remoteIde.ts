import { errorMessage } from '@cc/protocol/client'
import { useMemo } from 'react'
import { remoteIdeSupport, remoteIdeUrl } from '@cc/core'
import { usePlatform } from '../../app/PlatformProvider.jsx'
import { useProjectMachine } from '../../store/selectors.js'
import { useStore } from '../../store/store.js'

export type RemoteIde = {
  label: string
  title: string
  open(rel: string, file?: { line?: number | null }): Promise<void>
}

export function useRemoteIde(projectId: string | null | undefined): RemoteIde | null {
  const platform = usePlatform()
  const machineId = useProjectMachine(projectId)
  const root = useStore((s) => (projectId ? s.projects[projectId]?.path : undefined))
  const machine = useStore((s) => (machineId ? s.machines[machineId] : undefined))
  const setToast = useStore((s) => s.setToast)

  return useMemo(() => {
    if (root === undefined || !machine || !remoteIdeSupport(machine).ok) return null
    return {
      label: 'Open in VS Code',
      title: `Opens it on ${machine.name} in VS Code, over Remote-SSH to ${machine.sshTarget}`,
      async open(rel, file) {
        const target = remoteIdeUrl(machine, root, rel, file)
        if (!target.ok) return setToast(`Could not open in VS Code: ${target.reason}`)
        try {
          await platform.system.openUrl(target.url)
        } catch (e) {
          setToast(`Could not open in VS Code: ${errorMessage(e)}`)
        }
      },
    }
  }, [platform, root, machine, setToast])
}
