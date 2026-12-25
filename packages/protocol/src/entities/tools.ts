import { z } from 'zod'
import { ToolName } from './ids.js'

export const ToolDescriptor = z.object({
  name: ToolName,
  label: z.string(),
  mark: z.string(),
  install: z.string(),
  login: z.string(),
})
export type ToolDescriptor = z.infer<typeof ToolDescriptor>

export const ToolSetupState = z.enum(['not_installed', 'installing', 'signed_out', 'signing_in', 'ready', 'unknown'])
export type ToolSetupState = z.infer<typeof ToolSetupState>

export const ToolSetupFailureReason = z.enum([
  'network',
  'checksum',
  'disk_space',
  'unpack',
  'unsupported_platform',
  'cancelled',
  'timed_out',
  'ineligible',
  'failed',
])
export type ToolSetupFailureReason = z.infer<typeof ToolSetupFailureReason>

export const ToolSignInWay = z.object({
  id: z.string(),
  label: z.string(),
  needs: z.enum(['browser', 'code', 'key']).catch('browser'),
})
export type ToolSignInWay = z.infer<typeof ToolSignInWay>

export const ToolSetup = z.object({
  state: ToolSetupState,
  install: z.enum(['centralu', 'terminal']),
  signIn: z.enum(['centralu', 'terminal', 'none']),
  progress: z.object({ received: z.number().int().nonnegative(), total: z.number().int().nonnegative().nullable() }).optional(),
  failure: z.object({ reason: ToolSetupFailureReason, message: z.string(), verifyUri: z.string().optional() }).optional(),
  plan: z.object({ name: z.string(), upgradeUri: z.string().optional() }).optional(),
  appFound: z.literal(true).optional(),
  ways: z.array(ToolSignInWay).optional(),
  waiting: z.object({ url: z.string(), code: z.string() }).optional(),
})
export type ToolSetup = z.infer<typeof ToolSetup>

export function setupOfDetection(installed: boolean, loggedIn: boolean | null): ToolSetup {
  const state: ToolSetupState = !installed ? 'not_installed' : loggedIn === null ? 'unknown' : loggedIn ? 'ready' : 'signed_out'
  return { state, install: 'terminal', signIn: 'terminal' }
}

export function toolUsable({ state, signIn }: Pick<ToolSetup, 'state' | 'signIn'>): boolean {
  return state === 'ready' || state === 'unknown' || (state === 'signing_in' && signIn === 'none')
}

export function signInStep(d: Pick<ToolDescriptor, 'login'>, from: 'terminal' | 'centralu' = 'terminal'): string {
  return from === 'terminal' ? `Run ${d.login} in a terminal.` : d.login
}

export function notSignedIn(d: Pick<ToolDescriptor, 'label' | 'login'>, from: 'terminal' | 'centralu' = 'terminal'): string {
  return `${d.label} is not signed in. ${signInStep(d, from)}`
}

export const KnownTool = ToolDescriptor.extend({ deletesConversation: z.boolean().optional() })
export type KnownTool = z.infer<typeof KnownTool>

export const ToolStatus = KnownTool.extend({
  installed: z.boolean(),
  loggedIn: z.boolean(),
  detail: z.string(),
  setup: ToolSetup.optional(),
})
export type ToolStatus = z.infer<typeof ToolStatus>

export const AgentDifficulty = z.enum(['light', 'standard', 'heavy'])
export type AgentDifficulty = z.infer<typeof AgentDifficulty>

export const AgentModelChoice = z.object({
  model: z.string().min(1).max(200),
  effort: z.string().min(1).max(80).optional(),
})
export type AgentModelChoice = z.infer<typeof AgentModelChoice>

export const AgentModels = z.record(
  z.string().max(80),
  z.object({
    light: AgentModelChoice.optional(),
    standard: AgentModelChoice.optional(),
    heavy: AgentModelChoice.optional(),
  }),
)
export type AgentModels = z.infer<typeof AgentModels>

export const AdapterCapabilities = z.object({
  approvals: z.boolean(),
  contextUsage: z.enum(['exact', 'estimate', 'none']),
  resume: z.boolean(),
  autoTitle: z.boolean(),
  attachments: z.array(z.enum(['image', 'file'])).default([]),
  verbosities: z.array(z.string()).default([]),
  exclusiveWriter: z.boolean().default(false),
  backgroundTasks: z.boolean().default(false),
  midTurnInput: z.boolean().optional(),
  gatesSteps: z.boolean().optional(),
  toolDeferral: z.boolean().optional(),
  instructionChannel: z.enum(['server', 'developer']).optional(),
  processModel: z.enum(['per-session', 'shared-server']).optional(),
  builtInSubagents: z.boolean().optional(),
  subagentTool: z.string().optional(),
  peerMessaging: z.boolean().optional(),
  sleep: z.boolean().optional(),
  keepsRepoFilesOut: z.boolean().optional(),
  roleText: z.boolean().optional(),
})
export type AdapterCapabilities = z.infer<typeof AdapterCapabilities>

export type LaunchDemands = {
  projectTrusted?: boolean
  noSettingFiles?: boolean
}

export const ASSISTANT_DEMANDS: LaunchDemands = {
  projectTrusted: false,
  noSettingFiles: true,
}

export function launchRefusal(
  caps: AdapterCapabilities,
  label: string,
  demands: LaunchDemands,
): string | null {
  if (caps.keepsRepoFilesOut === false && !demands.projectTrusted && !demands.noSettingFiles) {
    return `${label} cannot be kept from reading a project's own files (such as AGENTS.md and its rules), so it runs only in trusted projects.`
  }
  return null
}

export const ModelOption = z.object({
  id: z.string(),
  label: z.string(),
  description: z.string().optional(),
  efforts: z.array(z.string()),
  defaultEffort: z.string().nullable(),
  tiers: z.array(z.object({ id: z.string(), name: z.string(), description: z.string() })).default([]),
  resolved: z.string().optional(),
})
export type ModelOption = z.infer<typeof ModelOption>

export function listedModel(models: readonly ModelOption[], model: string | null | undefined): ModelOption | undefined {
  if (!model) return undefined
  const named = models.find((m) => m.id === model)
  if (named) return named
  const aliases = models.filter((m) => m.resolved === model && m.id !== 'default')
  return aliases.length === 1 ? aliases[0] : undefined
}
