import { useMemo } from 'react'
import { isRecord } from '@cc/protocol/client'
import { Markdown } from '../Markdown.jsx'
import { Button } from '../../../components/Button.jsx'

const CLOSED_ROWS = 3

type Row = Record<string, unknown>

export function CentraluCallBody({ result, open, onOpen }: { result: string; open: boolean; onOpen: () => void }) {
  const shape = useMemo(() => readShape(result), [result])
  if (shape.kind === 'text') {
    return (
      <div className={`text-sm leading-body text-ink-muted [&_.cc-md]:text-sm ${open ? '' : 'line-clamp-4'}`} data-testid="centralu-call-text">
        <Markdown text={shape.text} projectRoot={null} />
      </div>
    )
  }
  if (shape.kind === 'fields') {
    return <Fields row={shape.row} />
  }
  const rows = open ? shape.rows : shape.rows.slice(0, CLOSED_ROWS)
  const more = shape.rows.length - rows.length
  return (
    <div data-testid={shape.kind === 'transcript' ? 'centralu-call-transcript' : 'centralu-call-list'}>
      <ul className="flex flex-col gap-1.5">
        {rows.map((r, i) => (shape.kind === 'transcript' ? <TranscriptRow key={i} row={r} /> : <ItemRow key={i} row={r} />))}
      </ul>
      {more > 0 && (
        <Button variant="ghost" size="sm" className="mt-1.5 -ml-2" onClick={onOpen} data-testid="tool-card-more">
          {more} more
        </Button>
      )}
    </div>
  )
}

export function answerRepeats(result: string, title: string): boolean {
  const shape = readShape(result)
  return shape.kind === 'text' && shape.text.includes(title)
}

export function InputFields({ input }: { input: string }) {
  const shape = readFields(input)
  return shape ? <Fields row={shape} whole /> : input
}

export function inputRepeats(input: string, shown: string): boolean {
  const values = Object.values(readFields(input) ?? {})
  return values.every((v) => typeof v === 'string' && shown.includes(v)) && values.join('').length * 2 > shown.length
}

function readFields(input: string): Row | null {
  try {
    const row: unknown = JSON.parse(input)
    return isRecord(row) ? row : null
  } catch {
    return null
  }
}

type Shape = { kind: 'text'; text: string } | { kind: 'fields'; row: Row } | { kind: 'transcript' | 'list'; rows: Row[] }

function readShape(result: string): Shape {
  const text = result.trim()
  try {
    const whole: unknown = JSON.parse(text)
    if (Array.isArray(whole) && whole.length > 0 && whole.every(isRecord)) return listOrTranscript(whole)
    if (isRecord(whole)) {
      const lists = Object.values(whole).filter((v) => Array.isArray(v) && v.length > 0 && v.every(isRecord)) as Row[][]
      if (lists.length === 1 && Object.keys(whole).length <= 2) return listOrTranscript(lists[0]!)
      return { kind: 'fields', row: whole }
    }
  } catch {}
  const lines = text.split('\n').filter((l) => l.trim())
  if (lines.length > 0 && lines.every((l) => l.trim().startsWith('{'))) {
    try {
      const rows = lines.map((l) => JSON.parse(l) as unknown)
      if (rows.every(isRecord)) return listOrTranscript(rows)
    } catch {}
  }
  return { kind: 'text', text }
}

const listOrTranscript = (rows: Row[]): Shape => (rows.every((r) => typeof r.role === 'string') ? { kind: 'transcript', rows } : { kind: 'list', rows })

const str = (v: unknown): string => (typeof v === 'string' ? v : v === undefined || v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v))

export function rowAuthor(row: Row): string {
  const role = str(row.role)
  if (role !== 'user') return role === 'assistant' ? 'agent' : role
  return str(row.from) || (row.fromScript ? `script ${str(row.fromScript)}` : row.fromApp ? `mini app ${str(row.fromApp)}` : 'person')
}

function TranscriptRow({ row }: { row: Row }) {
  const role = str(row.role)
  const who = rowAuthor(row)
  const ts = str(row.ts)
  const body = str(row.text) || [str(row.tool), str(row.title)].filter(Boolean).join(' · ')
  const isTool = !row.text && (row.tool || row.title)
  return (
    <li className="flex gap-2.5 text-xs" data-role={role}>
      <span className="w-14 shrink-0 truncate pt-px text-2xs text-ink-faint" title={ts}>
        {who}
      </span>
      <span className={`min-w-0 flex-1 whitespace-pre-wrap break-words leading-body ${isTool ? 'font-mono text-2xs text-ink-faint' : role === 'user' ? 'text-ink' : 'text-ink-muted'}`}>
        {body.length > 600 ? `${body.slice(0, 600)}…` : body}
      </span>
    </li>
  )
}

const TITLE_KEYS = ['name', 'title', 'text', 'label', 'summary', 'id']

function ItemRow({ row }: { row: Row }) {
  const key = TITLE_KEYS.find((k) => typeof row[k] === 'string' && row[k])
  const title = key ? str(row[key]) : ''
  const rest = Object.entries(row).filter(([k, v]) => k !== key && v !== null && v !== undefined && str(v).length <= 80)
  return (
    <li className="min-w-0 rounded-md bg-surface-hover/20 px-2.5 py-1.5">
      {title && <span className="block truncate text-xs text-ink">{title}</span>}
      {rest.length > 0 && (
        <span className="readout mt-0.5 block truncate text-2xs text-ink-faint">
          {rest.map(([k, v]) => `${k} ${str(v)}`).join(' · ')}
        </span>
      )}
    </li>
  )
}

function Fields({ row, whole }: { row: Row; whole?: boolean }) {
  return (
    <dl className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-1 text-xs" data-testid="centralu-call-fields">
      {Object.entries(row).map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-2xs text-ink-faint">{k}</dt>
          {whole ? (
            <dd className="min-w-0 whitespace-pre-wrap break-words">{isRecord(v) ? <Fields row={v} whole /> : typeof v === 'object' && v ? JSON.stringify(v, null, 2) : String(v)}</dd>
          ) : (
            <dd className="min-w-0 truncate text-ink-muted" title={str(v)}>
              {str(v)}
            </dd>
          )}
        </div>
      ))}
    </dl>
  )
}
