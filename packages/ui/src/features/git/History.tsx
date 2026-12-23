import { useMemo } from 'react'
import { usePlatform } from '../../app/PlatformProvider.jsx'
import { useLoad } from '../../app/useLoad.js'
import { useOpenInIde } from '../machines/remoteIde.js'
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
  const ide = useOpenInIde(projectId)
  const request = useMemo(() => ({ sha: initialSha, pick }), [initialSha, pick])
  const detail = useLoad(
    () => (request.sha ? platform.git.commitDetail({ projectId, sha: request.sha }) : null),
    [platform, projectId, request],
  )

  return (
    <div className="flex min-h-0 flex-1">
      <DiffView
        path={detail.data ? `${detail.data.files.length} files` : initialSha ? initialSha.slice(0, 7) : undefined}
        data={detail.data ? { diff: detail.data.diff, truncated: detail.data.truncated, binary: false } : null}
        failure={detail.error === null ? undefined : { what: 'the commit', error: detail.error, onRetry: () => void detail.reload() }}
        emptyHint="Pick a commit from the History list on the right"
        ide={ide}
      />
    </div>
  )
}
