import { useEffect } from 'react'
import type { ApprovalDetail } from '@cc/protocol/client'
import { agentStartQuestion, approvalNotes, centraluUpdateQuestion, projectAccessQuestion, projectCardText, projectCreateQuestion } from '@cc/core'
import { pathText } from '../../app/format.js'
import { inFlightKey, useStore } from '../../store/store.js'
import { useShortcut } from '../../app/shortcut.js'
import { isTyping } from '../../app/keys.js'
import { Button } from '../../components/Button.jsx'
import { Kbd } from '../../components/primitives.jsx'
import { WaitingCard, WaitingFooter, type CardFacts } from '../../components/WaitingCard.jsx'
import { approvalCardCovered, approvalKeyAction, APPROVAL_COMBOS, composerOf, useComposerFocused, type Answer, type AnswerKeys, BARE_KEYS } from './approvalKeys.js'

export function ApprovalCard({
  sessionId,
  requestId,
  detail,
  facts,
  waits,
  settled = true,
}: {
  sessionId: string
  requestId: string
  detail: ApprovalDetail
  facts: CardFacts
  waits?: (pressedAt: number) => boolean
  settled?: boolean
}) {
  const respond = useStore((s) => s.respondApproval)
  const busy = useStore((s) => !!s.approvalsInFlight[inFlightKey(sessionId, requestId)])
  const sc = useShortcut()
  const inComposer = useComposerFocused(sessionId)
  const keys: AnswerKeys = inComposer
    ? {
        allow: sc(...APPROVAL_COMBOS.allow),
        deny: sc(...APPROVAL_COMBOS.deny),
      }
    : BARE_KEYS

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const st = useStore.getState()
      const action = approvalKeyAction(e, {
        typing: isTyping(e),
        covered: approvalCardCovered(st, sessionId),
        inComposer: composerOf(e.target) === sessionId,
      })
      if (!action) return
      if (waits?.(e.timeStamp)) return e.preventDefault()
      void respond(sessionId, requestId, action)
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [sessionId, requestId, waits, respond])

  const card = { facts, busy, settled, keys, onAnswer: (decision: Answer) => void respond(sessionId, requestId, decision) }
  if (detail.kind === 'project_create') return <ProjectCreateCard detail={detail} {...card} />
  if (detail.kind === 'project_add') return <ProjectAddCard detail={detail} {...card} />

  return (
    <WaitingCard
      facts={facts}
      testId="approval-card"
      keys={inComposer ? 'composer' : 'bare'}
      subtitle="Agent is blocked, waiting"
    >
      <card-body className="block">
        <pre
          className="mt-2 whitespace-pre-wrap break-words px-3 font-mono text-sm leading-body text-ink"
          data-testid="approval-detail"
        >
          {detailText(detail)}
        </pre>
      </card-body>

      <AnswerFooter {...card} />
    </WaitingCard>
  )
}

type ProjectCardProps<K extends 'project_create' | 'project_add'> = {
  detail: Extract<ApprovalDetail, { kind: K }>
  facts: CardFacts
  busy: boolean
  settled: boolean
  keys: AnswerKeys
  onAnswer: (decision: Answer) => void
}

function NameOnMachine({ name, machine }: { name: string; machine: string | null }) {
  return (
    <>
      {name}
      {machine ? (
        <>
          {' '}
          on{' '}
          <span data-testid="approval-machine">
            {machine}
          </span>
        </>
      ) : null}
    </>
  )
}

function ProjectCreateCard({ detail, facts, busy, settled, keys, onAnswer }: ProjectCardProps<'project_create'>) {
  const text = projectCardText(detail)
  return (
    <WaitingCard
      facts={facts}
      testId="approval-card"
      keys={keys === BARE_KEYS ? 'bare' : 'composer'}
      subtitle="The Assistant wants to make a new project, and waits"
    >
      <card-body className="block">
        <p className="mt-2 px-3 text-md leading-body text-ink" data-testid="approval-detail">
          {detail.source ? 'Clone a repository as the new project' : 'Make a new project'}{' '}
          <NameOnMachine name={text.name} machine={text.machine} />
          ?
        </p>
        {detail.source && (
          <p
            className="mt-1 break-all px-3 font-mono text-xs leading-body text-ink"
            data-testid="approval-source"
          >
            {detail.source.git}
            {text.branch ? ` (branch ${text.branch})` : ''}
          </p>
        )}
        <p
          className="mt-1 break-all px-3 font-mono text-xs leading-body text-ink-muted"
          data-testid="approval-path"
        >
          {detail.source ? 'into ' : ''}
          {pathText(detail.path)}
        </p>
        <p className="mt-1 px-3 text-xs leading-body text-ink-faint">
          {text.note}
        </p>
      </card-body>
      <AnswerFooter allowLabel="Create" keys={keys} busy={busy} settled={settled} onAnswer={onAnswer} />
    </WaitingCard>
  )
}

function ProjectAddCard({ detail, facts, busy, settled, keys, onAnswer }: ProjectCardProps<'project_add'>) {
  const found = !detail.exists ? 'Nothing is there' : detail.folder ? 'A folder that exists' : 'Not a folder'
  const text = projectCardText(detail)
  return (
    <WaitingCard
      facts={facts}
      testId="approval-card"
      keys={keys === BARE_KEYS ? 'bare' : 'composer'}
      subtitle="The Assistant wants to add a folder as a project, and waits"
    >
      <card-body className="block">
        <p className="mt-2 px-3 text-md leading-body text-ink" data-testid="approval-detail">
          Add the folder <NameOnMachine name={text.name} machine={text.machine} />{' '}
          as a project?
        </p>
        <p className="mt-1 break-all px-3 font-mono text-xs leading-body text-ink-muted" data-testid="approval-path">
          {pathText(detail.path)}
        </p>
        <p className="mt-1 px-3 text-xs leading-body text-ink" data-testid="approval-found">
          {found}
        </p>
        <p className="mt-1 px-3 text-xs leading-body text-ink-faint">
          It is added to the sidebar as Add project adds a folder, not trusted until you trust it. Nothing is added unless you
          choose Add.
        </p>
      </card-body>
      <AnswerFooter allowLabel="Add" keys={keys} busy={busy} settled={settled} onAnswer={onAnswer} />
    </WaitingCard>
  )
}

export function detailText(d: ApprovalDetail): string {
  const notes = approvalNotes(d)
  if (d.kind === 'command') return [d.command, pathText(d.cwd), ...notes].filter((line) => line !== '').join('\n')
  if (d.kind === 'file_edit') return `${pathText([d.path, ...notes].join('\n'))}\n\n${d.diffPreview}`
  if (d.kind === 'project_access') return projectAccessQuestion(d)
  if (d.kind === 'project_create') return projectCreateQuestion(d)
  if (d.kind === 'project_add') return d.text
  if (d.kind === 'agent_start') return agentStartQuestion(d)
  if (d.kind === 'centralu_update') return centraluUpdateQuestion(d)
  return d.raw
}

function AnswerFooter({
  allowLabel = 'Allow',
  keys,
  busy,
  settled,
  onAnswer,
}: {
  allowLabel?: string
  keys: AnswerKeys
  busy: boolean
  settled: boolean
  onAnswer: (decision: Answer) => void
}) {
  const answer = (decision: Answer, label: string) => (
    <Button
      shape="answer"
      keyHint={<Kbd live>{keys[decision]}</Kbd>}
      disabled={!settled}
      aria-disabled={busy || undefined}
      className="aria-disabled:opacity-50"
      onClick={() => onAnswer(decision)}
      data-testid={`approve-${decision}`}
    >
      {label}
    </Button>
  )
  return (
    <WaitingFooter>
      <allow-button className="flex">{answer('allow', allowLabel)}</allow-button>
      <deny-button className="flex">{answer('deny', 'Deny')}</deny-button>
    </WaitingFooter>
  )
}
