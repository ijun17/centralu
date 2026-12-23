import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk'
import type { SessionToolCalls } from '../contract.js'
import { ADDON_TOOL, CENTRALU_MCP_NAME, OLD_ADDON_TOOL, type ServedTool } from '../contract/tool-contract.js'
import { DrainCut, drainToolResult, hostDrain } from '../../drain.js'
import { isObj } from '../../kernel/json-value.js'

export { CENTRALU_MCP_NAME }

const CLAUDE_TOOL_USE_META = 'claudecode/toolUseId'

type ToolAnswer = Awaited<ReturnType<Parameters<typeof tool>[3]>>
type ContentBlock = ToolAnswer['content'][number]

const CONTENT_KINDS: ReadonlySet<unknown> = new Set(['text', 'image', 'audio', 'resource_link', 'resource'])
const isContentBlock = (c: unknown): c is ContentBlock => typeof c === 'object' && c !== null && 'type' in c && CONTENT_KINDS.has(c.type)

export const CLAUDE_SUBAGENT_TOOL = 'Agent'

const withOldNames = (served: readonly ServedTool[]): ServedTool[] => served.flatMap((t) => (t.name === ADDON_TOOL ? [t, { ...t, name: OLD_ADDON_TOOL }] : [t]))

export function centraluMcp(tools: SessionToolCalls) {
  const server = createSdkMcpServer({
    name: CENTRALU_MCP_NAME,
    version: '1',
    tools: withOldNames(tools.served()).map((t) =>
      tool(t.name, t.description, t.shape, async (args: Record<string, unknown>, extra: unknown) =>
        hostDrain
          .track(`tool ${CENTRALU_MCP_NAME}/${t.name}`, async () => {
            const { signal, _meta } = (extra ?? {}) as { signal?: AbortSignal; _meta?: Record<string, unknown> }
            const toolUseId = _meta?.[CLAUDE_TOOL_USE_META]
            const r = await tools.run(t.name, args, { ...(signal ? { signal } : {}), ...(typeof toolUseId === 'string' && toolUseId ? { callId: toolUseId } : {}) })
            if (!r.content) return { content: [{ type: 'text' as const, text: r.text }], isError: r.isError }
            const answer: ToolAnswer = { content: r.content.filter(isContentBlock), isError: r.isError, ...(r.structuredContent ? { structuredContent: r.structuredContent } : {}) }
            return answer
          })
          .catch((e: unknown) => {
            if (e instanceof DrainCut) return drainToolResult(e)
            throw e
          }),
        { alwaysLoad: true },
      ),
    ),
  })
  tidyToolList(server.instance)
  return server
}

function tidyToolList(instance: unknown): void {
  const server = isObj(instance) ? instance.server : undefined
  const handlers = isObj(server) ? server._requestHandlers : undefined
  if (!(handlers instanceof Map)) return
  const list: unknown = handlers.get('tools/list')
  if (!isHandler(list)) return
  handlers.set('tools/list', async (...a: unknown[]) => {
    const r = await list(...a)
    if (!isObj(r) || !Array.isArray(r.tools)) return r
    for (const t of r.tools) if (isObj(t) && isObj(t.inputSchema)) delete t.inputSchema.$schema
    return { ...r, tools: r.tools.filter((t) => !isObj(t) || t.name !== OLD_ADDON_TOOL) }
  })
}

const isHandler = (f: unknown): f is (...a: unknown[]) => Promise<unknown> => typeof f === 'function'
