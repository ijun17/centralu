import { Changes } from './Changes.jsx'
import { History } from './History.jsx'
import { Branches } from './Branches.jsx'

type SubTab = 'changes' | 'history' | 'branches'

export function GitPanel({
  projectId,
  initialPath,
  initialStaged,
  initialSha,
  initialSub,
  pick,
}: {
  projectId: string
  initialPath?: string | null
  initialStaged?: boolean
  initialSha?: string | null
  initialSub?: SubTab
  pick: number
}) {
  const sub: SubTab = initialSub ?? 'changes'

  return (
    <section className="flex min-h-0 flex-1 flex-col" data-testid="git-panel">
      {sub === 'changes' && (
        <Changes projectId={projectId} initialPath={initialPath} initialStaged={initialStaged} pick={pick} />
      )}
      {sub === 'history' && <History projectId={projectId} initialSha={initialSha} pick={pick} />}
      {sub === 'branches' && <Branches projectId={projectId} />}
    </section>
  )
}
