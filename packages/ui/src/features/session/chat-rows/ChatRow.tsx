import { memo, useMemo } from 'react'
import { splitRunTogetherHeadings } from '@cc/core'
import { launchesSubagent } from '@cc/protocol/client'
import { isOpenCall, messagesToChat, useStore, type ChatItem } from '../../../store/store.js'
import { FromArrowIcon, MarkIcon } from '../../../components/icons.jsx'
import { MarkLine } from '../../../components/MarkLine.jsx'
import { HeldImage } from '../HeldImage.jsx'
import { readRowImage, storedImageKey } from '../../../store/images.js'
import { Markdown } from '../Markdown.jsx'
import { formatCount, formatSaidAt, pathText } from '../../../app/format.js'
import { InlineViewSlot } from '../InlineView.jsx'
import { NoticeMark } from '../NoticeMark.jsx'
import { UserAttachment } from '../attachments.jsx'
import { isRelayed, mineBubbleAttrs, mineBubbleLook } from './bubbleLook.js'
import { WorktreeProposalRow } from './delegation.jsx'
import { Surface } from '../../../components/Surface.jsx'
import { EmptyState } from '../../../components/EmptyState.jsx'
import { ToolCard } from './ToolCard.jsx'
import { Button } from '../../../components/Button.jsx'
import { Disclosure } from '../../../components/Disclosure.jsx'
import { Fold } from '../../../components/Fold.jsx'
import { LoadFailed } from '../../../components/LoadFailed.jsx'
import { SkeletonLines } from '../../../components/Skeleton.jsx'
import { factText } from '../../../page/facts.js'

export const ChatRow = memo(function ChatRow({
  item,
  projectRoot,
  projectId = null,
  sessionId,
  leaving = false,
  insideCall,
  hit = false,
  arriving = false,
}: {
  item: ChatItem
  projectRoot: string | null
  projectId?: string | null
  sessionId: string
  leaving?: boolean
  insideCall?: string
  hit?: boolean
  arriving?: boolean
}) {
  if (item.kind === 'user') {
    const relayed = isRelayed(item)
    return (
      <user-message
        time={item.at === undefined ? undefined : formatSaidAt(item.at)}
        from={item.from?.name ?? item.fromApp?.name ?? item.fromScript?.credential}
        className="flex flex-col items-end"
        data-testid="msg-user"
      >
        {item.from && (
          <div className="pb-0.5 text-xs text-ink-muted" data-testid="msg-user-from">
            {item.from.name} <FromArrowIcon />
          </div>
        )}
        {item.fromApp && (
          <div className="pb-0.5 text-xs text-ink-muted" data-testid="msg-user-from-app">
            {item.fromApp.name} mini app <FromArrowIcon />
          </div>
        )}
        {item.fromScript && (
          <div className="pb-0.5 text-xs text-ink-muted" data-testid="msg-user-from-script">
            script {item.fromScript.credential} <FromArrowIcon />
          </div>
        )}
        {item.attachments && item.attachments.length > 0 && (
          <div className="flex max-w-[75%] flex-wrap justify-end gap-1.5 pb-0.5">
            {item.attachments.map((a, i) => (
              <UserAttachment key={`${a.path}-${i}`} att={a} stored={item.storedSeq === undefined ? undefined : { sessionId, seq: item.storedSeq }} />
            ))}
          </div>
        )}
        {(item.text || !item.attachments?.length) && (
          <user-bubble
            {...mineBubbleAttrs(relayed)}
            className={`block max-w-[75%] whitespace-pre-wrap break-words ${mineBubbleLook(relayed)}`}
          >
            {item.text}
          </user-bubble>
        )}
        {item.at !== undefined && <SaidAt at={item.at} className="pr-2" />}
      </user-message>
    )
  }
  if (item.kind === 'assistant') {
    return (
      <div className="min-w-0" data-testid="msg-assistant">
        <Markdown text={item.text} projectRoot={projectRoot} projectId={projectId} sessionId={sessionId} linkSessionId={sessionId} />
      </div>
    )
  }
  if (item.kind === 'reasoning') {
    return (
      <thinking-block className="block min-w-0" data-testid="msg-reasoning">
        <Markdown text={splitRunTogetherHeadings(item.text)} projectRoot={projectRoot} projectId={projectId} linkSessionId={sessionId} tone="muted" />
      </thinking-block>
    )
  }
  if (item.kind === 'approval') {
    if (!item.decision) return null
    return (
      <event-line kind={item.decision === 'deny' ? 'denied' : 'allowed'} text={factText(item.summary)} className="block text-xs text-ink-faint" data-testid="msg-approval-log">
        {item.decision === 'deny' ? 'Denied' : 'Allowed'}
        <span className="font-mono"> · {item.summary}</span>
      </event-line>
    )
  }
  if (item.kind === 'mark') {
    if (item.notice) return <NoticeMark notice={item.notice} place={{ sessionId, item, insideCall }} arriving={arriving} />
    return (
      <MarkLine
        kind={item.mark}
        text={item.text}
        icon={<MarkIcon kind={item.mark} />}
        failed={item.mark === 'failed'}
      >
        {item.text}
      </MarkLine>
    )
  }
  if (item.kind === 'image') {
    const seq = item.storedSeq
    const missing = (note?: string) => <ImageNote path={item.path} name={item.name} note={note} />
    if (!item.readable || seq === undefined) return missing(item.note)
    const key = storedImageKey(sessionId, seq)
    return (
      <HeldImage
        imageKey={key}
        read={(platform) => readRowImage(platform, sessionId, seq, key)}
        sessionId={sessionId}
        alt={item.path ?? 'agent image'}
        look="max-h-80 max-w-full rounded-lg border border-line"
        maxRem={20}
        frame={(img) => (
          <div className="min-w-0" data-testid="msg-image">
            {img}
          </div>
        )}
        missing={(why) => missing(why.message)}
      />
    )
  }
  if (/propose_worktree_session$/.test(item.tool)) return <WorktreeProposalRow item={item} />
  return (
    <>
      <ToolCard item={item} sessionId={sessionId} insideCall={insideCall} projectRoot={projectRoot} projectId={projectId} hit={hit}>
        {launchesSubagent(item.tool) && item.callId && (
          <SubagentSteps
            sessionId={sessionId}
            callId={item.callId}
            projectRoot={projectRoot}
            projectId={projectId}
          />
        )}
      </ToolCard>
      {item.callId && insideCall === undefined && (
        <InlineViewSlot sessionId={sessionId} callId={item.callId} leaving={leaving} />
      )}
    </>
  )
})

function ImageNote({ path, name: viewed, note }: { path?: string; name?: string; note?: string }) {
  const file = viewed ?? path
  const name = file?.split(/[\\/]/).filter(Boolean).pop()
  const reason = note ? ` (${note})` : ''
  return (
    <Surface className="cc-fade px-3 py-2 text-sm text-ink-faint" data-testid="msg-image-missing" title={file}>
      {name ? `Viewed an image: ${pathText(name)} — could not be read${reason}` : `An image from the agent — could not be shown${reason}`}
    </Surface>
  )
}

export function SubagentSteps({
  sessionId,
  callId,
  projectRoot,
  projectId,
}: {
  sessionId: string
  callId: string
  projectRoot: string | null
  projectId: string | null
}) {
  const steps = useStore((s) => s.subagentSteps[sessionId]?.[callId])
  const toggle = useStore((s) => s.toggleSubagentSteps)
  const loadMore = useStore((s) => s.loadMoreSubagentSteps)
  const rows = steps?.rows
  const open = !!steps?.open
  const over = useStore((s) => open && !!s.chat[sessionId]?.some((it) => it.kind === 'tool' && it.callId === callId && !isOpenCall(it)))
  const items = useMemo(() => (rows ? messagesToChat(rows) : []).map((it) => (over && isOpenCall(it) ? { ...it, result: '' } : it)), [rows, over])

  return (
    <div className="border-t border-line" data-testid="subagent-steps">
      <div className="px-2.5">
        <Disclosure open={open} onToggle={() => toggle(sessionId, callId)} data-testid="subagent-steps-toggle">
          Subagent&apos;s steps
        </Disclosure>
      </div>
      <Fold open={open}>
        <div className="flex flex-col gap-2 border-t border-line px-2.5 py-2" data-testid="subagent-steps-list">
          {items.map((it) => (
            <ChatRow
              key={it.seq}
              item={it}
              projectRoot={projectRoot}
              projectId={projectId}
              sessionId={sessionId}
              insideCall={callId}
            />
          ))}
          {steps?.loading && <SkeletonLines label="Loading the steps" />}
          {steps?.error && (
            <LoadFailed what="the steps" error={steps.error} onRetry={() => void loadMore(sessionId, callId)} testId="subagent-steps-error" />
          )}
          {steps && !steps.loading && !steps.error && !!steps.trashed && (
            <p className="text-xs text-ink-faint" data-testid="subagent-steps-trashed">
              {trashedLine(steps.trashed, items.length > 0)}
            </p>
          )}
          {steps && !steps.loading && !steps.error && !steps.trashed && items.length === 0 && (
            <EmptyState testId="subagent-steps-empty">
              No steps are kept for this agent: it ran before Centralu kept them, or its steps were deleted from the
              session archive.
            </EmptyState>
          )}
          {steps?.more && !steps.loading && (
            <Button variant="ghost" size="sm" className="self-start -ml-2"
              onClick={() => void loadMore(sessionId, callId)}
              data-testid="subagent-steps-more"
            >
              Show more steps
            </Button>
          )}
        </div>
      </Fold>
    </div>
  )
}

function trashedLine(trashed: number, more: boolean): string {
  const one = trashed === 1
  const what = more ? `${formatCount(trashed)} earlier ${one ? 'step was' : 'steps were'}` : one ? 'The step was' : 'The steps were'
  return `${what} archived. Settings → Archive restores ${one ? 'it' : 'them'}.`
}

export function SaidAt({ at, className = '' }: { at: number; className?: string }) {
  return (
    <message-time className={`block pt-1 text-2xs text-ink-faint ${className}`} data-testid="said-at">
      {formatSaidAt(at)}
    </message-time>
  )
}
