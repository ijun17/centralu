import { TOOL_NAMES } from '../../tools/roles.js'
import { servedTools } from '../../tools/runner.js'
import type { CreateSessionOpts } from '../contract.js'
import { differs, streamJsonCodec, type FrameCodec, type OwnAnswers, type Recording } from '../frames/replay.test-helpers.js'
import { CENTRALU_MCP_NAME } from './centralu-mcp.js'

/**
 * What Centralu writes to the CLI itself, not the CLI: its server's answers to `initialize` and `tools/list`. They are made from the
 * tool definitions in this repository, so they are checked against those (the tools by name, words and parameters), not against
 * the copy a recording holds, which every change to a tool's words would outdate. The adapter's replay and the replay host of the
 * e2e scenarios both check them this way (#2133: a renamed help topic failed only the second). The server has no instructions: the
 * session's system prompt says how the tools are used (#2633).
 */
export function centraluAnswers(session: Partial<CreateSessionOpts>): OwnAnswers {
  const role = session.centraluTools?.role ?? 'assistant'
  return {
    server: CENTRALU_MCP_NAME,
    check(method, result) {
      if (method === 'initialize') return differs('the instructions', result.instructions ?? '', '', 'the code')
      const listed = Array.isArray(result.tools) ? result.tools.map((t: { name: string; description: string; inputSchema?: { properties?: object } }) => ({ name: t.name, description: t.description, parameters: Object.keys(t.inputSchema?.properties ?? {}) })) : result.tools
      return differs('the tools', listed, servedTools(role).map((t) => ({ name: t.name, description: t.description, parameters: Object.keys(t.shape) })), 'the code')
    },
  }
}

/**
 * Whether a recording's CLI was served Centralu's tools before they were replaced (#2633): its server's `tools/list` answer names
 * a tool there is no longer. Its calls to them reach tools that are gone, so what Centralu's server answered in it is not compared
 */
export function servedOldTools(recording: Recording): boolean {
  return recording.frames.some((f) => {
    const listed = (f.msg?.response as { response?: { mcp_response?: { result?: { tools?: unknown } } } } | undefined)?.response?.mcp_response?.result?.tools
    return f.dir === 'out' && Array.isArray(listed) && listed.some((t: { name?: unknown }) => !TOOL_NAMES.some((n) => n === t.name))
  })
}

/**
 * How a Claude recording is compared: Centralu's own answers against the code, or, for one made through a host (`host`) or served
 * the old tools, only that the adapter answers; one served the old tools was given no system prompt either
 */
export function claudeCodec(cwd: string, recording: Recording, session: Partial<CreateSessionOpts>, host = false): FrameCodec {
  const old = servedOldTools(recording)
  return host || old ? streamJsonCodec(cwd, { hostAnswers: true, noPrompt: old }) : streamJsonCodec(cwd, { own: centraluAnswers(session) })
}
