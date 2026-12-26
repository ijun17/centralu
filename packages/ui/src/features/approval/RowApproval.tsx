import { createContext, useLayoutEffect, useRef, useState } from 'react'
import { wireJoin, wireSegments, type ApprovalDetail } from '@cc/protocol/client'
import { answersInPlace, type SessionSummary } from '@cc/core'
import { drawnWait, SETTLE_MS } from '../../app/drawnWait.js'
import { inFlightKey, useStore } from '../../store/store.js'
import { useSessionFolder } from '../../store/selectors.js'
import { Button } from '../../components/Button.js'
import { Kbd, Tooltip } from '../../components/primitives.jsx'
import { detailText } from './ApprovalCard.jsx'

export function RowApproval({
  sessionId,
  keys = false,
  settled,
  onOpen,
}: {
  sessionId: string
  keys?: boolean
  settled: boolean
  onOpen: () => void
}) {
  const pending = useStore((s) => s.sessions[sessionId]?.pendingApproval ?? null)
  const others = useStore((s) => s.sessions[sessionId]?.pendingQuestions.length ?? 0)
  const name = useStore((s) => s.sessions[sessionId]?.name ?? '')
  const root = useSessionFolder(sessionId)
  const busy = useStore((s) =>
    pending ? !!s.approvalsInFlight[inFlightKey(sessionId, pending.requestId)] : false,
  )
  const respond = useStore((s) => s.respondApproval)
  const view = pending ? rowView(pending.detail, root, others) : null
  const [fitRef, fits] = useFitsWhole(
    view ? `${pending!.requestId}|${view.verb}|${view.line}|${view.dir ?? ''}` : '',
  )
  if (!pending || !view) return null
  const answerable = view.inPlace && fits !== false
  const ready = settled && !busy && fits === true
  const answer = (decision: 'allow' | 'deny') => void respond(sessionId, pending.requestId, decision)
  const id = (part: string) => `inbox-${part}-${sessionId}`
  const why = !view.inPlace
    ? view.openWhy
    : 'The line is longer than the row: open the session to read it whole on its card'

  return (
    <div
      className="flex min-w-0 items-center gap-x-1.5 pb-2 pl-3 pr-3"
      data-testid={id('approval')}
      data-request={pending.requestId}
      data-in-place={answerable || undefined}
    >
      <Tooltip
        className="min-w-0 flex-1"
        testId={id('approval-tip')}
        content={
          <span className="block max-h-72 overflow-hidden whitespace-pre-wrap break-words font-mono">
            {tooltipText(pending.detail)}
          </span>
        }
      >
        {view.dir === undefined ? (
          <span className="flex min-w-0 items-baseline gap-1.5 text-xs" data-testid={id('approval-what')}>
            <span className="signal shrink-0 text-2xs font-medium">{view.verb}</span>
            <span ref={view.inPlace ? fitRef : undefined} className="truncate font-mono text-ink">
              {view.line}
            </span>
          </span>
        ) : (
          <span
            ref={view.inPlace ? fitRef : undefined}
            className="flex min-w-0 items-baseline gap-1.5 overflow-hidden text-xs"
            data-testid={id('approval-what')}
          >
            <span className="signal shrink-0 text-2xs font-medium">{view.verb}</span>
            <span className="shrink-0 font-mono text-ink" data-testid={id('approval-file')}>
              {view.line}
            </span>
            {view.dir && <span className="min-w-0 truncate font-mono text-ink-faint">{view.dir}</span>}
          </span>
        )}
      </Tooltip>
      <span className="flex w-[8.5rem] shrink-0 items-center justify-end gap-1.5">
        {answerable ? (
          <>
            <Button
              shape="pill"
              keyHint={keys && <Kbd live>y</Kbd>}
              disabled={!ready}
              onClick={() => answer('allow')}
              aria-label={`Allow ${view.verb.toLowerCase()} ${view.line} in ${name}`}
              data-testid={id('approve-allow')}
              data-row-answer="allow"
              data-session={sessionId}
            >
              Allow
            </Button>
            <Button
              shape="pill"
              keyHint={keys && <Kbd live>n</Kbd>}
              disabled={!ready}
              onClick={() => answer('deny')}
              aria-label={`Deny ${view.verb.toLowerCase()} ${view.line} in ${name}`}
              data-testid={id('approve-deny')}
              data-row-answer="deny"
              data-session={sessionId}
            >
              Deny
            </Button>
          </>
        ) : (
          <Button
            shape="pill"
            onClick={onOpen}
            title={why}
            aria-label={`Open ${name} to answer its approval`}
            data-testid={id('approve-open')}
          >
            Open
          </Button>
        )}
      </span>
    </div>
  )
}

function useFitsWhole(key: string): [(el: HTMLElement | null) => void, boolean | null] {
  const [el, setEl] = useState<HTMLElement | null>(null)
  const [fits, setFits] = useState<boolean | null>(null)
  const ref = useRef(setEl).current
  useLayoutEffect(() => {
    if (!el) {
      setFits(null)
      return
    }
    const check = () => setFits(el.scrollWidth <= el.clientWidth + 1)
    check()
    const ro = new ResizeObserver(check)
    ro.observe(el)
    return () => ro.disconnect()
  }, [el, key])
  return [ref, fits]
}

export type RowView = {
  verb: string
  line: string
  dir?: string
  inPlace: boolean
  openWhy: string
}

export function rowView(d: ApprovalDetail, root: string | null, otherPending = 0): RowView {
  const first = (t: string) => {
    const lines = t.split('\n')
    return lines.length > 1 ? `${lines[0]} …` : t
  }
  const policy = answersInPlace(d, otherPending)
  const more =
    otherPending > 0
      ? 'Something else is pending in this session too: open it to answer both'
      : 'This approval offers more than allow and deny, or says more than one line can: open the session to answer it on its card'
  if (d.kind === 'command') {
    const line =
      d.command.trim() === ''
        ? d.network
          ? `network access to ${d.network.host}`
          : '(no command)'
        : first(d.command)
    return { verb: d.stdin ? 'Type' : 'Run', line, inPlace: policy, openWhy: more }
  }
  if (d.kind === 'file_edit' && !d.multi) {
    const p = pathParts(d.path, root)
    const inside = p.inside
    return {
      verb:
        d.change === 'add'
          ? 'Create'
          : d.change === 'delete'
            ? 'Delete'
            : d.change === 'move'
              ? 'Move'
              : 'Edit',
      line: p.name,
      dir: p.dir,
      inPlace: policy && inside,
      openWhy:
        policy && !inside
          ? "The file is outside this session's folder: open the session to read the whole path on its card"
          : more,
    }
  }
  const verb =
    d.kind === 'file_edit'
      ? 'Edit files'
      : d.kind === 'agent_start'
        ? 'Start agent'
        : d.kind === 'project_access'
          ? 'Reach project'
          : d.kind === 'project_create'
              ? 'New project'
              : d.kind === 'project_add'
                ? 'Add project'
              : d.kind === 'centralu_update'
                ? 'Update'
                : 'Approve'
  return { verb, line: first(d.kind === 'file_edit' ? d.path : detailText(d)), inPlace: false, openWhy: more }
}

export function pathParts(path: string, root: string | null): { name: string; dir: string; inside: boolean } {
  const p = normalizePath(path)
  let rel: string[] = p.segs
  let inside = false
  if (p.prefix === '') {
    inside = !p.escapes
  } else {
    const r = root === null ? null : normalizePath(root)
    const fold = (x: string) => (/^[a-z]:\/$/i.test(p.prefix) ? x.toLowerCase() : x)
    if (
      r &&
      r.prefix !== '' &&
      fold(r.prefix) === fold(p.prefix) &&
      p.segs.length > r.segs.length &&
      r.segs.every((seg, i) => fold(seg) === fold(p.segs[i]!))
    ) {
      rel = p.segs.slice(r.segs.length)
      inside = true
    }
  }
  const name = rel[rel.length - 1] ?? ''
  const folder = wireJoin(...rel.slice(0, -1))
  const lead = inside ? '' : p.prefix
  return { name, dir: folder ? `${lead}${folder}/` : lead, inside }
}

function normalizePath(path: string): { prefix: string; segs: string[]; escapes: boolean } {
  const p = path.replace(/\\/g, '/')
  const drive = /^([a-z]:)(\/|$)/i.exec(p)
  const prefix = drive ? `${drive[1]}/` : p.startsWith('/') ? '/' : ''
  const segs: string[] = []
  let escapes = false
  for (const seg of wireSegments(p.slice(drive ? drive[1]!.length : 0))) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') {
      if (segs.length > 0 && segs[segs.length - 1] !== '..') segs.pop()
      else if (prefix === '') {
        segs.push('..')
        escapes = true
      }
      continue
    }
    segs.push(seg)
  }
  return { prefix, segs, escapes }
}

const TOOLTIP_LINES = 24

export function tooltipText(d: ApprovalDetail): string {
  const lines = detailText(d).split('\n')
  if (lines.length <= TOOLTIP_LINES) return lines.join('\n')
  return `${lines.slice(0, TOOLTIP_LINES).join('\n')}\n… ${lines.length - TOOLTIP_LINES} more lines on the card`
}

export function rowsKey(sessions: Record<string, Pick<SessionSummary, 'id' | 'pendingApproval'>>): string {
  return Object.values(sessions)
    .map((s) => `${s.id}:${s.pendingApproval?.requestId ?? ''}`)
    .join('|')
}

export function justCame(sessions: Record<string, Pick<SessionSummary, 'pendingApproval' | 'waitingSince'>>, now: number): boolean {
  return Object.values(sessions).some(({ pendingApproval, waitingSince: at }) => pendingApproval !== null && at !== null && at <= now && now - at < SETTLE_MS)
}

export const RowsSettled = createContext(true)

export function useRowsSettled(extra: string): { settled: boolean; waits: (pressedAt: number) => boolean } {
  const key = useStore((s) => rowsKey(s.sessions)) + '#' + extra
  const [rows, setRows] = useState(() => ({ key, settled: !justCame(useStore.getState().sessions, Date.now()) }))
  if (rows.key !== key) setRows({ key, settled: false })
  const [wait] = useState(() => drawnWait())
  useLayoutEffect(() => {
    if (rows.settled) return
    let timer: ReturnType<typeof setTimeout> | undefined
    wait.begin(() => {
      timer = setTimeout(() => setRows({ key: rows.key, settled: true }), SETTLE_MS)
    })
    return () => clearTimeout(timer)
  }, [rows, wait])
  return { settled: rows.settled, waits: wait.waits }
}
