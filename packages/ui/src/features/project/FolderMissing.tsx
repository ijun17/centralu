import { useEffect } from 'react'
import type { ProjectInfo } from '@cc/protocol/client'
import type { Platform } from '@cc/platform/ports'
import { pathText } from '../../app/format.js'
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
        <p className="mt-1 mb-2 break-words">{path && pathText(path)} was moved, renamed or deleted.</p>
        <ChooseFolderButton project={project} />
      </div>
    </Fold>
  )
}

const choosing = (projectId: string | null) => useStore.setState({ choosingFolder: projectId })

export async function chooseFolder(platform: Platform, project: ProjectInfo): Promise<void> {
  choosing(project.id)
  if (project.machine) return
  await pickFolder(platform, (path) => useStore.getState().setProjectFolder(project.id, path))
  choosing(null)
}

export function ChooseFolder() {
  const id = useStore((s) => s.choosingFolder)
  const project = useStore((s) => (id ? s.projects[id] : undefined))
  const gone = id !== null && !project
  useEffect(() => {
    if (gone) choosing(null)
  }, [gone])
  return project?.machine ? <RemoteFolderDialog machine={project.machine} project={project} onClose={() => choosing(null)} /> : null
}

export function ChooseFolderButton({ project }: { project: ProjectInfo }) {
  const platform = usePlatform()
  const busy = useStore((s) => s.choosingFolder !== null)
  return (
    <Button size="sm" className="shrink-0 aria-disabled:opacity-50" aria-disabled={busy || undefined} onClick={() => void (busy || chooseFolder(platform, project))} data-testid="choose-folder">
      Choose folder…
    </Button>
  )
}
