import { z } from 'zod'
import { AppId } from './entities/ids.js'

export const LinkedAppTool = z.object({
  name: z.string().min(1).max(200),
  title: z.string().max(500).optional(),
  description: z.string().max(20_000).optional(),
  inputSchema: z.record(z.string(), z.unknown()),
  annotations: z
    .looseObject({
      title: z.string().optional(),
      readOnlyHint: z.boolean().optional(),
      destructiveHint: z.boolean().optional(),
      idempotentHint: z.boolean().optional(),
      openWorldHint: z.boolean().optional(),
    })
    .optional(),
})
export type LinkedAppTool = z.infer<typeof LinkedAppTool>

export const LinkedApp = z.object({
  projectId: z.string().min(1).max(200),
  project: z.string().max(500),
  appId: AppId,
  name: z.string().max(500),
  description: z.string().max(4000),
  root: z.boolean().optional(),
  tools: z.array(LinkedAppTool).max(500).nullable(),
})
export type LinkedApp = z.infer<typeof LinkedApp>

export const LinkedAppsResult = z.object({ apps: z.array(LinkedApp).max(500) })
export type LinkedAppsResult = z.infer<typeof LinkedAppsResult>

export const LinkedAppCallResult = z.object({
  status: z.enum(['ok', 'error', 'cancelled', 'rejected', 'running']),
  runId: z.string().max(200),
  result: z
    .object({
      content: z.array(z.looseObject({ type: z.string() })),
      structuredContent: z.record(z.string(), z.unknown()).optional(),
      isError: z.boolean().optional(),
    })
    .nullable(),
  error: z.string().max(20_000).nullable(),
  durationMs: z.number().min(0),
})
export type LinkedAppCallResult = z.infer<typeof LinkedAppCallResult>

export const LinkedApproveResult = z.object({ refused: z.string().max(2000).nullable() })
export type LinkedApproveResult = z.infer<typeof LinkedApproveResult>
