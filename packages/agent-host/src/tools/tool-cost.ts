import { createHash } from 'node:crypto'
import { CENTRALU_MCP_NAME, type RoleName } from '../adapters/contract/tool-contract.js'
import { FIRST_LEVEL, ROLE_NAMES, type Standing } from './roles.js'
import { servedTools } from './runner.js'
import { ASSISTANT_PROMPT, SHARED_PROMPT } from '../adapters/contract/system-prompt.js'

/**
 * What a session's Centralu tools cost before a word is said (#513): the definitions as every CLI is handed them, all loaded,
 * the system prompt's Centralu lines, and a fingerprint of both. One function for the budget tests and the measurement script
 * (`scripts/measure-tools.mts`), so the number a test pins and the number a baseline records are the same number.
 */

/** Every role, in the order tables list them */
export const TOOL_ROLES = ROLE_NAMES

/**
 * The ceiling on what a role's tools and prompt lines cost (`definitionChars + promptChars`), read from the generated text
 * (docs/tool-cost.md "Budgets"): what the texts cost after their line-by-line trim (#2749 item 5), plus a small margin.
 * Lowering one is anyone's change; raising one is the owner's.
 */
export const RESIDENT_BUDGET_CHARS: Record<RoleName, number> = { session: 3750, assistant: 5350 }

export type ServedDefinition = {
  /** The name the model sees: `mcp__<server>__<tool>` */
  name: string
  description: string
  inputSchema: unknown
  /** Characters of `{ name, description, input_schema }`, the shape the Messages API takes */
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

/** The Centralu lines of a role's system prompt (agent-text.ts), without the Assistant's skills and past conversation */
export const promptOf = (role: RoleName): string => (role === 'assistant' ? `${SHARED_PROMPT}\n\n${ASSISTANT_PROMPT}` : SHARED_PROMPT)

export type ResidentCost = {
  role: RoleName
  tools: number
  /** Characters of the definitions, every one of which rides in every request */
  definitionChars: number
  /** Characters of the system prompt's Centralu lines */
  promptChars: number
  /** sha256 (12 hex) of the definitions and the prompt lines, in the order they are served */
  prefixHash: string
}

/** `standing`: where the session stands, which changes the sessions tool's purpose (a child's is longer than a level-1 session's) */
export function residentCost(role: RoleName, standing: Standing = FIRST_LEVEL): ResidentCost {
  const defs = servedDefinitions(role, standing)
  const prompt = promptOf(role)
  return {
    role,
    tools: defs.length,
    definitionChars: defs.reduce((n, d) => n + d.chars, 0),
    promptChars: prompt.length,
    prefixHash: createHash('sha256').update(JSON.stringify([defs.map(({ name, description, inputSchema }) => ({ name, description, input_schema: inputSchema })), prompt])).digest('hex').slice(0, 12),
  }
}
