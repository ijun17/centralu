import { goalStatusWords, isAssistantKind, type TurnStop } from '@cc/protocol/client'
import type { DragEvent, ReactNode } from 'react'
import type { PaneSession } from '../../store/selectors.js'
import { formatWhen } from '../../app/format.js'
import { useStore } from '../../store/store.js'
import { projectLabelOf } from '../../store/names.js'
import { CrownIcon, RestartIcon, StepIcon } from '../../components/icons.jsx'
import { IconButton } from '../../components/IconButton.jsx'
import { DragRegion } from '../../components/DragRegion.jsx'
import { NameAndNote } from '../../components/NameAndNote.jsx'
import { RunMenu } from './RunMenu.jsx'
import { BackgroundTasksBadge } from './BackgroundTasks.jsx'
import { AgentVersionNotice } from './AgentVersionNotice.jsx'
import { SessionMachineTag } from '../machines/MachineTag.jsx'
import { SubagentSteps } from './chat-rows/ChatRow.jsx'
import { SessionHeaderMenu } from './SessionHeaderMenu.jsx'
import { ReplacingMark } from './ReplacingMark.jsx'

export function SessionHeader({
  session,
  projectRoot,
  runOpen,
  setRunOpen,
  headerExtra,
  headerDrag,
  stop,
}: {
  session: PaneSession
  projectRoot: string | null
  runOpen: boolean
  setRunOpen: (open: boolean) => void
  headerExtra?: ReactNode
  headerDrag?: (e: DragEvent<HTMLElement>) => void
  stop: TurnStop | null
}) {
  const restart = useStore((s) => s.restartSession)
  const restarting = useStore((s) => !!s.resuming[session.id])
  const noteSaysTime = (stop?.kind === 'wait' && stop.interruption.autoContinue?.at !== undefined) || (stop?.kind === 'stopped' && stop.resetAt !== undefined)
  const limitResets = session.limit?.resumeAt && !session.limit.credits && !noteSaysTime ? session.limit.resumeAt : null
  const noteSaysLimit = (stop?.kind === 'wait' ? stop.interruption.reason : stop?.kind === 'stopped' && stop.reason) === 'limit'
  const limit = session.limit?.usedPercent != null || limitResets || !noteSaysLimit ? session.limit : null

  const limitText = limit && `Limit ${limit.usedPercent != null ? `${limit.usedPercent}%` : 'reached'}${limitResets ? ` · resets ${formatWhen(new Date(limitResets))}` : ''}`

  const HEADER = 'flex h-header shrink-0 items-center gap-2.5 border-b border-line-chrome px-4'
  const header = (
    <>
      {isAssistantKind(session.kind) && (
        <span className="flex shrink-0 text-ink-muted" data-testid="session-header-crown">
          <CrownIcon size={14} />
        </span>
      )}
      <chat-name className="flex min-w-0">
        <h1 className="truncate text-md font-medium text-ink" data-testid="session-name">
          {session.name}
        </h1>
      </chat-name>
      <ReplacingMark sessionId={session.id} />

      <SessionMachineTag sessionId={session.id} testId="session-machine" />

      {limitText && (
        <span className="readout line-clamp-2 text-xs leading-tight text-ink-muted" title={limitText} data-testid="limit-badge">
          {limitText}
        </span>
      )}

      {session.goal && (
        <span
          className="readout shrink-0 rounded-md border border-line px-1.5 text-2xs text-ink-muted"
          data-testid="goal-badge"
          title={`${session.goal.objective}${session.goal.reason ? `\n\n${session.goal.reason}` : ''}`}
        >
          GOAL
          {session.goal.iterations != null ? ` · ${session.goal.iterations}` : ''}
          {session.goal.status !== 'active' ? ` · ${goalStatusWords(session.goal.status)}` : ''}
        </span>
      )}

      <BackgroundTasksBadge
        sessionId={session.id}
        tasks={session.backgroundTasks}
        renderSteps={(callId) => (
          <SubagentSteps sessionId={session.id} callId={callId} projectRoot={projectRoot} projectId={session.projectId} />
        )}
      />

      <AgentVersionNotice session={session} />

      <chat-actions className="ml-auto flex shrink-0 items-center gap-2">
        <SessionHeaderMenu session={session} />
        {session.projectId && <RunMenu projectId={session.projectId} open={runOpen} onOpenChange={setRunOpen} />}
        <IconButton
          label={restarting ? 'Restarting the agent…' : 'Restart agent (chat history is kept)'}
          onClick={() => void restart(session.id)}
          disabled={restarting}
          testId="restart-session"
          align="right"
        >
          <span
            className={restarting ? 'cc-spin block' : 'block'}
            data-testid={restarting ? 'restart-spinning' : undefined}
          >
            <RestartIcon />
          </span>
        </IconButton>
        {headerExtra}
      </chat-actions>
    </>
  )

  return headerDrag ? (
    <chat-header
      className={`${HEADER} cursor-grab active:cursor-grabbing`}
      draggable={!runOpen}
      onDragStart={headerDrag}
      data-testid="pane-header"
    >
      {header}
    </chat-header>
  ) : (
    <DragRegion as="chat-header" className={HEADER} testId="pane-header">
      {header}
    </DragRegion>
  )
}

export function CompactHeader({ name, projectId = null, onBack, actions }: { name: string; projectId?: string | null; onBack?: () => void; actions: ReactNode }) {
  const project = useStore((s) => projectLabelOf(s.projects, projectId))
  return (
    <div className={`flex h-header shrink-0 items-center border-b border-line-chrome pr-4 ${onBack ? 'gap-1.5 pl-2' : 'gap-2.5 pl-4'}`} data-testid="pane-header-compact">
      {onBack && (
        <span className="flex shrink-0">
          <IconButton label="Back to the list" onClick={onBack} testId="pane-back">
            <StepIcon dir={-1} />
          </IconButton>
        </span>
      )}
      <NameAndNote>
        <h2 className="text-md font-medium text-ink" title={name} data-testid="pane-compact-name">
          {name}
        </h2>
        {project && (
          <span className="text-xs text-ink-faint" data-testid="pane-compact-project">
            {project}
          </span>
        )}
      </NameAndNote>
      <span className="ml-auto flex shrink-0 items-center gap-1.5 whitespace-nowrap">{actions}</span>
    </div>
  )
}
