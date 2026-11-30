import { createHash } from 'node:crypto'
import { CENTRALU_MCP_NAME, type RoleName } from '../apps/contract.js'
import { ROLE_NAMES } from '../tools/roles.js'
import { servedTools } from '../tools/runner.js'
import { ASSISTANT_PROMPT, SHARED_PROMPT } from '../tools/system-prompt.js'

/**
 * What a session's Centralu tools cost before a word is said (#513): the definitions as every CLI is handed them, all loaded,
 * the system prompt's Centralu lines, and a fingerprint of both. One function for the budget tests and the measurement script
 * (`scripts/measure-tools.mts`), so the number a test pins and the number a baseline records are the same number.
 */

/** Every role, in the order tables list them */
export const TOOL_ROLES = ROLE_NAMES

/**
 * The ceiling on what a role's tools and prompt lines cost (`definitionChars + promptChars`), read from the generated text
 * (docs/tool-cost.md "Budgets"). Near the design's estimates (about 1,060 tokens for a session, 1,600 for the Assistant with
 * the centralu tool) and below what the tools before #2633 cost. Lowering one is anyone's change; raising one is the owner's.
 */
export const RESIDENT_BUDGET_CHARS: Record<RoleName, number> = { session: 3300, assistant: 4700 }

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

export function servedDefinitions(role: RoleName): ServedDefinition[] {
  return servedTools(role).map((t) => {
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

export function residentCost(role: RoleName): ResidentCost {
  const defs = servedDefinitions(role)
  const prompt = promptOf(role)
  return {
    role,
    tools: defs.length,
    definitionChars: defs.reduce((n, d) => n + d.chars, 0),
    promptChars: prompt.length,
    prefixHash: createHash('sha256').update(JSON.stringify([defs.map(({ name, description, inputSchema }) => ({ name, description, input_schema: inputSchema })), prompt])).digest('hex').slice(0, 12),
  }
}
