import type { ProjectInfo } from '@cc/protocol/client'
import { useStore } from '../../../store/store.js'
import { GROUP_END } from '../layout.js'
import { TrustCard } from '../../project/TrustCard.jsx'

export function TrustAsk({ project }: { project: ProjectInfo }) {
  const answer = useStore((s) => s.answerTrustAsk)
  return (
    <div className={`mx-2 pt-1 ${GROUP_END}`}>
      <TrustCard
        project={project}
        onAnswer={(trust) => void answer(trust)}
        ids={{
          card: `trust-ask-${project.name}`,
          yes: `trust-ask-yes-${project.name}`,
          no: `trust-ask-no-${project.name}`,
          title: `trust-ask-apps-title-${project.name}`,
          apps: `trust-ask-apps-${project.name}`,
          app: (key) => `trust-ask-app-${key}`,
        }}
      />
    </div>
  )
}
