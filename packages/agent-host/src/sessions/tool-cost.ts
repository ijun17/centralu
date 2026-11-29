import { createHash } from 'node:crypto'
import type { AdapterCapabilities } from '@cc/protocol'
import { z } from 'zod'
import type { Seat } from '../apps/contract.js'
import { servedInstructions } from './agent-text.js'
import { CENTRALU_MCP_NAME, toolDefsFor } from './centralu-tools.js'
import {
  AGENT_BUDGET_CHARS,
  APP_ACCESS_BUDGET_CHARS,
  APP_BUDGET_CHARS,
  COMPACT_BUDGET_CHARS,
  DELEGATE_BUDGET_CHARS,
  MAIL_BUDGET_CHARS,
  READS_BUDGET_CHARS,
  RESIDENT_BUDGET_CHARS,
  UPDATES_BUDGET_CHARS,
} from './tool-definitions.js'
import { GRANTS, has, type Grant } from './tool-seats.js'

/**
 * What a session's Centralu tools cost before a word is said (#513): the definitions as each CLI
 * is handed them, which of them ride in every request, and a fingerprint of that resident part.
 *
 * One function for the budget tests and the measurement script (`scripts/measure-tools.mts`), so the
 * number a test pins and the number a baseline records are the same number.
 */

/** The adapter properties that decide how Centralu's definitions are served. */
export type ToolServingCapabilities = Pick<AdapterCapabilities, 'toolDeferral' | 'instructionChannel' | 'subagentTool'>


export type ServedDefinition = {
  /** The name the model sees: `mcp__<server>__<tool>` on both CLIs */
  name: string
  description: string
  inputSchema: unknown
  /**
   * In every request (`true`) or a name behind tool search until the model loads it. Claude defers
   * what the in-process server does not mark `alwaysLoad` (adapters/claude/centralu-mcp.ts).
   * Centralu cannot mark anything for Codex, so here every Codex tool counts as resident: the most
   * Codex could load. What it does load is Codex's own choice, and a live run measures it (codex-cli
   * 0.160.0 kept MCP tools out of the first request and found them on demand: docs/tool-cost.md).
   */
  resident: boolean
  /** Characters of `{ name, description, input_schema }`, the shape the Messages API takes */
  chars: number
}

export function definitionChars(name: string, description: string, inputSchema: unknown): number {
  return JSON.stringify({ name, description, input_schema: inputSchema }).length
}

export function servedDefinitions(seat: Seat, capabilities: ToolServingCapabilities): ServedDefinition[] {
  return toolDefsFor(seat).map((t) => {
    const name = `mcp__${CENTRALU_MCP_NAME}__${t.name}`
    const inputSchema = z.toJSONSchema(t.schema)
    // The same rule as centraluMcp: every tool not marked deferred is loaded
    const deferred = capabilities.toolDeferral === true && 'deferred' in t && t.deferred === true
    return { name, description: t.description, inputSchema, resident: !deferred, chars: definitionChars(name, t.description, inputSchema) }
  })
}

export type ResidentCost = {
  seat: Seat
  /** `none`: the tool is given no instructions (`servedInstructions`) */
  instructionChannel: NonNullable<ToolServingCapabilities['instructionChannel']> | 'none'
  tools: number
  residentTools: number
  /** Characters of the resident definitions */
  residentChars: number
  /** Characters of the deferred definitions: not in a request until loaded, only their names are */
  deferredChars: number
  instructionsChars: number
  /** sha256 (12 hex) of the resident definitions and instructions, in the order they are served */
  prefixHash: string
}

export function residentCost(seat: Seat, capabilities: ToolServingCapabilities): ResidentCost {
  const defs = servedDefinitions(seat, capabilities)
  const resident = defs.filter((d) => d.resident)
  const instructions = servedInstructions(seat, capabilities)
  return {
    seat,
    instructionChannel: capabilities.instructionChannel ?? 'none',
    tools: defs.length,
    residentTools: resident.length,
    residentChars: resident.reduce((n, d) => n + d.chars, 0),
    deferredChars: defs.filter((d) => !d.resident).reduce((n, d) => n + d.chars, 0),
    instructionsChars: instructions.length,
    prefixHash: shortHash([resident.map((d) => ({ name: d.name, description: d.description, input_schema: d.inputSchema })), instructions]),
  }
}

/**
 * The ceiling for what this seat carries in every request: a directing base's row (`RESIDENT_BUDGET_CHARS`), and for a
 * worker seat the sum of its grants' ceilings, so raising one grant's raises only the seats that hold it.
 */
export function residentBudget(seat: Seat): number {
  if (seat.base !== 'worker') return RESIDENT_BUDGET_CHARS[seat.base]
  return GRANTS.filter((g) => has(seat, g)).reduce((n, g) => n + (WORKER_GRANT_BUDGET_CHARS[g] ?? 0), 0)
}

/** Each worker grant's own ceiling: a worker seat is held to the sum of those it holds, nothing subtracted */
const WORKER_GRANT_BUDGET_CHARS: Partial<Record<Grant, number>> = {
  reads: READS_BUDGET_CHARS,
  updates: UPDATES_BUDGET_CHARS,
  delegate: DELEGATE_BUDGET_CHARS,
  agents: AGENT_BUDGET_CHARS,
  mail: MAIL_BUDGET_CHARS,
  appAccess: APP_ACCESS_BUDGET_CHARS,
  apps: APP_BUDGET_CHARS,
  compact: COMPACT_BUDGET_CHARS,
}

function shortHash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value ?? null)).digest('hex').slice(0, 12)
}
