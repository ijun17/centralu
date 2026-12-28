import { CENTRALU_MCP_NAME } from '../contract/tool-contract.js'
import type { EventSink } from '../contract.js'
import type { CodexClient, ServerRequest } from './client.js'
import { paramsOf } from './params.js'
import { askedMcpInput, askRefused } from '../session-kit.js'
import { asObj } from '../../kernel/json-value.js'

export type RequestsHost = {
  readonly sessionId: string
  emit: EventSink
  readonly client: Pick<CodexClient, 'respond' | 'refuse'>
  readonly ownServer: boolean
}

const REFUSED: Readonly<Record<string, { asked: string; answer: unknown }>> = {
  'item/commandExecution/requestApproval': { asked: 'asked to run a command', answer: { decision: 'decline' } },
  'item/fileChange/requestApproval': { asked: 'asked to change files', answer: { decision: 'decline' } },
  'item/permissions/requestApproval': { asked: 'asked for more access', answer: { permissions: {}, scope: 'turn' } },
  'item/tool/requestUserInput': { asked: 'asked a question', answer: { answers: {} } },
}

export function answerCodexRequest(r: ServerRequest, { sessionId, emit, client, ownServer }: RequestsHost): void {
  const refused = (asked: string) => emit(askRefused(sessionId, 'Codex', asked, r.params))
  if (r.method === 'mcpServer/elicitation/request') {
    const p = paramsOf(r, 'mcpServer/elicitation/request')
    const leave = asObj(p._meta).codex_approval_kind === 'mcp_tool_call'
    const ours = leave && p.serverName === CENTRALU_MCP_NAME && ownServer
    if (!ours) refused(askedMcpInput(p.serverName))
    client.respond(r.id, { action: ours ? 'accept' : 'decline', content: null, _meta: null })
    return
  }
  const known = REFUSED[r.method]
  refused(known?.asked ?? `sent ${r.method}`)
  if (known) client.respond(r.id, known.answer)
  else client.refuse(r.id, r.method)
}
