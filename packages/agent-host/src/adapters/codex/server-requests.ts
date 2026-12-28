
import { CENTRALU_MCP_NAME } from '../contract/tool-contract.js'
import type { ApprovalDecision, ApprovalDetail, ApprovalScope } from '@cc/protocol'
import type { EventSink } from '../contract.js'
import type { ServerRequest } from './client.js'
import { approvalDetailFrom, toCodexDecision } from './approvals.js'
import { paramsOf } from './params.js'
import { fileChangesOf } from './items.js'
import { askedMcpInput, askRefused, CardIds, PendingCards } from '../session-kit.js'
import { alwaysAllowKey } from '../always-allow.js'
import { Grants, type GrantAnswer } from '../core/grants.js'
import type { FileChange } from '../file-changes.js'
import { turnIdOf } from './turn-reads.js'
import { asObj, str } from '../../kernel/json-value.js'

export type RequestsHost = {
  readonly sessionId: string
  emit: EventSink
  respond(id: number | string, result: unknown): void
  refuse(id: number | string, method: string): void
  threadId(): string | null
  ownServer(): boolean
}

const REFUSED: Readonly<Record<string, { asked: string; answer: unknown }>> = {
  'item/permissions/requestApproval': { asked: 'asked for more access', answer: { permissions: {}, scope: 'turn' } },
  'item/tool/requestUserInput': { asked: 'asked a question', answer: { answers: {} } },
}

export class CodexRequests {
  readonly approvals = new PendingCards<OpenRequest>()
  private readonly ids = new CardIds()
  private readonly grants = new Grants(null)
  private fileChanges = new Map<string, { thread: string | null; changes: FileChange[] }>()

  constructor(private readonly host: RequestsHost) {}

  noteRequestEnded(n: { method: string; params?: unknown }): void {
    const p = (n.params ?? {}) as { threadId?: unknown; requestId?: unknown }
    if (n.method === 'serverRequest/resolved') {
      if (typeof p.requestId !== 'string' && typeof p.requestId !== 'number') return
      const serverId = String(p.requestId)
      this.closeApprovals((a) => String(a.serverId) === serverId)
      return
    }
    if (n.method !== 'turn/completed' && n.method !== 'turn/failed') return
    const turn = turnIdOf(n.params)
    if (typeof p.threadId !== 'string' || !turn) return
    this.closeApprovals((a) => a.threadId === p.threadId && a.turnId === turn)
  }

  closeApprovals(match?: (a: OpenRequest) => boolean): void {
    this.approvals.release((requestId) => {
      this.host.emit({ type: 'approval_resolved', sessionId: this.host.sessionId, requestId, decision: 'deny' })
    }, match)
  }

  noteFileChange(n: { method: string; params?: unknown }): void {
    const p = (n.params ?? {}) as { item?: Record<string, unknown>; itemId?: unknown; changes?: unknown; threadId?: unknown }
    const thread = typeof p.threadId === 'string' ? p.threadId : null
    if (n.method === 'turn/completed' || n.method === 'turn/failed') {
      const ended = thread ?? this.host.threadId()
      for (const [id, c] of this.fileChanges) if (c.thread === ended || (c.thread === null && ended === this.host.threadId())) this.fileChanges.delete(id)
      return
    }
    const patch = paramsOf(n, 'item/fileChange/patchUpdated')
    if (n.method === 'item/fileChange/patchUpdated' && typeof patch.itemId === 'string') {
      this.fileChanges.set(patch.itemId, { thread, changes: fileChangesOf(patch) })
      return
    }
    const item = p.item
    if (!item || item.type !== 'fileChange' || typeof item.id !== 'string') return
    if (n.method === 'item/started') this.fileChanges.set(item.id, { thread, changes: fileChangesOf(item) })
    else if (n.method === 'item/completed') this.fileChanges.delete(item.id)
  }

  onServerRequest(r: { id: number | string; method: string; params?: unknown }): void {
    if (r.method === 'mcpServer/elicitation/request') {
      const p = paramsOf(r, 'mcpServer/elicitation/request')
      const leave = asObj(p._meta).codex_approval_kind === 'mcp_tool_call'
      const ours = leave && p.serverName === CENTRALU_MCP_NAME && this.host.ownServer()
      if (!ours) this.host.emit(askRefused(this.host.sessionId, 'Codex', askedMcpInput(p.serverName), str(p.message)))
      this.host.respond(r.id, { action: ours ? 'accept' : 'decline', content: null, _meta: null })
      return
    }

    const known = REFUSED[r.method]
    if (known || (!r.method.includes('requestApproval') && !r.method.endsWith('Approval'))) {
      this.host.emit(askRefused(this.host.sessionId, 'Codex', known?.asked ?? `sent ${r.method}`, str(asObj(r.params).reason)))
      if (known) this.host.respond(r.id, known.answer)
      else this.host.refuse(r.id, r.method)
      return
    }
    const params = (typeof r.params === 'object' && r.params !== null ? r.params : {}) as Record<
      string,
      unknown
    >

    const itemId = str(paramsOf(r, 'item/fileChange/requestApproval').itemId)
    const detail = approvalDetailFrom(r.method, params, this.fileChanges.get(itemId)?.changes)

    this.answer(r, detail, this.grants.decide({ auto: false, alwaysAllowKey: alwaysAllowKey(detail) }))
  }

  private answer(r: ServerRequest, detail: ApprovalDetail, answer: GrantAnswer): void {
    if (answer.grant === 'allow') this.host.respond(r.id, { decision: 'accept' })
    else this.raiseCard(r, detail)
  }

  private raiseCard(r: ServerRequest, detail: ApprovalDetail): void {
    const requestId = this.ids.next('codex-req')
    this.approvals.set(requestId, requestOrigin(r))
    this.host.emit({ type: 'approval_request', sessionId: this.host.sessionId, requestId, detail })
  }

  applyRules(matchers: readonly string[]): void {
    this.grants.applyRules(matchers)
  }

  respondApproval(
    requestId: string,
    decision: ApprovalDecision,
    _scope?: ApprovalScope,
    matcher?: string,
  ): boolean {
    const open = this.approvals.take(requestId)
    if (open === undefined) return false
    const serverId = open.serverId

    this.grants.answered(decision, matcher)
    this.host.respond(serverId, { decision: toCodexDecision(decision) })
    this.host.emit({ type: 'approval_resolved', sessionId: this.host.sessionId, requestId, decision })
    return true
  }
}

export type OpenRequest = { serverId: number | string; threadId: string | null; turnId: string | null }

function requestOrigin(r: ServerRequest): OpenRequest {
  const views = [paramsOf(r, 'item/fileChange/requestApproval'), paramsOf(r, 'item/commandExecution/requestApproval'), paramsOf(r, 'mcpServer/elicitation/request')]
  const threadId = views.map((p) => p.threadId).find((v) => typeof v === 'string')
  const turnId = views.map((p) => p.turnId).find((v) => typeof v === 'string')
  return { serverId: r.id, threadId: typeof threadId === 'string' ? threadId : null, turnId: typeof turnId === 'string' ? turnId : null }
}
