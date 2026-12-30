import { createContext, useLayoutEffect, useState } from 'react'
import { wireJoin, wireSegments, type ApprovalDetail } from '@cc/protocol/client'
import type { SessionSummary } from '@cc/core'
import { pathText } from '../../app/format.js'
import { drawnWait, SETTLE_MS } from '../../app/drawnWait.js'
import { useStore } from '../../store/store.js'
import { useSessionFolder } from '../../store/selectors.js'
import { Button } from '../../components/Button.js'
import { Tooltip } from '../../components/primitives.jsx'
import { detailText } from './ApprovalCard.jsx'

export function RowApproval({ sessionId, onOpen }: { sessionId: string; onOpen: () => void }) {
  const pending = useStore((s) => s.sessions[sessionId]?.pendingApproval ?? null)
  const name = useStore((s) => s.sessions[sessionId]?.name ?? '')
  const root = useSessionFolder(sessionId)
  if (!pending) return null
  const view = rowView(pending.detail, root)
  const id = (part: string) => `inbox-${part}-${sessionId}`

  return (
    <div
      className="flex min-w-0 items-center gap-x-1.5 pb-2 pl-3 pr-3"
      data-testid={id('approval')}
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
            <span className="truncate font-mono text-ink">{view.line}</span>
          </span>
        ) : (
          <span className="flex min-w-0 items-baseline gap-1.5 overflow-hidden text-xs" data-testid={id('approval-what')}>
            <span className="signal shrink-0 text-2xs font-medium">{view.verb}</span>
            <span className="shrink-0 font-mono text-ink" data-testid={id('approval-file')}>
              {view.line}
            </span>
            {view.dir && <span className="min-w-0 truncate font-mono text-ink-faint">{view.dir}</span>}
          </span>
        )}
      </Tooltip>
      <Button shape="pill" onClick={onOpen} aria-label={`Open ${name} to answer its approval`} data-testid={id('approve-open')}>
        Open
      </Button>
    </div>
  )
}

export type RowView = {
  verb: string
  line: string
  dir?: string
}

export function rowView(d: ApprovalDetail, root: string | null): RowView {
  const first = (t: string) => {
    const lines = t.split('\n')
    return lines.length > 1 ? `${lines[0]} …` : t
  }
  if (d.kind === 'command') {
    const line =
      d.command.trim() === ''
        ? d.network
          ? `network access to ${d.network.host}`
          : '(no command)'
        : first(d.command)
    return { verb: d.stdin ? 'Type' : 'Run', line }
  }
  if (d.kind === 'file_edit' && !d.multi) {
    const p = pathParts(d.path, root)
    return {
      verb:
        d.change === 'add'
          ? 'Create'
          : d.change === 'delete'
            ? 'Delete'
            : d.change === 'move'
              ? 'Move'
              : 'Edit',
      line: pathText(p.name),
      dir: pathText(p.dir),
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
  return { verb, line: first(d.kind === 'file_edit' ? pathText(d.path) : detailText(d)) }
}

export function pathParts(path: string, root: string | null): { name: string; dir: string } {
  const p = normalizePath(path)
  let rel: string[] = p.segs
  let inside = false
  if (p.prefix !== '') {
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
  return { name, dir: folder ? `${lead}${folder}/` : lead }
}

function normalizePath(path: string): { prefix: string; segs: string[] } {
  const p = path.replace(/\\/g, '/')
  const drive = /^([a-z]:)(\/|$)/i.exec(p)
  const prefix = drive ? `${drive[1]}/` : p.startsWith('/') ? '/' : ''
  const segs: string[] = []
  for (const seg of wireSegments(p.slice(drive ? drive[1]!.length : 0))) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') {
      if (segs.length > 0 && segs[segs.length - 1] !== '..') segs.pop()
      else if (prefix === '') segs.push('..')
      continue
    }
    segs.push(seg)
  }
  return { prefix, segs }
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
