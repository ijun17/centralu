import { randomUUID } from 'node:crypto'
import type { CallToolResult } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { NOTICE_TOOL, type BrokerCall, type BrokerToolName } from './broker.js'
import {
  HOST_CAPABILITIES,
  capabilityKey,
  hostCapabilityText,
  isHostCapability,
  type Capability,
  type CapabilityBook,
  type HostCapability,
} from './capabilities.js'
import type { AppManifest } from './manifest.js'
import type { AppRef } from './ref.js'
import { RunRow, type RunLedger } from './runs.js'
import { sameApp } from '@cc/protocol'
import { NO_AGENT_ADAPTER } from '../../kernel/tool-answers.js'

export type DeskApp = {
  ref: AppRef
  name: string
  manifest: AppManifest
}

export type AgentRunRequest = {
  app: AppRef
  appName: string
  tool: string
  task: string
  choices?: string[]
  callers: AgentCaller[]
}

export type AgentCaller = { kind: 'session'; sessionId: string } | { kind: 'person' } | { kind: 'unknown' }

export type AgentRunResult = { sessionId: string; mailId: string }

export type DeskApps = {
  has(ref: AppRef): boolean
  roots(id: string): AppRef[]
  name(ref: AppRef): string
  redactor(ref: AppRef): (text: string) => string
  chain(runId: string): { ref: AppRef; tool: string }[]
  agentCallers(ref: AppRef): AgentCaller[]
  denied(runId: string, denial: CapabilityDenial): void
  noticeSession(ref: AppRef, address: string): string | null
  call(
    ref: AppRef,
    tool: string,
    args: Record<string, unknown>,
    caller: { kind: 'app'; parentRunId: string },
    opts: { signal: AbortSignal },
  ): Promise<{ status: string; result: CallToolResult | null; error: string | null }>
}

export type CapabilityDenial = { app: AppRef; name: string; capability: string; text: string }

export type CapabilityOrigin = { kind: 'session'; sessionId: string } | { kind: 'view'; app: AppRef }

export type BrokerHost = {
  defaultAgentTool(projectId: string | null): string | null
  startAgent(req: AgentRunRequest): Promise<AgentRunResult>
  hostData(name: HostCapability, app: AppRef): Promise<Record<string, unknown>>
  agentLabel(tool: string): string
  appNotice?(sessionId: string, text: string, app: { appId: string; projectId: string | null; name: string }): Promise<void>
  appAnswers?(app: AppRef, mailId: string): Record<string, unknown> | null
  appArchive?(app: AppRef, sessionId: string): Promise<{ archived: string } | { refused: string }>
}

const CHAIN_DEPTH_MAX = 3

const CallAppArgs = z.object({
  app: z.string(),
  tool: z.string(),
  args: z.record(z.string(), z.unknown()).optional(),
})

export function resolveCallTarget(asker: AppRef, id: string, has: (ref: AppRef) => boolean, roots: (id: string) => AppRef[] = () => []): AppRef | null {
  if (asker.projectId !== null) {
    const same = { projectId: asker.projectId, appId: id }
    if (has(same)) return same
  }
  const user = { projectId: null, appId: id }
  if (has(user)) return user
  const found = roots(id)
  return found.length === 1 ? found[0]! : null
}

const HostDataArgs = z.object({ name: z.string(), args: z.record(z.string(), z.unknown()).optional() })

const RunAgentArgs = z.object({
  task: z.string(),
  choices: z.array(z.string()).optional(),
  tool: z.string().optional(),
})

export type CapabilityDecisionListed = { capability: string; text: string; decision: 'allow' | 'deny'; decidedAt: number; current: boolean }

function deniedText(tool: BrokerToolName, appName: string, text: string): string {
  return `${tool} refused: the person did not allow ${appName} to ${text}. They can change this in the app's Runs panel (Permissions → Forget).`
}

const NOT_DECLARED = 'this app did not declare "uses": { "agent": … } in centralu.app.json — an app may run an agent only if its manifest says so'

type Answer = { status: 'ok' | 'error' | 'rejected' | 'delegated'; result: CallToolResult }

const refuse = (text: string): Answer => ({ status: 'rejected', result: { content: [{ type: 'text', text }], isError: true } })
const fail = (text: string): Answer => ({ status: 'error', result: { content: [{ type: 'text', text }], isError: true } })
const firstText = (r: CallToolResult): string => r.content.find((c): c is { type: 'text'; text: string } => c.type === 'text')?.text ?? ''

function brokerRow(ledger: RunLedger | null, app: AppRef, tool: BrokerToolName | typeof NOTICE_TOOL, args: Record<string, unknown>, parentRunId: string | null, redact: (text: string) => string): RunRow {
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
          `this app declared "agent": true, which lets it use the person's default agent (${fallback}) only. ` +
          `To ask for ${requested} by name, list it in centralu.app.json: "uses": { "agent": ["${requested}"] }`,
      }
    }
    return { tool: fallback }
  }
  const list = Array.isArray(declared) ? declared : []
  if (list.length === 0) return { error: NOT_DECLARED }
  if (requested !== undefined) {
    return list.includes(requested) ? { tool: requested } : { error: `${requested} is not in this app's "uses.agent" (${list.join(', ')})` }
  }
  return { tool: fallback && list.includes(fallback) ? fallback : list[0]! }
}

export class BrokerDesk {
  private host: BrokerHost | null = null
  constructor(
    private apps: DeskApps,
    private book: CapabilityBook,
    private ledger: RunLedger | null = null,
  ) {}

  attach(host: BrokerHost | null): void {
    this.host = host
  }

  async handle(app: DeskApp, tool: BrokerToolName, args: Record<string, unknown>, call: BrokerCall): Promise<CallToolResult> {
    const row = brokerRow(this.ledger, app.ref, tool, args, call.parentRunId, this.apps.redactor(app.ref))
    if (tool !== 'call_app') row.open()
    try {
      const a =
        tool === 'run_agent' ? await this.runAgent(app, args, call, row) : tool === 'call_app' ? await this.callApp(app, args, call) : await this.hostData(app, args, call)
      if (a.status !== 'delegated') row.close(a.status, a.status === 'ok' ? null : firstText(a.result), a.status === 'error' ? a.result : null)
      return a.result
    } catch (e) {
      row.close(call.signal.aborted ? 'cancelled' : 'error', (e as Error).message)
      throw e
    }
  }

  refused(app: DeskApp, tool: BrokerToolName, args: Record<string, unknown>, why: string): void {
    brokerRow(this.ledger, app.ref, tool, args, null, this.apps.redactor(app.ref)).close('rejected', why)
  }

  async notice(app: DeskApp, address: string, text: string): Promise<string | null> {
    const sessionId = this.apps.noticeSession(app.ref, address)
    const row = brokerRow(this.ledger, app.ref, NOTICE_TOOL, { session: sessionId, text }, null, this.apps.redactor(app.ref))
    const refuse = (why: string) => {
      row.close('rejected', why)
      return why
    }
    if (!app.manifest.uses.notices) {
      return refuse('notify refused: this app does not declare "uses": { "notices": true } in centralu.app.json')
    }
    if (!sessionId) return refuse('notify refused: not an address this app was given with a call (a session that called it)')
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

  async archive(app: DeskApp, sessionId: string): Promise<{ archived: string } | { refused: string }> {
    const declared = app.manifest.uses.agent
    if (!declared || (Array.isArray(declared) && declared.length === 0)) return { refused: `archive refused: ${NOT_DECLARED}` }
    return (await this.host?.appArchive?.(app.ref, sessionId)) ?? { refused: 'archive is unavailable: this Centralu has no agent sessions' }
  }

  answers(ref: AppRef, mailId: string): { answers: Record<string, unknown> } | { refused: string } {
    const answers = this.host?.appAnswers?.(ref, mailId)
    return answers ? { answers } : { refused: `answers refused: ${JSON.stringify(mailId)} is not a mail this app sent` }
  }

  private async hostData(app: DeskApp, raw: Record<string, unknown>, call: BrokerCall): Promise<Answer> {
    const parsed = HostDataArgs.safeParse(raw)
    if (!parsed.success) return fail(`host_data: ${parsed.error.issues.map((i) => i.message).join('; ')}`)
    const { name } = parsed.data
    if (!isHostCapability(name)) {
      return refuse(`host_data: Centralu has no host capability "${name}" — it can give: ${HOST_CAPABILITIES.join(', ')}`)
    }
    const declared = app.manifest.uses.host ?? []
    if (!declared.includes(name)) {
      return refuse(`host_data refused: "${name}" is not in this app's "uses.host" — declare it in centralu.app.json: "uses": { "host": ["${name}"] }`)
    }
    const host = this.host
    if (!host) return refuse('host_data is unavailable: this Centralu has no host data to give')
    const denied = this.permit('host_data', app, { kind: 'host', name }, hostCapabilityText(name, app.ref.projectId === null ? 'user' : 'project'), call)
    if (denied) return denied
    const data = await host.hostData(name, app.ref)
    return { status: 'ok', result: { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data } }
  }

  private async runAgent(app: DeskApp, raw: Record<string, unknown>, call: BrokerCall, row: RunRow): Promise<Answer> {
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

    const denied = this.permit('run_agent', app, { kind: 'agent', tool: picked.tool }, `run an agent (${host.agentLabel(picked.tool)}) in a new session`, call)
    if (denied) return denied

    const r = await host.startAgent({ app: app.ref, appName: app.name, tool: picked.tool, task, ...(choices?.length ? { choices } : {}), callers: this.apps.agentCallers(app.ref) })
    row.agent = { request: task }
    row.link(r.sessionId)
    const out = { sessionId: r.sessionId, mailId: r.mailId }
    return { status: 'ok', result: { content: [{ type: 'text', text: JSON.stringify(out) }], structuredContent: out } }
  }

  private async callApp(app: DeskApp, raw: Record<string, unknown>, call: BrokerCall): Promise<Answer> {
    const parsed = CallAppArgs.safeParse(raw)
    if (!parsed.success) return fail(`call_app: ${parsed.error.issues.map((i) => i.message).join('; ')}`)
    const { app: id, tool, args } = parsed.data
    const listed = app.manifest.uses.apps ?? []
    if (!listed.includes(id)) {
      return refuse(
        `call_app refused: "${id}" is not in this app's "uses.apps"${listed.length ? ` (${listed.join(', ')})` : ''} — ` +
          'an app may call only the apps its manifest lists',
      )
    }
    const target = resolveCallTarget(app.ref, id, (r) => this.apps.has(r), (i) => this.apps.roots(i))
    if (!target) {
      const several = this.apps.roots(id).length > 1
      return fail(
        several
          ? `call_app: more than one project is an app called "${id}", so it is not clear which one to call`
          : app.ref.projectId === null
            ? `call_app: there is no app "${id}" in your user folder, and no project is an app called that`
            : `call_app: there is no app "${id}" in this project or in your user folder, and no project is an app called that`,
      )
    }
    const path = this.apps.chain(call.parentRunId)
    const shown = [...path, { ref: target, tool }].map((p) => `${p.ref.appId}.${p.tool}`).join(' → ')
    if (path.some((p) => sameApp(p.ref, target) && p.tool === tool)) {
      return refuse(`call_app refused: ${id}.${tool} is already running in this chain (${shown}) — calling it again would go round in a loop`)
    }
    if (path.length >= CHAIN_DEPTH_MAX) {
      return refuse(
        `call_app refused: this chain would be ${path.length + 1} app calls deep (${shown}) — ` +
          `Centralu stops a chain at ${CHAIN_DEPTH_MAX} so apps cannot call each other without end`,
      )
    }
    const where = target.projectId === null && app.ref.projectId !== null ? ' from your user folder' : ''
    const denied = this.permit('call_app', app, { kind: 'app', target }, `call the app "${this.apps.name(target)}"${where}`, call)
    if (denied) return denied
    const o = await this.apps.call(target, tool, args ?? {}, { kind: 'app', parentRunId: call.parentRunId }, { signal: call.signal })
    if (o.result) return { status: 'delegated', result: o.status === 'ok' ? o.result : { ...o.result, isError: true } }
    const how = o.status === 'cancelled' ? 'was cancelled' : o.status === 'rejected' ? 'was refused' : 'failed'
    return { status: 'delegated', result: { content: [{ type: 'text', text: `call_app: ${id}.${tool} ${how} — ${o.error ?? 'no reason was given'}` }], isError: true } }
  }

  private permit(tool: BrokerToolName, app: DeskApp, capability: Capability, text: string, call: BrokerCall): Answer | null {
    const key = capabilityKey(capability)
    const known = this.book.get(app.ref, key)
    if (!known || known.decision === 'allow') return null
    this.apps.denied(call.parentRunId, { app: app.ref, name: app.name, capability: key, text })
    return refuse(deniedText(tool, app.name, text))
  }

  permissions(ref: AppRef): (CapabilityDecisionListed)[] {
    return this.book
      .list(ref)
      .filter((d) => d.decision === 'deny')
      .sort((a, b) => b.decidedAt - a.decidedAt)
      .map((d) => ({ capability: d.capability, text: d.text, decision: d.decision, decidedAt: d.decidedAt, current: true }))
  }

  forgetPermission(ref: AppRef, capability: string): void {
    this.book.forget(ref, capability)
  }
}
