import { useEffect, useState } from 'react'
import {
  alwaysAllowKey,
  isCentraluApply,
  isMachineChange,
  isAssistantChange,
  isAppCall,
  isUnknownCard,
  SESSION_HANDOFF,
  sessionOnlyAlways,
  type ApprovalDetail,
} from '@cc/protocol/client'
import {
  agentStartNote,
  agentStartQuestion,
  approvalNotes,
  centraluUpdateQuestion,
  projectAccessNotes,
  projectAccessQuestion,
  projectCardText,
  projectCreateQuestion,
} from '@cc/core'
import { inFlightKey, useStore } from '../../store/store.js'
import { isCovered, type CoveringLayers } from '../../store/layers.js'
import { useShortcut } from '../../app/shortcut.js'
import { composingKey, isTextEntry, letterOf } from '../../app/keys.js'
import { Kbd } from '../../components/primitives.jsx'
import { WaitingCard, WaitingFooter } from '../../components/WaitingCard.jsx'

export function ApprovalCard({
  sessionId,
  requestId,
  detail,
}: {
  sessionId: string
  requestId: string
  detail: ApprovalDetail
}) {
  const respond = useStore((s) => s.respondApproval)
  const busy = useStore((s) => !!s.approvalsInFlight[inFlightKey(sessionId, requestId)])
  const sc = useShortcut()
  const inComposer = useComposerFocused(sessionId)
  const updateCard = sessionOnlyAlways(detail)
  const canAlways = offersAlways(detail)
  const keys: AnswerKeys = inComposer
    ? {
        allow: sc(...APPROVAL_COMBOS.allow),
        deny: sc(...APPROVAL_COMBOS.deny),
        always: sc(...APPROVAL_COMBOS.always),
      }
    : BARE_KEYS

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const st = useStore.getState()
      const action = approvalKeyAction(e, {
        typing: isTextEntry(e.target),
        covered: approvalCardCovered(st, sessionId),
        inComposer: composerOf(e.target) === sessionId,
      })
      if (!action) return
      if ((detail.kind === 'project_create' || detail.kind === 'project_add') && action.decision === 'always')
        return
      if (!canAlways && action.decision === 'always') return
      if (detail.kind === 'project_access' && detail.to.machine && action.decision === 'always') return
      if (detail.kind === 'agent_start' && action.decision === 'always') return
      if (detail.kind === 'project_access') {
        void respond(sessionId, requestId, action.decision)
        e.preventDefault()
        return
      }
      if (sessionOnlyAlways(detail)) {
        void respond(sessionId, requestId, action.decision)
        e.preventDefault()
        return
      }
      void respond(sessionId, requestId, action.decision, action.scope)
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [sessionId, requestId, detail, canAlways, respond])

  const card = { busy, keys, onAnswer: (decision: 'allow' | 'deny' | 'always') => void respond(sessionId, requestId, decision) }
  if (detail.kind === 'project_access') return <ProjectAccessCard detail={detail} {...card} />
  if (detail.kind === 'agent_start') return <AgentStartCard detail={detail} {...card} />
  if (detail.kind === 'project_create') return <ProjectCreateCard detail={detail} {...card} />
  if (detail.kind === 'project_add') return <ProjectAddCard detail={detail} {...card} />

  return (
    <WaitingCard
      testId="approval-card"
      keys={inComposer ? 'composer' : 'bare'}
      subtitle="Agent is blocked, waiting"
    >
      <pre
        className="mt-2 whitespace-pre-wrap break-words px-3 font-mono text-sm leading-body text-ink"
        data-testid="approval-detail"
      >
        {detailText(detail)}
      </pre>

      <WaitingFooter>
        <ActionKey
          k={keys.allow}
          label="Allow"
          onClick={() => void respond(sessionId, requestId, 'allow')}
          testId="approve-allow"
          disabled={busy}
        />
        <ActionKey
          k={keys.deny}
          label="Deny"
          onClick={() => void respond(sessionId, requestId, 'deny')}
          testId="approve-deny"
          disabled={busy}
        />
        {canAlways && (
          <ActionKey
            k={keys.always}
            label="Always allow"
            testId="approve-always"
            disabled={busy}
            title={
              isCentraluApply(detail)
                ? 'Allow this session to apply Centralu updates while it is running'
                : detail.kind === 'other' && detail.about === SESSION_HANDOFF
                  ? 'Allow this session to hand off sessions while it is running'
                  : detail.kind === 'centralu_update'
                    ? 'Allow Centralu updates from this session while it is running'
                    : `Hold ${sc('alt')} and click to apply to the whole project`
            }
            onClick={(alt) =>
              void respond(
                sessionId,
                requestId,
                'always',
                updateCard ? 'session' : alt ? 'project' : 'session',
              )
            }
          />
        )}
        {!inComposer && !updateCard && canAlways && (
          <span className="ml-auto text-2xs text-ink-faint">
            <Kbd alt /> <Kbd>a</Kbd> whole project
          </span>
        )}
      </WaitingFooter>
    </WaitingCard>
  )
}

function ProjectAccessCard({
  detail,
  busy,
  keys,
  onAnswer,
}: {
  detail: Extract<ApprovalDetail, { kind: 'project_access' }>
  busy: boolean
  keys: AnswerKeys
  onAnswer: (decision: 'allow' | 'deny' | 'always') => void
}) {
  const notes = projectAccessNotes(detail)
  return (
    <WaitingCard
      testId="approval-card"
      kind="project_access"
      keys={keys === BARE_KEYS ? 'bare' : 'composer'}
      subtitle="This session wants to reach another project, and waits"
    >
      <p className="mt-2 px-3 text-md leading-body text-ink" data-testid="approval-detail">
        {projectAccessQuestion(detail)}
      </p>
      <p className="mt-1 px-3 text-xs leading-body text-ink-faint">
        The app's tools attach to this session while it uses them.{' '}
        {notes.remembered}
      </p>
      {notes.untrusted && (
        <p className="mt-1 px-3 text-xs leading-body text-ink-signal" data-testid="approval-untrusted">
          {notes.untrusted}
        </p>
      )}
      <WaitingFooter>
        <ActionKey
          k={keys.allow}
          label="Allow once"
          onClick={() => onAnswer('allow')}
          testId="approve-allow"
          disabled={busy}
        />
        {!detail.to.machine && (
          <ActionKey
            k={keys.always}
            label="Always for this pair"
            onClick={() => onAnswer('always')}
            testId="approve-always"
            disabled={busy}
          />
        )}
        <ActionKey
          k={keys.deny}
          label="Deny"
          onClick={() => onAnswer('deny')}
          testId="approve-deny"
          disabled={busy}
        />
      </WaitingFooter>
    </WaitingCard>
  )
}

function AgentStartCard({
  detail,
  busy,
  keys,
  onAnswer,
}: {
  detail: Extract<ApprovalDetail, { kind: 'agent_start' }>
  busy: boolean
  keys: AnswerKeys
  onAnswer: (decision: 'allow' | 'deny') => void
}) {
  return (
    <WaitingCard
      testId="approval-card"
      kind="agent_start"
      keys={keys === BARE_KEYS ? 'bare' : 'composer'}
      subtitle="This session wants to start another agent, and waits"
    >
      <p className="mt-2 px-3 text-md leading-body text-ink" data-testid="approval-detail">
        {agentStartQuestion(detail)}
      </p>
      <p className="mt-1 px-3 text-xs leading-body text-ink-faint">
        {agentStartNote(detail)}
      </p>
      <AllowDenyFooter allowLabel="Allow once" keys={keys} busy={busy} onAnswer={onAnswer} />
    </WaitingCard>
  )
}

type ProjectCardProps<K extends 'project_create' | 'project_add'> = {
  detail: Extract<ApprovalDetail, { kind: K }>
  busy: boolean
  keys: AnswerKeys
  onAnswer: (decision: 'allow' | 'deny') => void
}

function NameOnMachine({ name, machine }: { name: string; machine: string | null }) {
  return (
    <>
      <span className="readout">{name}</span>
      {machine ? (
        <>
          {' '}
          on{' '}
          <span className="readout" data-testid="approval-machine">
            {machine}
          </span>
        </>
      ) : null}
    </>
  )
}

function ProjectCreateCard({ detail, busy, keys, onAnswer }: ProjectCardProps<'project_create'>) {
  const text = projectCardText(detail)
  return (
    <WaitingCard
      testId="approval-card"
      kind="project_create"
      keys={keys === BARE_KEYS ? 'bare' : 'composer'}
      subtitle="The Assistant wants to make a new project, and waits"
    >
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
        {detail.path}
      </p>
      <p className="mt-1 px-3 text-xs leading-body text-ink-faint">
        {text.note}
      </p>
      <AllowDenyFooter allowLabel="Create" keys={keys} busy={busy} onAnswer={onAnswer} />
    </WaitingCard>
  )
}

function ProjectAddCard({ detail, busy, keys, onAnswer }: ProjectCardProps<'project_add'>) {
  const found = !detail.exists ? 'Nothing is there' : detail.folder ? 'A folder that exists' : 'Not a folder'
  const text = projectCardText(detail)
  return (
    <WaitingCard
      testId="approval-card"
      kind="project_add"
      keys={keys === BARE_KEYS ? 'bare' : 'composer'}
      subtitle="The Assistant wants to add a folder as a project, and waits"
    >
      <p className="mt-2 px-3 text-md leading-body text-ink" data-testid="approval-detail">
        Add the folder <NameOnMachine name={text.name} machine={text.machine} />{' '}
        as a project?
      </p>
      <p className="mt-1 break-all px-3 font-mono text-xs leading-body text-ink-muted" data-testid="approval-path">
        {detail.path}
      </p>
      <ul className="mt-1 px-3 text-xs leading-body text-ink" data-testid="approval-facts">
        <li data-testid="approval-found">{found}</li>
        <li data-testid="approval-git">
          {detail.git ? (
            detail.origin ? (
              <>
                A git repository, origin <span className="break-all font-mono">{detail.origin}</span>
              </>
            ) : (
              'A git repository with no origin'
            )
          ) : (
            'Not a git repository'
          )}
        </li>
      </ul>
      <p className="mt-1 px-3 text-xs leading-body text-ink-faint">
        It is added to the sidebar as Add project adds a folder, not trusted until you trust it. Nothing is added unless you
        choose Add.
      </p>
      <AllowDenyFooter allowLabel="Add" keys={keys} busy={busy} onAnswer={onAnswer} />
    </WaitingCard>
  )
}

function ActionKey({
  k,
  label,
  onClick,
  testId,
  title,
  disabled,
}: {
  k: string
  label: string
  onClick: (alt: boolean) => void
  testId: string
  title?: string
  disabled?: boolean
}) {
  return (
    <button
      className="flex items-center gap-1.5 rounded-md px-1.5 py-1 text-sm text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink disabled:opacity-50"
      onClick={(e) => onClick(e.altKey)}
      disabled={disabled}
      data-testid={testId}
      title={title}
    >
      <Kbd live>{k}</Kbd>
      {label}
    </button>
  )
}

export function offersAlways(detail: ApprovalDetail): boolean {
  if (isUnknownCard(detail) || isMachineChange(detail) || isAssistantChange(detail) || isAppCall(detail)) return false
  return (detail.kind !== 'file_edit' && detail.kind !== 'command') || alwaysAllowKey(detail) !== ''
}

export type ApprovalKeyAction = { decision: 'allow' | 'deny' | 'always'; scope?: 'session' | 'project' }

export function approvalCardCovered(
  st: CoveringLayers & { focusedSessionId: string | null },
  sessionId: string,
): boolean {
  return isCovered(st) || st.focusedSessionId !== sessionId
}

export function approvalKeyAction(
  e: Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'> &
    Partial<Pick<KeyboardEvent, 'isComposing' | 'keyCode'>> & { repeat?: boolean },
  ctx: {
    typing: boolean
    covered: boolean
    inComposer?: boolean
  },
): ApprovalKeyAction | null {
  if (e.repeat || ctx.covered) return null
  if (composingKey({ key: e.key, isComposing: !!e.isComposing, keyCode: e.keyCode ?? 0 })) return null
  const combo = approvalComboOf(e)
  if (combo) return ctx.inComposer || !ctx.typing ? combo : null
  if (e.metaKey || e.ctrlKey || e.shiftKey) return null
  if (ctx.typing) return null
  const k = letterOf(e)
  if (k === 'y') return { decision: 'allow' }
  if (k === 'n') return { decision: 'deny' }
  if (k === 'a') return { decision: 'always', scope: e.altKey ? 'project' : 'session' }
  return null
}

const APPROVAL_COMBOS = {
  allow: ['mod', '⇧Y'],
  deny: ['mod', '⇧D'],
  always: ['mod', '⇧L'],
} as const

function approvalComboOf(
  e: Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>,
): ApprovalKeyAction | null {
  if (!(e.metaKey || e.ctrlKey) || !e.shiftKey || e.altKey) return null
  const k = letterOf(e)
  if (k === 'y') return { decision: 'allow' }
  if (k === 'd') return { decision: 'deny' }
  if (k === 'l') return { decision: 'always', scope: 'session' }
  return null
}

function composerOf(target: EventTarget | null): string | null {
  const el = target as HTMLElement | null
  return el?.dataset?.composerSession ?? null
}

function useComposerFocused(sessionId: string): boolean {
  const [focused, setFocused] = useState(
    () => composerOf(typeof document === 'undefined' ? null : document.activeElement) === sessionId,
  )
  useEffect(() => {
    let live = true
    const update = () =>
      queueMicrotask(() => {
        if (live) setFocused(composerOf(document.activeElement) === sessionId)
      })
    update()
    document.addEventListener('focusin', update)
    document.addEventListener('focusout', update)
    return () => {
      live = false
      document.removeEventListener('focusin', update)
      document.removeEventListener('focusout', update)
    }
  }, [sessionId])
  return focused
}

export type AnswerKeys = { allow: string; deny: string; always: string }

const BARE_KEYS: AnswerKeys = { allow: 'y', deny: 'n', always: 'a' }

export function detailText(d: ApprovalDetail): string {
  const notes = approvalNotes(d)
  if (d.kind === 'command') return [d.command, d.cwd, ...notes].filter((line) => line !== '').join('\n')
  if (d.kind === 'file_edit') return `${[d.path, ...notes].join('\n')}\n\n${d.diffPreview}`
  if (d.kind === 'project_access') return projectAccessQuestion(d)
  if (d.kind === 'project_create') return projectCreateQuestion(d)
  if (d.kind === 'project_add') return d.text
  if (d.kind === 'agent_start') return agentStartQuestion(d)
  if (d.kind === 'centralu_update') return centraluUpdateQuestion(d)
  return d.raw
}

function AllowDenyFooter({
  allowLabel,
  keys,
  busy,
  onAnswer,
}: {
  allowLabel: string
  keys: AnswerKeys
  busy: boolean
  onAnswer: (decision: 'allow' | 'deny') => void
}) {
  return (
    <WaitingFooter>
      <ActionKey k={keys.allow} label={allowLabel} onClick={() => onAnswer('allow')} testId="approve-allow" disabled={busy} />
      <ActionKey k={keys.deny} label="Deny" onClick={() => onAnswer('deny')} testId="approve-deny" disabled={busy} />
    </WaitingFooter>
  )
}
