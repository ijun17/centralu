import { useState } from 'react'
import type { ProjectInfo } from '@cc/protocol/client'
import { pickFolder } from '../../app/pickFolder.js'
import { usePlatform } from '../../app/PlatformProvider.jsx'
import { Button } from '../../components/Button.jsx'
import { Fold } from '../../components/Fold.jsx'
import { useHeld } from '../../components/presence.js'
import { isFolderMissing } from '../../store/selectors.js'
import { useStore } from '../../store/store.js'
import { RemoteFolderDialog } from '../machines/RemoteFolderDialog.jsx'

export function FolderMissing({ projectId, className }: { projectId: string; className?: string }) {
  const project = useStore((s) => s.projects[projectId])
  const missing = useStore((s) => isFolderMissing(s, projectId))
  const path = useHeld(missing ? project?.path : null)
  return project && (
    <Fold open={missing} className={className}>
      <div className="rounded-md border border-line px-2.5 py-2 text-xs leading-body text-ink-muted" role="group" aria-label={`${project.name}: folder not found`} data-testid={`folder-missing-${project.name}`}>
        <p className="text-sm text-ink">Folder not found</p>
        <p className="mt-1 mb-2 break-words">{path} was moved, renamed or deleted.</p>
        <ChooseFolderButton project={project} />
      </div>
    </Fold>
  )
}

export function ChooseFolderButton({ project }: { project: ProjectInfo }) {
  const platform = usePlatform()
  const [picking, setPicking] = useState(false)
  const pick = async () => {
    setPicking(true)
    if (project.machine) return
    await pickFolder(platform, (path) => useStore.getState().setProjectFolder(project.id, path))
    setPicking(false)
  }
  return (
    <>
      <Button size="sm" className="shrink-0" disabled={picking} onClick={() => void pick()} data-testid="choose-folder">
        Choose folder…
      </Button>
      {picking && project.machine && <RemoteFolderDialog machine={project.machine} project={project} onClose={() => setPicking(false)} />}
    </>
  )
}
