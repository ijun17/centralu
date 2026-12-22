import { useEffect, useRef, useState } from 'react'
import { errorMessage, type GitFileStatus } from '@cc/protocol/client'
import { usePlatform } from '../../app/PlatformProvider.jsx'
import { useLoad } from '../../app/useLoad.js'
import { useStore } from '../../store/store.js'
import { useProjectMachine } from '../../store/selectors.js'
import { useRemoteIde } from '../machines/remoteIde.js'
import { DiffView } from './DiffView.jsx'

export function Changes({
  projectId,
  initialPath,
  initialStaged,
  pick,
}: {
  projectId: string
  initialPath?: string | null
  initialStaged?: boolean
  pick: number
}) {
  const platform = usePlatform()
  const setToast = useStore((s) => s.setToast)
  const openFile = useStore((s) => s.openFile)
  const remote = useProjectMachine(projectId) !== null
  const remoteIde = useRemoteIde(projectId)
  const [selected, setSelected] = useState<GitFileStatus | null>(null)
  const diff = useLoad(
    () => (selected ? platform.git.diff(projectId, selected.path, selected.staged) : null),
    [platform, projectId, selected],
  )

  const opened = useRef(-1)
  useEffect(() => {
    if (!initialPath || opened.current === pick) return
    opened.current = pick
    let alive = true
    void platform.git
      .status(projectId)
      .then((files) => {
        if (!alive) return
        const hit = files.find(
          (f) => f.path === initialPath && (initialStaged === undefined || f.staged === initialStaged),
        )
        if (hit) setSelected(hit)
      })
      .catch((e: unknown) => alive && setToast(`Could not load diff: ${errorMessage(e)}`))
    return () => {
      alive = false
    }
  }, [pick, initialPath, initialStaged, platform, projectId, setToast])

  return (
    <div className="flex min-h-0 flex-1">
      <DiffView
        path={selected?.path}
        data={diff.data ?? null}
        failure={diff.error === null ? undefined : { what: 'the diff', error: diff.error, onRetry: () => void diff.reload() }}
        emptyHint="Pick a file from the Changes list on the right"
        onOpenInIde={
          remote
            ? remoteIde
              ? async ({ line }) => {
                  if (selected) await remoteIde.open(selected.path, { line })
                }
              : undefined
            : async ({ line }) => {
                if (selected) {
                  try {
                    const { path } = await platform.fs.resolve(projectId, selected.path)
                    await platform.system.openInIde(path, line)
                  } catch (e) {
                    setToast(`Could not open in IDE: ${errorMessage(e)}`)
                  }
                }
              }
        }
        onOpenViewer={selected ? () => openFile(selected.path) : undefined}
        ide={remoteIde ?? undefined}
      />
    </div>
  )
}
