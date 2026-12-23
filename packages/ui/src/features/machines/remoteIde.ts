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

export type OpenInIde = {
  label: string
  title?: string
  open(file: string | null, line?: number): Promise<void>
}

export function useOpenInIde(projectId: string, sessionId?: string | null): OpenInIde | null {
  const platform = usePlatform()
  const elsewhere = useProjectMachine(projectId) !== null
  const remote = useRemoteIde(projectId)
  const setToast = useStore((s) => s.setToast)
  if (elsewhere && !remote) return null
  const open = async (file: string, line?: number) => {
    if (remote) return remote.open(file, { line })
    try {
      const { path } = await platform.fs.resolve({ projectId, path: file, sessionId: sessionId ?? undefined })
      await platform.system.openInIde(path, line)
    } catch (e) {
      setToast(`Could not open in IDE: ${errorMessage(e)}`)
    }
  }
  return {
    label: remote?.label ?? 'Open in IDE',
    title: remote?.title,
    open: async (file, line) => (file ? open(file, line) : setToast('Could not tell which file this line belongs to')),
  }
}
