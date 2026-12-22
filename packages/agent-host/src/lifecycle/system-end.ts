import { failureExcerpt } from '@cc/protocol'
import { systemStoppingQueries } from '../os.js'
import { realOs } from '../os/real.js'

export const SYSTEM_END_FILE = 'system-end.json'

export type SystemEnd = { at: number }

export class SystemEndNotice {
  private at: number | null = null
  private notices = 0

  constructor(
    private readonly o: {
      write: (end: SystemEnd | null) => void
      now?: () => number
      setTimer?: (f: () => void, ms: number) => void
      outlived?: () => void
    },
  ) {}

  notice(at: number = (this.o.now ?? Date.now)()): void {
    if (this.at !== null) return
    this.at = at
    const n = ++this.notices
    this.flush()
    const setTimer = this.o.setTimer ?? ((f, ms) => void setTimeout(f, ms).unref())
    setTimer(() => {
      if (this.notices !== n || this.at === null) return
      this.o.outlived?.()
      this.cancel()
    }, SYSTEM_END_TAIL_MS)
  }

  cancel(): void {
    if (this.at === null) return
    this.at = null
    this.flush()
  }

  private flush(): void {
    this.o.write(this.at === null ? null : { at: this.at })
  }
}

export function parseSystemEnd(text: string): SystemEnd | null {
  let r: unknown
  try {
    r = JSON.parse(text)
  } catch {
    return null
  }
  if (typeof r !== 'object' || r === null || !('v' in r) || r.v !== 1 || !('at' in r) || typeof r.at !== 'number') return null
  return { at: r.at }
}

export const systemEndText = (end: SystemEnd): string => `${JSON.stringify({ v: 1, at: end.at })}\n`

export const SYSTEM_END_LEAD_MS = 30_000
export const SYSTEM_END_TAIL_MS = 2 * 60_000

const inSystemEnd = (end: SystemEnd | null | undefined, ts: number): boolean =>
  !!end && ts >= end.at - SYSTEM_END_LEAD_MS && ts <= end.at + SYSTEM_END_TAIL_MS

export const cutBySystemEnd = (end: SystemEnd | null | undefined, lastTs: number | undefined): boolean =>
  !!end && (lastTs === undefined || lastTs <= end.at + SYSTEM_END_TAIL_MS)

function errorOf(payload: unknown): { code: string; message: string } | undefined {
  if (typeof payload !== 'object' || payload === null || !('type' in payload) || payload.type !== 'error') return undefined
  const error = 'error' in payload && typeof payload.error === 'object' && payload.error !== null ? payload.error : {}
  return {
    code: 'code' in error && typeof error.code === 'string' ? error.code : '',
    message: 'message' in error && typeof error.message === 'string' ? error.message : '',
  }
}

const errorCodeOf = (payload: unknown): string | undefined => errorOf(payload)?.code

export function lastErrorIn(rows: readonly { payload: unknown }[]): string | null {
  const last = rows.findLast((r) => errorOf(r.payload) !== undefined)
  return (last && failureExcerpt(errorOf(last.payload)?.message ?? '')) || null
}

export function crashedInSystemEnd(s: { state: string }, rows: readonly { ts: number; payload: unknown }[], end: SystemEnd | null | undefined): boolean {
  if (s.state !== 'error' || !end) return false
  const last = rows.findLast((r) => {
    const code = errorCodeOf(r.payload)
    return code !== undefined && code !== 'internal'
  })
  return !!last && errorCodeOf(last.payload) === 'adapter_crashed' && inSystemEnd(end, last.ts)
}

type Query = { kill(signal?: NodeJS.Signals): boolean }
type RunQuery = (command: string, args: readonly string[], options: { timeoutMs: number; onChild: (child: Query) => void }) => Promise<{ stdout: Buffer }>

export function askSystemStopping(
  o: { queries?: readonly (readonly string[])[] | null; run?: RunQuery; timeoutMs?: number } = {},
): { stopping: Promise<boolean> | null; end: () => void } {
  const queries = (o.queries === undefined ? systemStoppingQueries() : o.queries) ?? []
  const children = new Set<Query>()
  const end = () => {
    for (const child of children) child.kill('SIGKILL')
    children.clear()
  }
  if (queries.length === 0) return { stopping: null, end }
  const timeoutMs = o.timeoutMs ?? 1000
  const run: RunQuery = o.run ?? ((command, args, options) => realOs().processes.run(command, args, options))
  const stopping = new Promise<boolean>((resolve) => {
    let left = queries.length
    const answered = (yes: boolean) => {
      if (yes) resolve(true)
      else if (--left === 0) resolve(false)
    }
    for (const [command, ...args] of queries) {
      if (command === undefined) {
        answered(false)
        continue
      }
      run(command, args, { timeoutMs, onChild: (child) => void children.add(child) }).then(
        (r) => answered(String(r.stdout).trim() === 'stopping'),
        () => answered(false),
      )
    }
    setTimeout(() => resolve(false), timeoutMs).unref()
  })
  stopping.finally(end).catch(() => {})
  return { stopping, end }
}
