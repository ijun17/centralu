import { z } from 'zod'
import type { ToolOutput } from '../apps/contract.js'
import { ACTION_ARGS, argsObject, toolDescription, inputJsonSchema, inputShape, runAction, type ToolSpec } from './action-tool.js'
import { APP_TOOL } from './app-tool.js'
import { CENTRALU_DESCRIPTION, runCentralu } from './centralu-tool.js'
import type { ToolContext } from './context.js'
import { MAIL_TOOL } from './mail-tool.js'
import { FIRST_LEVEL, shownActions, TOOL_NAMES, ROLES, type RoleName, type Standing, type CentraluToolName } from './roles.js'
import { SESSIONS_TOOL } from './sessions-tool.js'

/*
 * The tools a session is served and the one door every call comes in by, on every path (Claude's in-process server, the
 * stdio bridge): what a role is shown is what it may call, both read from the role table.
 */

const SPECS: Record<Exclude<CentraluToolName, 'centralu'>, ToolSpec<ToolContext>> = { mail: MAIL_TOOL, sessions: SESSIONS_TOOL, app: APP_TOOL }

/** One tool as a path serves it: the zod shape for Claude's in-process server, the JSON schema for the bridge */
export type ServedTool = { name: CentraluToolName; description: string; shape: z.ZodRawShape; inputSchema: Record<string, unknown> }

const CENTRALU_SHAPE = { action: z.string(), args: ACTION_ARGS }

/** The tools this role is served, each with the actions it is shown, described for a session that stands where `standing` says */
export function servedTools(role: RoleName, standing: Standing = FIRST_LEVEL): ServedTool[] {
  return TOOL_NAMES.flatMap((name): ServedTool[] => {
    if (!ROLES[role].tools[name]) return []
    if (name === 'centralu') {
      const { $schema: _, ...inputSchema } = z.toJSONSchema(z.object(CENTRALU_SHAPE)) as Record<string, unknown>
      return [{ name, description: CENTRALU_DESCRIPTION, shape: CENTRALU_SHAPE, inputSchema }]
    }
    const spec = SPECS[name]
    const shown = shownActions(role, name, spec.actions)
    return [{ name, description: toolDescription(spec, shown, standing), shape: inputShape(shown), inputSchema: inputJsonSchema(shown) }]
  })
}

/** One call: a tool the role is not shown is refused with the ones it has */
export async function runTool(ctx: ToolContext, name: string, input: Record<string, unknown>): Promise<ToolOutput> {
  const tool = TOOL_NAMES.find((t) => t === name && ROLES[ctx.role].tools[t])
  if (!tool) {
    const have = TOOL_NAMES.filter((t) => ROLES[ctx.role].tools[t])
    return { text: `No tool ${JSON.stringify(name)} in Centralu. The tools you have: ${have.join(', ')}.`, isError: true }
  }
  if (tool === 'centralu') return runCentralu(ctx, typeof input.action === 'string' ? input.action : '', argsObject(input.args))
  return runAction(SPECS[tool], shownActions(ctx.role, tool, SPECS[tool].actions), input, ctx)
}
