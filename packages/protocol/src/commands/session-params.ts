import { z } from 'zod'
import { AgentDifficulty, ProjectId, SessionId, ToolName } from '../entities.js'
import { machineParam } from './machine-fields.js'
import { ProjectInfo } from './projects.js'

const StartTexts = z.array(z.object({ miniapp: z.string(), name: z.string(), text: z.string() }))

export const CreateSessionParams = z.object({
  projectId: ProjectId,
  cwd: z.string(),
  tool: ToolName,
  model: z.string().optional(),
  effort: z.string().optional(),
  verbosity: z.string().optional(),
  serviceTier: z.string().optional(),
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
  fromHub: z.object({ startTexts: StartTexts.optional() }).optional(),
})
export type CreateSessionParams = z.infer<typeof CreateSessionParams>
export const StartForHubParams = z.object({
  ...machineParam,
  where: z.union([
    z.object({ projectId: ProjectId }),
    z.object({
      place: z.object({
        project: z.object({ id: z.string().min(1).max(200), name: z.string().min(1).max(255) }),
        git: z.string().max(2048),
        callerBranch: z.string().min(1).max(255).optional(),
        trunk: z.string().min(1).max(255).optional(),
        settings: ProjectInfo.pick({ defaultTool: true, defaultModels: true, worktreeSetup: true }),
      }),
    }),
  ]),
  asked: z.object({
    task: z.string(),
    tool: z.string().optional(),
    model: z.string().optional(),
    effort: z.string().optional(),
    difficulty: AgentDifficulty.optional(),
    lsp: z.boolean().optional(),
    name: z.string().optional(),
  }),
  caller: z.object({ tool: ToolName, siblings: z.array(z.string()), assistant: z.boolean() }),
  level: z.number().int().min(1).optional(),
  startTexts: StartTexts,
})
export type StartForHubParams = z.infer<typeof StartForHubParams>
export const UpdateSettingsParams = z.object({
  sessionId: SessionId,
  model: z.string().nullable().optional(),
  effort: z.string().nullable().optional(),
  verbosity: z.string().nullable().optional(),
  serviceTier: z.string().nullable().optional(),
  by: z.enum(['assistant']).optional(),
  bySession: z.string().optional(),
})
export type UpdateSettingsParams = z.infer<typeof UpdateSettingsParams>
