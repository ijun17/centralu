import { randomUUID } from 'node:crypto'
import type { CallToolResult } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { HOST_DATA_TOOL, NOTICE_TOOL, type BrokerCall, type BrokerToolName, type CallerTool } from './broker.js'
import { HOST_DATA, TRANSCRIPT_IS_A_RESOURCE, isHostCapability } from '../rules/capabilities.js'
import type { MiniappManifest } from '../rules/manifest.js'
import { mayCall } from '../rules/reach.js'
import type { MiniappRef } from '../rules/ref.js'
import type { ResourceDoor } from '../resources/port.js'
import type { MiniappIdent } from '../used-in/port.js'
import { RunRow, type RunLedger } from '../runtime/runs.js'
import { errorMessage, sameApp } from '@cc/protocol'
import { NO_AGENT_ADAPTER } from '../../kernel/tool-answers.js'

export type DeskMiniapp = {
  ref: MiniappRef
  name: string
  manifest: MiniappManifest
}

export type AgentRunRequest = {
  app: MiniappRef
  appName: string
  tool: string
  task: string
  choices?: string[]
  callers: AgentCaller[]
}

export type AgentCaller = { kind: 'session'; sessionId: string } | { kind: 'person' } | { kind: 'unknown' }

export type AgentRunResult = { sessionId: string; mailId: string }

export type DeskMiniapps = {
  called(id: string): MiniappIdent[]
  name(ref: MiniappRef): string
  redactor(ref: MiniappRef): (text: string) => string
  chain(runId: string): { ref: MiniappRef; tool: string }[]
  agentCallers(ref: MiniappRef): AgentCaller[]
  noticeSession(ref: MiniappRef, address: string): string | null
  resources(ref: MiniappRef): ResourceDoor | null
  call(
    ref: MiniappRef,
    tool: string,
    args: Record<string, unknown>,
    caller: { kind: 'app'; parentRunId: string },
    opts: { signal: AbortSignal },
  ): Promise<{ status: string; result: CallToolResult | null; error: string | null }>
}

export type CallOrigin = { kind: 'session'; sessionId: string } | { kind: 'view'; app: MiniappRef }

export type BrokerHost = {
  defaultAgentTool(projectId: string | null): string | null
  startAgent(req: AgentRunRequest): Promise<AgentRunResult>
  agentLabel(tool: string): string
  appNotice?(sessionId: string, text: string, app: { appId: string; projectId: string | null; name: string }): Promise<void>
  appAnswers?(app: MiniappRef, mailId: string): Record<string, unknown> | null
  appArchive?(app: MiniappRef, sessionId: string): Promise<{ archived: string } | { refused: string }>
}

const CHAIN_DEPTH_MAX = 3

const CallMiniappArgs = z.object({
  app: z.string(),
  tool: z.string(),
  args: z.record(z.string(), z.unknown()).optional(),
})

export function resolveCallTarget(asker: MiniappRef, called: readonly MiniappIdent[]): MiniappRef | 'none' | 'several' {
  const within = called.filter((a) => mayCall(a, asker.projectId))
  const target = within.find((a) => a.projectId === asker.projectId) ?? within[0]
  if (!target) return 'none'
  return target.projectId === asker.projectId || within.length === 1 ? { projectId: target.projectId, appId: target.appId } : 'several'
}

const HostDataArgs = z.object({ name: z.string(), args: z.record(z.string(), z.unknown()).optional() })

const RunAgentArgs = z.object({
  task: z.string(),
  choices: z.array(z.string()).optional(),
  tool: z.string().optional(),
})

const NOT_DECLARED = 'this mini app did not declare "uses": { "agent": … } in its manifest — a mini app may run an agent only if its manifest says so'

type Settled = { status: 'ok' | 'error' | 'rejected'; result: CallToolResult }
type Answer = Settled | { status: 'delegated'; result: CallToolResult }

const refuse = (text: string): Settled => ({ status: 'rejected', result: { content: [{ type: 'text', text }], isError: true } })
const fail = (text: string): Settled => ({ status: 'error', result: { content: [{ type: 'text', text }], isError: true } })
const firstText = (r: CallToolResult): string => r.content.find((c): c is { type: 'text'; text: string } => c.type === 'text')?.text ?? ''

function brokerRow(ledger: RunLedger | null, app: MiniappRef, tool: BrokerToolName, args: Record<string, unknown>, parentRunId: string | null, redact: (text: string) => string): RunRow {
  return new RunRow(
    ledger,
    {
      id: `run_${randomUUID()}`,
      projectId: app.projectId,
      appId: app.appId,
      kind: 'broker',
      tool,
      callerKind: 'app',
      callerSessionId: null,
      parentRunId,
      createdAt: Date.now(),
    },
    args,
    redact,
  )
}

function pickAgentTool(declared: boolean | string[] | undefined, requested: string | undefined, fallback: string | null): { tool: string } | { error: string } {
  if (declared === true) {
    if (!fallback) return { error: NO_AGENT_ADAPTER }
    if (requested !== undefined && requested !== fallback) {
      return {
        error:
          `this mini app declared "agent": true, which lets it use the person's default agent (${fallback}) only. ` +
          `To ask for ${requested} by name, list it in its manifest: "uses": { "agent": ["${requested}"] }`,
      }
    }
    return { tool: fallback }
  }
  const list = Array.isArray(declared) ? declared : []
  if (list.length === 0) return { error: NOT_DECLARED }
  if (requested !== undefined) {
    return list.includes(requested) ? { tool: requested } : { error: `${requested} is not in this mini app's "uses.agent" (${list.join(', ')})` }
  }
  return { tool: fallback && list.includes(fallback) ? fallback : list[0]! }
}

export class BrokerDesk {
  private host: BrokerHost | null = null
  constructor(
    private apps: DeskMiniapps,
    private ledger: RunLedger | null = null,
  ) {}

  attach(host: BrokerHost | null): void {
    this.host = host
  }

  async handle(app: DeskMiniapp, tool: CallerTool, args: Record<string, unknown>, call: BrokerCall): Promise<CallToolResult> {
    const row = brokerRow(this.ledger, app.ref, tool, args, call.parentRunId, this.apps.redactor(app.ref))
    if (tool !== 'call_app') row.open()
    try {
      const a = tool === 'run_agent' ? await this.runAgent(app, args, call, row) : await this.callApp(app, args, call)
      if (a.status !== 'delegated') row.close(a.status, a.status === 'ok' ? null : firstText(a.result), a.status === 'error' ? a.result : null)
      return a.result
    } catch (e) {
      row.close(call.signal.aborted ? 'cancelled' : 'error', (e as Error).message)
      throw e
    }
  }

  async hostData(app: DeskMiniapp, args: Record<string, unknown>, parentRunId: string | null): Promise<CallToolResult> {
    const row = parentRunId === null ? null : brokerRow(this.ledger, app.ref, HOST_DATA_TOOL, args, parentRunId, this.apps.redactor(app.ref))
    row?.open()
    const a = await this.readHostData(app, args).catch((e: unknown) => fail(`host_data failed: ${errorMessage(e)}`))
    row?.close(a.status, a.status === 'ok' ? null : firstText(a.result), a.status === 'error' ? a.result : null)
    return a.result
  }

  refused(app: DeskMiniapp, tool: CallerTool, args: Record<string, unknown>, why: string): void {
    brokerRow(this.ledger, app.ref, tool, args, null, this.apps.redactor(app.ref)).close('rejected', why)
  }

  async notice(app: DeskMiniapp, address: string, text: string): Promise<string | null> {
    const sessionId = this.apps.noticeSession(app.ref, address)
    const row = brokerRow(this.ledger, app.ref, NOTICE_TOOL, { session: sessionId, text }, null, this.apps.redactor(app.ref))
    const refuse = (why: string) => {
      row.close('rejected', why)
      return why
    }
    if (!app.manifest.uses.notices) {
      return refuse('notify refused: this mini app does not declare "uses": { "notices": true } in its manifest')
    }
    if (!sessionId) return refuse('notify refused: not an address this mini app was given with a call (a session that called it)')
    const host = this.host
    if (!host?.appNotice) return refuse('notify is unavailable: this Centralu has no sessions to tell')
    row.open()
    try {
      await host.appNotice(sessionId, text, { appId: app.ref.appId, projectId: app.ref.projectId, name: app.name })
    } catch (e) {
      return refuse(`notify was not sent: ${(e as Error).message}`)
    }
    row.close('ok', null)
    return null
  }

  async archive(app: DeskMiniapp, sessionId: string): Promise<{ archived: string } | { refused: string }> {
    const declared = app.manifest.uses.agent
    if (!declared || (Array.isArray(declared) && declared.length === 0)) return { refused: `archive refused: ${NOT_DECLARED}` }
    return (await this.host?.appArchive?.(app.ref, sessionId)) ?? { refused: 'archive is unavailable: this Centralu has no agent sessions' }
  }

  answers(ref: MiniappRef, mailId: string): { answers: Record<string, unknown> } | { refused: string } {
    const answers = this.host?.appAnswers?.(ref, mailId)
    return answers ? { answers } : { refused: `answers refused: ${JSON.stringify(mailId)} is not a mail this mini app sent` }
  }

  private async readHostData(app: DeskMiniapp, raw: Record<string, unknown>): Promise<Settled> {
    const parsed = HostDataArgs.safeParse(raw)
    if (!parsed.success) return fail(`host_data: ${parsed.error.issues.map((i) => i.message).join('; ')}`)
    const { name } = parsed.data
    if (!isHostCapability(name)) {
      return refuse(`host_data: Centralu has no host capability "${name}" — it can give: ${HOST_DATA.join(', ')}`)
    }
    if (name === 'sessions.transcript') return refuse(TRANSCRIPT_IS_A_RESOURCE)
    const declared = app.manifest.uses.host ?? []
    if (!declared.includes(name)) {
      return refuse(`host_data refused: "${name}" is not in this mini app's "uses.host" — declare it in its manifest: "uses": { "host": ["${name}"] }`)
    }
    const door = this.apps.resources(app.ref)
    if (!door) return refuse('host_data is unavailable: this Centralu has no host data to give')
    const data = name === 'sessions.list' ? door.sessions() : await door.git(String(app.ref.projectId))
    if (!data) return refuse('git.status refused: this mini app is not used in the project it is in. Add that project under "Used in" on the mini app in Settings')
    return { status: 'ok', result: { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data } }
  }

  private async runAgent(app: DeskMiniapp, raw: Record<string, unknown>, call: BrokerCall, row: RunRow): Promise<Answer> {
    const parsed = RunAgentArgs.safeParse(raw)
    if (!parsed.success) return fail(`run_agent: ${parsed.error.issues.map((i) => i.message).join('; ')}`)
    const { task, choices, tool: requested } = parsed.data
    if (!task.trim()) return fail('run_agent needs a task')
    const declared = app.manifest.uses.agent
    if (!declared || (Array.isArray(declared) && declared.length === 0)) return refuse(`run_agent refused: ${NOT_DECLARED}`)
    const host = this.host
    if (!host) return refuse('run_agent is unavailable: this Centralu has no agent sessions to lend')
    const picked = pickAgentTool(declared, requested, host.defaultAgentTool(app.ref.projectId))
    if ('error' in picked) return refuse(`run_agent refused: ${picked.error}`)

    const r = await host.startAgent({ app: app.ref, appName: app.name, tool: picked.tool, task, ...(choices?.length ? { choices } : {}), callers: this.apps.agentCallers(app.ref) })
    row.agent = { request: task }
    row.link(r.sessionId)
    const out = { sessionId: r.sessionId, mailId: r.mailId }
    return { status: 'ok', result: { content: [{ type: 'text', text: JSON.stringify(out) }], structuredContent: out } }
  }

  private async callApp(app: DeskMiniapp, raw: Record<string, unknown>, call: BrokerCall): Promise<Answer> {
    const parsed = CallMiniappArgs.safeParse(raw)
    if (!parsed.success) return fail(`call_app: ${parsed.error.issues.map((i) => i.message).join('; ')}`)
    const { app: id, tool, args } = parsed.data
    const listed = app.manifest.uses.apps ?? []
    if (!listed.includes(id)) {
      return refuse(
        `call_app refused: "${id}" is not in this mini app's "uses.miniapps"${listed.length ? ` (${listed.join(', ')})` : ''} — ` +
          'a mini app may call only the mini apps its manifest lists',
      )
    }
    const target = resolveCallTarget(app.ref, this.apps.called(id))
    if (typeof target === 'string') {
      return fail(
        target === 'several'
          ? `call_app: more than one project is a mini app called "${id}", so it is not clear which one to call`
          : `call_app: there is no mini app "${id}" in this project, and no project is a mini app called that`,
      )
    }
    const path = this.apps.chain(call.parentRunId)
    const shown = [...path, { ref: target, tool }].map((p) => `${p.ref.appId}.${p.tool}`).join(' → ')
    if (path.some((p) => sameApp(p.ref, target) && p.tool === tool)) {
      return refuse(`call_app refused: ${id}.${tool} is already running in this chain (${shown}) — calling it again would go round in a loop`)
    }
    if (path.length >= CHAIN_DEPTH_MAX) {
      return refuse(
        `call_app refused: this chain would be ${path.length + 1} mini app calls deep (${shown}) — ` +
          `Centralu stops a chain at ${CHAIN_DEPTH_MAX} so mini apps cannot call each other without end`,
      )
    }
    const o = await this.apps.call(target, tool, args ?? {}, { kind: 'app', parentRunId: call.parentRunId }, { signal: call.signal })
    if (o.result) return { status: 'delegated', result: o.status === 'ok' ? o.result : { ...o.result, isError: true } }
    const how = o.status === 'cancelled' ? 'was cancelled' : o.status === 'rejected' ? 'was refused' : 'failed'
    return { status: 'delegated', result: { content: [{ type: 'text', text: `call_app: ${id}.${tool} ${how} — ${o.error ?? 'no reason was given'}` }], isError: true } }
  }
}
