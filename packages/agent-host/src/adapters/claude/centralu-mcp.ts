import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk'
import type { SessionToolCalls } from '../contract.js'
import { CENTRALU_MCP_NAME } from '../../apps/contract.js'
import { servedTools } from '../../tools/runner.js'
import { DrainCut, drainToolResult, hostDrain } from '../../drain.js'
import { isObj } from '../../json-value.js'

/**
 * Attaches the Centralu tools to Claude (FR-11).
 *
 * **An in-process MCP**: no process, port or authentication. Every call goes through the session's one door
 * (`SessionToolCalls.run`), as a bridge's calls do; what each tool is comes from tools/runner.ts. SDK types do not leave
 * this file (anti-corruption).
 */

/** The approval exception and the check that blocks a proposed name look at this one string (#93) */
export { CENTRALU_MCP_NAME }

/**
 * Where Claude Code carries the card id on an MCP tool call (M4 B-1). The CLI's MCP tool wrapper calls
 * `callTool({ name, arguments, _meta: { "claudecode/toolUseId": <tool_use id> } })` (measured from the binary's own strings,
 * SDK 0.3.263, on the app proxy this replaced in #2231). That id equals the adapter's `tool_call` callId, so an `app` call's
 * inline view knows its card without matching; absent, the host matches what the adapter noted (`SessionApps.noteCall`).
 */
const CLAUDE_TOOL_USE_META = 'claudecode/toolUseId'

/** What a tool of the SDK's in-process server answers */
type ToolAnswer = Awaited<ReturnType<Parameters<typeof tool>[3]>>
type ContentBlock = ToolAnswer['content'][number]

/** The kinds of content a tool's result may hold (MCP's `ContentBlock`): an app's own result passes on as the app gave it (#2231) */
const CONTENT_KINDS: ReadonlySet<unknown> = new Set(['text', 'image', 'audio', 'resource_link', 'resource'])
const isContentBlock = (c: unknown): c is ContentBlock => typeof c === 'object' && c !== null && 'type' in c && CONTENT_KINDS.has(c.type)

/** What Claude Code calls its own subagent tool: the name Centralu's instructions put its `sessions` start before (#1587) */
export const CLAUDE_SUBAGENT_TOOL = 'Agent'

export function centraluMcp(tools: SessionToolCalls) {
  const server = createSdkMcpServer({
    name: CENTRALU_MCP_NAME,
    version: '1',
    // How each tool is used is in its description and its answers; the session's system prompt says the rest
    tools: servedTools(tools.role, tools.standing).map((t) =>
      tool(t.name, t.description, t.shape, async (args: Record<string, unknown>, extra: unknown) =>
        // Served by the host itself, so a stop that drains first waits for it, within a bound (drain.ts)
        hostDrain
          .track(`tool ${CENTRALU_MCP_NAME}/${t.name}`, async () => {
            // The call's own signal (MCP's request extra): the CLI cancelling the call stops what it started
            const { signal, _meta } = (extra ?? {}) as { signal?: AbortSignal; _meta?: Record<string, unknown> }
            // The card's id, which Claude Code sends with the call: an app call's inline view settles under it (#2231, M4 B-1)
            const toolUseId = _meta?.[CLAUDE_TOOL_USE_META]
            const r = await tools.run(t.name, args, { ...(signal ? { signal } : {}), ...(typeof toolUseId === 'string' && toolUseId ? { callId: toolUseId } : {}) })
            // An app's own result goes on as the app gave it (#2231): its blocks of MCP's kinds, which the app's server spoke
            if (!r.content) return { content: [{ type: 'text' as const, text: r.text }], isError: r.isError }
            const answer: ToolAnswer = { content: r.content.filter(isContentBlock), isError: r.isError, ...(r.structuredContent ? { structuredContent: r.structuredContent } : {}) }
            return answer
          })
          .catch((e: unknown) => {
            if (e instanceof DrainCut) return drainToolResult(e)
            throw e
          }),
        // Loaded, never deferred behind tool search: four tools, each of which a session reaches for unprompted
        { alwaysLoad: true },
      ),
    ),
  })
  withoutSchemaLine(server.instance)
  return server
}

/**
 * The SDK writes every tool's schema with a `$schema` line, about 50 characters a tool in every request for nothing: the list it
 * serves is read through this, which drops it
 */
function withoutSchemaLine(instance: unknown): void {
  const server = isObj(instance) ? instance.server : undefined
  const handlers = isObj(server) ? server._requestHandlers : undefined
  if (!(handlers instanceof Map)) return
  const list: unknown = handlers.get('tools/list')
  if (!isHandler(list)) return
  handlers.set('tools/list', async (...a: unknown[]) => {
    const r = await list(...a)
    for (const t of isObj(r) && Array.isArray(r.tools) ? r.tools : []) if (isObj(t) && isObj(t.inputSchema)) delete t.inputSchema.$schema
    return r
  })
}

/** The SDK's request handler, as the server's map holds it */
const isHandler = (f: unknown): f is (...a: unknown[]) => Promise<unknown> => typeof f === 'function'
