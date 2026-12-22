import { useMemo } from 'react'
import { errorMessage } from '@cc/protocol/client'
import { usePlatform } from '../../app/PlatformProvider.jsx'
import { useLoad } from '../../app/useLoad.js'
import { useStore } from '../../store/store.js'
import { useProjectMachine } from '../../store/selectors.js'
import { useRemoteIde } from '../machines/remoteIde.js'
import { DiffView } from './DiffView.jsx'

export function History({
  projectId,
  initialSha,
  pick,
}: {
  projectId: string
  initialSha?: string | null
  pick: number
}) {
  const platform = usePlatform()
  const setToast = useStore((s) => s.setToast)
  const remote = useProjectMachine(projectId) !== null
  const remoteIde = useRemoteIde(projectId)
  const request = useMemo(() => ({ sha: initialSha, pick }), [initialSha, pick])
  const detail = useLoad(
    () => (request.sha ? platform.git.commitDetail(projectId, request.sha) : null),
    [platform, projectId, request],
  )

  return (
    <div className="flex min-h-0 flex-1">
      <DiffView
        path={detail.data ? `${detail.data.files.length} files` : initialSha ? initialSha.slice(0, 7) : undefined}
        data={detail.data ? { diff: detail.data.diff, truncated: detail.data.truncated, binary: false } : null}
        failure={detail.error === null ? undefined : { what: 'the commit', error: detail.error, onRetry: () => void detail.reload() }}
        emptyHint="Pick a commit from the History list on the right"
        onOpenInIde={
          remote
            ? remoteIde
              ? async ({ file, line }) => {
                  if (!file) return setToast('Could not tell which file this line belongs to')
                  await remoteIde.open(file, { line })
                }
              : undefined
            : async ({ file, line }) => {
                if (!file) {
                  setToast('Could not tell which file this line belongs to')
                  return
                }
                try {
                  const { path } = await platform.fs.resolve(projectId, file)
                  await platform.system.openInIde(path, line)
                } catch (e) {
                  setToast(`Could not open in IDE: ${errorMessage(e)}`)
                }
              }
        }
        ide={remoteIde ?? undefined}
      />
    </div>
  )
}
