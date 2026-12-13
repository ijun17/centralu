import { z } from 'zod'
import { SessionInfo } from '../sessions.js'

const CentraluToolResult = z.object({
  text: z.string(),
  isError: z.boolean().optional(),
  content: z.array(z.unknown()).optional(),
  structuredContent: z.record(z.string(), z.unknown()).optional(),
})

export const assistantResults = {
  'assistant.get': SessionInfo,
  'assistant.peek': SessionInfo.nullable(),
  'assistant.reset': SessionInfo,
  'assistant.configure': z.object({ ok: z.literal(true) }),
  'assistant.tools': z.array(
    z.object({ name: z.string(), description: z.string(), inputSchema: z.unknown() }),
  ),
  'assistant.tool': CentraluToolResult,
} as const
