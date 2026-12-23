import type { CallToolResult } from '@modelcontextprotocol/client'

export type HomeView = {
  instanceId: string
  tool: string
  resourceUri: string
  toolInput: Record<string, unknown>
  toolResult: CallToolResult
  runId: string
}
