import type { Socket } from 'node:net'
import { McpServer, type CallToolResult } from '@modelcontextprotocol/server'
import { serveStdio, StdioServerTransport } from '@modelcontextprotocol/server/stdio'
import { CLIENT_INFO } from '@cc/protocol'
import { z } from 'zod'
import { serveResources, type ResourceDoor } from '../resources/port.js'

export const RUN_META = 'centralu/runId'

export const CALLER_TOOLS = ['run_agent', 'call_app'] as const
export type CallerTool = (typeof CALLER_TOOLS)[number]

export const HOST_DATA_TOOL = 'host_data'
export const NOTICE_TOOL = 'notify'
export type BrokerToolName = CallerTool | typeof HOST_DATA_TOOL | typeof NOTICE_TOOL

export const BROKER_KEEPALIVE_MS = 10_000

export type BrokerCall = {
  parentRunId: string
  signal: AbortSignal
  progress(message: string): void
}

export type BrokerHandler = (tool: CallerTool, args: Record<string, unknown>, call: BrokerCall) => Promise<CallToolResult>

export type BrokerAdmission = {
  openRun(runId: string): AbortSignal | null
  note(line: string): void
  busy(reason: string | null): string | null
  notify(address: string, text: string): Promise<string | null>
  answers(mailId: string): { answers: Record<string, unknown> } | { refused: string }
  archive(sessionId: string): Promise<{ archived: string } | { refused: string }>
  hostData(args: Record<string, unknown>, parentRunId: string | null): Promise<CallToolResult>
  refused(tool: CallerTool, args: Record<string, unknown>, why: string): void
}

const schemas: Record<CallerTool, { description: string; input: z.ZodObject<z.ZodRawShape> }> = {
  run_agent: {
    description:
      "Start a session of the person's agent under this mini app, whose work is task: a mail from this mini app that needs a reply, with choices when given. Answers at once with sessionId and mailId in structuredContent; the session's reply is read with answers",
    input: z.object({
      task: z.string(),
      choices: z.array(z.string()).optional(),
      tool: z.string().optional(),
    }),
  },
  call_app: {
    description: "Call a tool of another mini app that this mini app's manifest lists in uses.miniapps (its tools open to agents only)",
    input: z.object({ app: z.string(), tool: z.string(), args: z.record(z.string(), z.unknown()).optional() }),
  },
}

export const BUSY_TOOL = 'busy'

export const ANSWERS_TOOL = 'answers'

export const ARCHIVE_TOOL = 'archive'

const text = (t: string, isError = false): CallToolResult => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError } : {}) })

export function serveBroker(
  fd3: Socket,
  admission: BrokerAdmission,
  handle: BrokerHandler,
  opts: { keepaliveMs?: number; resources?: ResourceDoor | undefined } = {},
): () => void {
  const { resources } = opts
  let updated: (uri: string) => void = () => {}
  const keepaliveMs = opts.keepaliveMs ?? BROKER_KEEPALIVE_MS
  const serve = serveStdio(
    ({ era }) => {
      const server = new McpServer(
        { name: `${CLIENT_INFO.name}-broker`, version: CLIENT_INFO.version },
        { capabilities: { tools: {}, ...(resources ? { resources: { subscribe: true, listChanged: false } } : {}) } },
      )
      if (resources) updated = serveResources(server, resources, era)
      server.registerTool(
        BUSY_TOOL,
        {
          description:
            'Say this mini app is busy with background work (busy: true, with what it is doing as reason) or no longer (busy: false), so Centralu keeps its process running meanwhile. Needs "uses": { "background": "…" } in the manifest; no run id',
          inputSchema: z.object({ busy: z.boolean(), reason: z.string().max(200).optional() }),
        },
        async ({ busy, reason }) => {
          const said = reason?.trim() || 'background work'
          const refused = admission.busy(busy ? said : null)
          if (refused) {
            admission.note(`broker ${refused}`)
            return text(refused, true)
          }
          return text(busy ? `busy: ${said}` : 'not busy')
        },
      )
      server.registerTool(
        NOTICE_TOOL,
        {
          description:
            'Mail a session that called this mini app, needing no reply, to the address the call carried in _meta["centralu/notice"]. Needs "uses": { "notices": true } in the manifest; no run id',
          inputSchema: z.object({ to: z.string().max(400), text: z.string() }),
        },
        async ({ to, text: body }) => {
          const refused = await admission.notify(to, body)
          if (refused) {
            admission.note(`broker ${refused}`)
            return text(refused, true)
          }
          return text('sent')
        },
      )
      server.registerTool(
        ANSWERS_TOOL,
        { description: 'The replies to a mail this mini app sent (centralu.agent), and where it stands; no run id', inputSchema: z.object({ mailId: z.string().max(200) }) },
        async ({ mailId }) => {
          const r = admission.answers(mailId)
          if ('refused' in r) return text(r.refused, true)
          return { content: [{ type: 'text', text: JSON.stringify(r.answers) }], structuredContent: r.answers }
        },
      )
      server.registerTool(
        ARCHIVE_TOOL,
        { description: 'Archive a session this mini app started (centralu.agent) once its work is done; it stays readable. No run id', inputSchema: z.object({ sessionId: z.string().max(200) }) },
        async ({ sessionId }) => {
          const r = await admission.archive(sessionId)
          return 'refused' in r ? text(r.refused, true) : text(r.archived)
        },
      )
      server.registerTool(
        HOST_DATA_TOOL,
        {
          description: "Read Centralu's own data by name: sessions.list or git.status, only the names this mini app declares in uses.host; no run id",
          inputSchema: z.object({ name: z.string(), args: z.record(z.string(), z.unknown()).optional() }),
        },
        (args, ctx) => {
          const given = ctx.mcpReq._meta?.[RUN_META]
          return admission.hostData(args, typeof given === 'string' && admission.openRun(given) ? given : null)
        },
      )
      for (const tool of CALLER_TOOLS) {
        server.registerTool(tool, { description: schemas[tool].description, inputSchema: schemas[tool].input }, async (args, ctx) => {
          const presented = ctx.mcpReq._meta?.[RUN_META]
          if (typeof presented !== 'string' || presented.length === 0) {
            const why = `rejected: ${tool} acts for the one who called this mini app, so it must carry the run id of the call being handled`
            admission.note(`broker rejected ${tool}: no run id`)
            admission.refused(tool, args as Record<string, unknown>, why)
            return text(why, true)
          }
          const runSignal = admission.openRun(presented)
          if (!runSignal) {
            const shown = presented.length > 80 ? `${presented.slice(0, 80)}…` : presented
            const why = `rejected: ${shown} is not an open run of this mini app`
            admission.note(`broker rejected ${tool}: ${shown} is not an open run of this mini app`)
            admission.refused(tool, args as Record<string, unknown>, why)
            return text(why, true)
          }
          const signal = AbortSignal.any([ctx.mcpReq.signal, runSignal])
          const token = ctx.mcpReq._meta?.progressToken
          let beat = 0
          const progress = (message?: string) => {
            if (token === undefined || signal.aborted) return
            beat += 1
            void ctx.mcpReq
              .notify({ method: 'notifications/progress', params: { progressToken: token, progress: beat, ...(message ? { message } : {}) } })
              .catch(() => {})
          }
          const timer = token === undefined ? null : setInterval(() => progress(), keepaliveMs)
          timer?.unref()
          try {
            return await handle(tool, args as Record<string, unknown>, { parentRunId: presented, signal, progress })
          } catch (e) {
            if (signal.aborted) return text(`cancelled: ${tool} under ${presented}`, true)
            return text(`${tool} failed: ${(e as Error).message}`, true)
          } finally {
            if (timer) clearInterval(timer)
          }
        })
      }
      return server
    },
    { transport: new StdioServerTransport(fd3, fd3), onerror: (e) => admission.note(`broker error: ${e.message}`) },
  )
  const deaf = resources?.listen((uri) => updated(uri))
  fd3.once('close', () => deaf?.())
  return () => {
    deaf?.()
    void serve.close().catch(() => {})
  }
}
