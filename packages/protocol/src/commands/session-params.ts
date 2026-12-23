import { z } from 'zod'
import { HOST_DEFAULT_PRESET, PermissionPreset, ProjectId, SessionId, ToolName } from '../entities.js'

export const CreateSessionParams = z.object({
  projectId: ProjectId,
  cwd: z.string(),
  tool: ToolName,
  model: z.string().optional(),
  effort: z.string().optional(),
  verbosity: z.string().optional(),
  serviceTier: z.string().optional(),
  permissionPreset: PermissionPreset.default(HOST_DEFAULT_PRESET),
  initialPrompt: z.string().optional(),
  handoff: z
    .object({
      from: z.string(),
      note: z.string(),
      fromSessionId: SessionId.optional(),
      removesOriginal: z.boolean().optional(),
    })
    .optional(),
  resumeExternalId: z.string().optional(),
  importHistory: z.boolean().optional(),
  worktree: z.boolean().optional(),
  worktreeBranch: z.string().optional(),
  worktreeBase: z.string().optional(),
  agentDepth: z.number().int().min(1).max(100).optional(),
  fromHub: z.object({ callerPreset: PermissionPreset, startTexts: z.array(z.object({ miniapp: z.string(), name: z.string(), text: z.string() })).optional() }).optional(),
})
export type CreateSessionParams = z.infer<typeof CreateSessionParams>
export const UpdateSettingsParams = z.object({
  sessionId: SessionId,
  model: z.string().nullable().optional(),
  effort: z.string().nullable().optional(),
  verbosity: z.string().nullable().optional(),
  serviceTier: z.string().nullable().optional(),
  permissionPreset: PermissionPreset.optional(),
  by: z.enum(['assistant']).optional(),
  bySession: z.string().optional(),
})
export type UpdateSettingsParams = z.infer<typeof UpdateSettingsParams>
