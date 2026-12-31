import { z } from 'zod'
import { listedModel, ToolName, type ModelOption } from '../entities.js'
import { machineField } from './machine-fields.js'

export const SavedCommand = z.object({
  command: z.string(),
  label: z.string().optional(),
})
export type SavedCommand = z.infer<typeof SavedCommand>

export const ToolDefaults = z.object({
  model: z.string().nullable().default(null),
  effort: z.string().nullable().default(null),
})
export type ToolDefaults = z.infer<typeof ToolDefaults>

export async function usableDefaults(
  saved: ToolDefaults | undefined,
  models: () => Promise<{ supported: boolean; models: readonly ModelOption[] }>,
): Promise<ToolDefaults> {
  const none: ToolDefaults = { model: null, effort: null }
  if (!saved?.model) return saved ?? none
  const listed = await models().catch(() => ({ supported: false, models: [] }))
  if (!listed.supported || listed.models.length === 0) return saved
  return listedModel(listed.models, saved.model) ? saved : none
}

export const ProjectInfo = z.object({
  id: z.string(),
  path: z.string(),
  name: z.string(),
  defaultTool: ToolName.nullable().default(null),
  defaultModels: z.record(ToolName, ToolDefaults).default({}),
  commands: z.array(SavedCommand).default([]),
  worktreeSetup: z
    .object({ command: z.string(), copyFiles: z.array(z.string()) })
    .nullable()
    .default(null),
  worktreeManager: z.object({ sessionId: z.string(), baseBranch: z.string() }).nullable().default(null),
  trusted: z.boolean().default(false),
  fromUserFolder: z.boolean().optional(),
  placeOf: z.object({ hubId: z.string(), projectId: z.string(), hubName: z.string().optional() }).optional(),
  git: z
    .object({
      branch: z.string(),
      changedFiles: z.number(),
      isRepo: z.boolean(),
      denied: z.boolean().optional(),
      more: z.boolean().optional(),
      unknown: z.boolean().optional(),
    })
    .nullable()
    .default(null),
  gitUnread: z.literal(true).optional(),
  folderMissing: z.literal(true).optional().catch(undefined),
  ...machineField,
  unreachable: z.boolean().optional(),
})
export type ProjectInfo = z.infer<typeof ProjectInfo>

export const CommandInfo = z.object({
  name: z.string(),
  description: z.string().default(''),
  argumentHint: z.string().default(''),
})
export type CommandInfo = z.infer<typeof CommandInfo>

export const TerminalInfo = z.object({
  terminalId: z.string(),
  cwd: z.string(),
  title: z.string(),
  history: z.string(),
  alive: z.boolean(),
})
export type TerminalInfo = z.infer<typeof TerminalInfo>

export const CommandRunInfo = z.object({
  command: z.string(),
  runId: z.string(),
  running: z.boolean(),
  exitCode: z.number().nullable(),
  startedAt: z.number(),
})
export type CommandRunInfo = z.infer<typeof CommandRunInfo>

export const untrustedRefusal = (project: string | null, boundary: string, remedy = 'trust it from the project menu.'): string =>
  `Project "${project}" is not trusted, so ${boundary} is refused — ${remedy}`
