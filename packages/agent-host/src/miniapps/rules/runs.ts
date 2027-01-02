import { createHash } from 'node:crypto'
import type { CallToolResult } from '@modelcontextprotocol/client'
import { sameApp, type AgentUse } from '@cc/protocol'
import { textHead } from '../../kernel/quoting.js'

const FAILURES_KEPT = 20
const SUMMARY_CHARS = 200
const KEPT_CHARS = 10_000

export type MiniappRunRow = {
  id: string
  projectId: string | null
  appId: string
  kind: 'tool' | 'broker'
  tool: string
  callerKind: 'view' | 'session' | 'app'
  callerSessionId: string | null
  parentRunId: string | null
  status: 'running' | 'ok' | 'error' | 'cancelled' | 'rejected'
  durationMs: number | null
  argsDigest: string
  argsSummary: string
  error: string | null
  createdAt: number
  sessionId: string | null
}

export type AgentTokens = NonNullable<AgentUse['tokens']>

export type MiniappRunListed = Omit<MiniappRunRow, 'callerKind' | 'status' | 'kind'> & {
  callerKind: string
  status: string
  kind: string
  tokens: AgentTokens | null
  failure: { args: string; result: string | null } | null
  kept?: boolean
}

export type AgentRunKept = { request: string; answer: string | null; output: string | null }

export type RunLedger = {
  begin(row: MiniappRunRow): void
  end(id: string, end: { status: MiniappRunRow['status']; durationMs: number; error: string | null; tokens?: AgentTokens | null; agent?: AgentRunKept | null }): void
  link(id: string, sessionId: string): void
  keepFailure(f: { runId: string; projectId: string | null; appId: string; args: string; result: string | null; createdAt: number }, keep: number): void
  list(projectId: string | null, appId: string, limit: number): MiniappRunListed[]
  agentUse(projectId: string | null, appId: string, since: number): AgentUse
  prune(before: number): number
  settleUnfinished(error: string): number
}

export function announcingLedger(inner: RunLedger, announce: (app: { projectId: string | null; appId: string }) => void): RunLedger {
  type App = { projectId: string | null; appId: string }
  const open = new Map<string, App[]>()
  const tell = (apps: readonly App[] | undefined) => {
    for (const a of apps ?? []) announce(a)
  }
  return {
    ...inner,
    begin(row) {
      inner.begin(row)
      const apps: App[] = [{ projectId: row.projectId, appId: row.appId }]
      for (const up of row.parentRunId ? (open.get(row.parentRunId) ?? []) : []) {
        if (!apps.some((a) => sameApp(a, up))) apps.push(up)
      }
      open.set(row.id, apps)
      tell(apps)
    },
    link(id, sessionId) {
      inner.link(id, sessionId)
      tell(open.get(id))
    },
    end(id, e) {
      inner.end(id, e)
      tell(open.get(id))
      open.delete(id)
    },
  }
}

export class RunRow {
  readonly id: string
  private described: ReturnType<typeof describeArgs> | null = null
  private closed = false
  agent: { request: string } | null = null

  constructor(
    private ledger: RunLedger | null,
    private head: Pick<MiniappRunRow, 'id' | 'projectId' | 'appId' | 'kind' | 'tool' | 'callerKind' | 'callerSessionId' | 'parentRunId' | 'createdAt'>,
    private args: unknown,
    private redact: (text: string) => string,
  ) {
    this.id = head.id
  }

  open(): void {
    if (this.described || !this.ledger) return
    this.described = describeArgs(this.args, this.redact)
    this.ledger.begin(this.running())
  }

  running(): MiniappRunRow {
    const { digest, summary } = this.described ?? describeArgs(this.args, this.redact)
    return { ...this.head, status: 'running', durationMs: null, argsDigest: digest, argsSummary: summary, error: null, sessionId: null }
  }

  link(sessionId: string): void {
    this.open()
    this.ledger?.link(this.id, sessionId)
  }

  summary(): string {
    return (this.described ?? describeArgs(this.args, this.redact)).summary
  }

  close(status: Exclude<MiniappRunRow['status'], 'running'>, error: string | null, result: CallToolResult | null = null): void {
    if (this.closed || !this.ledger || (status === 'ok' && !this.described)) return
    this.closed = true
    this.open()
    const t0 = this.head.createdAt
    const agent: AgentRunKept | null = this.agent ? { request: this.redact(this.agent.request), answer: null, output: null } : null
    this.ledger.end(this.id, { status, durationMs: Date.now() - t0, error: error === null ? null : textHead(this.redact(error), KEPT_CHARS), agent })
    if (status === 'error') {
      this.ledger.keepFailure(
        {
          runId: this.id,
          projectId: this.head.projectId,
          appId: this.head.appId,
          args: textHead(this.described!.json, KEPT_CHARS),
          result: result ? textHead(maskedJson(result, this.redact), KEPT_CHARS) : null,
          createdAt: t0,
        },
        FAILURES_KEPT,
      )
    }
  }
}

export function maskedJson(value: unknown, redact: (t: string) => string): string {
  return redact(JSON.stringify(maskStrings(value, redact)) ?? 'null')
}

function maskStrings(v: unknown, redact: (t: string) => string): unknown {
  if (typeof v === 'string') return redact(v)
  if (Array.isArray(v)) return v.map((x) => maskStrings(x, redact))
  if (v && typeof v === 'object') {
    const out = keyed()
    for (const [k, x] of Object.entries(v)) out[redact(k)] = maskStrings(x, redact)
    return out
  }
  return v
}

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys)
  if (v && typeof v === 'object') {
    const out = keyed()
    for (const k of Object.keys(v).sort()) out[k] = sortKeys((v as Record<string, unknown>)[k])
    return out
  }
  return v
}

function keyed(): Record<string, unknown> {
  return Object.create(null) as Record<string, unknown>
}

export function describeArgs(args: unknown, redact: (t: string) => string): { json: string; digest: string; summary: string } {
  const json = maskedJson(sortKeys(args), redact)
  const digest = createHash('sha256').update(json).digest('hex')
  const summary = json.length > SUMMARY_CHARS ? `${json.slice(0, SUMMARY_CHARS)}…` : json
  return { json, digest, summary }
}
