import { TOOL_NAMES } from '../../tools/roles.js'
import { servedTools } from '../../tools/runner.js'
import type { CreateSessionOpts } from '../contract.js'
import { differs, streamJsonCodec, type FrameCodec, type OwnAnswers, type Recording } from '../frames/replay.test-helpers.js'
import { CENTRALU_MCP_NAME } from './centralu-mcp.js'

export function centraluAnswers(session: Partial<CreateSessionOpts>): OwnAnswers {
  const role = session.centraluTools?.role ?? 'assistant'
  return {
    server: CENTRALU_MCP_NAME,
    check(method, result) {
      if (method === 'initialize') return differs('the instructions', result.instructions ?? '', '', 'the code')
      const listed = Array.isArray(result.tools) ? result.tools.map((t: { name: string; description: string; inputSchema?: { $schema?: string; properties?: object } }) => ({ name: t.name, description: t.description, parameters: Object.keys(t.inputSchema?.properties ?? {}), schemaLine: t.inputSchema?.$schema ?? 'left out' })) : result.tools
      return differs('the tools', listed, servedTools(role).map((t) => ({ name: t.name, description: t.description, parameters: Object.keys(t.shape), schemaLine: 'left out' })), 'the code')
    },
  }
}

export function servedOldTools(recording: Recording): boolean {
  return recording.frames.some((f) => {
    const listed = (f.msg?.response as { response?: { mcp_response?: { result?: { tools?: unknown } } } } | undefined)?.response?.mcp_response?.result?.tools
    return f.dir === 'out' && Array.isArray(listed) && listed.some((t: { name?: unknown }) => !TOOL_NAMES.some((n) => n === t.name))
  })
}

export function withoutAllowedAsks(recording: Recording): Recording {
  const stillAsked = (tool: unknown) => tool === 'AskUserQuestion' || tool === 'ExitPlanMode' || String(tool).startsWith(`mcp__${CENTRALU_MCP_NAME}__`)
  const asks = new Set(
    recording.frames.flatMap((f) => {
      const request = f.msg?.request as { subtype?: string; tool_name?: string } | undefined
      return f.dir === 'in' && request?.subtype === 'can_use_tool' && !stillAsked(request.tool_name) ? [f.msg!.request_id] : []
    }),
  )
  const answers = (f: Recording['frames'][number]) => (f.msg?.response as { request_id?: unknown } | undefined)?.request_id
  return { ...recording, frames: recording.frames.filter((f) => !asks.has(f.dir === 'in' ? f.msg?.request_id : answers(f))) }
}

export function claudeCodec(cwd: string, recording: Recording, session: Partial<CreateSessionOpts>, host = false): FrameCodec {
  const old = servedOldTools(recording)
  return host || old ? streamJsonCodec(cwd, { hostAnswers: true, noPrompt: old }) : streamJsonCodec(cwd, { own: centraluAnswers(session) })
}
