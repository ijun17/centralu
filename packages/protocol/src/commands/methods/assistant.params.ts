import { z } from 'zod'
import { SessionId, ToolName } from '../../entities.js'

export const assistantParams = {
  'assistant.get': z.object({}),
  'assistant.peek': z.object({}),
  'assistant.reset': z.object({}),
  'assistant.configure': z.object({ tool: ToolName }),
  'assistant.tools': z.object({ sessionId: SessionId.optional() }),
  'assistant.tool': z.object({
    sessionId: SessionId,
    name: z.string(),
    args: z.record(z.string(), z.unknown()),
  }),
} as const
