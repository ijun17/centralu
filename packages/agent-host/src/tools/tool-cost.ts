import { createHash } from 'node:crypto'
import { CENTRALU_MCP_NAME, type RoleName } from '../adapters/contract/tool-contract.js'
import { FIRST_LEVEL, ROLE_NAMES, type Standing } from './roles.js'
import { servedTools } from './runner.js'
import { ASSISTANT_PROMPT, REPORTS_FOLDER, sharedPrompt } from '../adapters/contract/system-prompt.js'

export const TOOL_ROLES = ROLE_NAMES

export const RESIDENT_BUDGET_CHARS: Record<RoleName, number> = { session: 3957, assistant: 5427 }

export type ServedDefinition = {
  name: string
  description: string
  inputSchema: unknown
  chars: number
}

export function definitionChars(name: string, description: string, inputSchema: unknown): number {
  return JSON.stringify({ name, description, input_schema: inputSchema }).length
}

export function servedDefinitions(role: RoleName, standing: Standing = FIRST_LEVEL): ServedDefinition[] {
  return servedTools(role, standing).map((t) => {
    const name = `mcp__${CENTRALU_MCP_NAME}__${t.name}`
    return { name, description: t.description, inputSchema: t.inputSchema, chars: definitionChars(name, t.description, t.inputSchema) }
  })
}

export const MEASURED_REPORTS_FOLDER = '/Users/person/Centralu/reports'

export function promptOf(role: RoleName, reports = REPORTS_FOLDER): string {
  const shared = sharedPrompt(reports)
  return role === 'assistant' ? `${shared}\n\n${ASSISTANT_PROMPT}` : shared
}

export type ResidentCost = {
  role: RoleName
  tools: number
  definitionChars: number
  promptChars: number
  prefixHash: string
}

export function residentCost(role: RoleName, standing: Standing = FIRST_LEVEL, reports = REPORTS_FOLDER): ResidentCost {
  const defs = servedDefinitions(role, standing)
  const prompt = promptOf(role, reports)
  return {
    role,
    tools: defs.length,
    definitionChars: defs.reduce((n, d) => n + d.chars, 0),
    promptChars: prompt.length,
    prefixHash: createHash('sha256').update(JSON.stringify([defs.map(({ name, description, inputSchema }) => ({ name, description, input_schema: inputSchema })), prompt])).digest('hex').slice(0, 12),
  }
}
