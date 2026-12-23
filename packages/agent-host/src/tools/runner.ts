import { z } from 'zod'
import { ADDON_TOOL, OLD_ADDON_TOOL, type ServedTool as AnyServedTool, type ToolOutput } from '../adapters/contract/tool-contract.js'
import { isObj } from '../kernel/json-value.js'
import { ACTION_ARGS, argsObject, toolDescription, inputJsonSchema, inputShape, runAction, type ToolSpec } from './action-tool.js'
import { APP_TOOL } from './app-tool.js'
import { CENTRALU_DESCRIPTION, runCentralu } from './centralu-tool.js'
import type { ToolContext } from './context.js'
import { MAIL_TOOL } from './mail-tool.js'
import { FIRST_LEVEL, shownActions, TOOL_NAMES, ROLES, type RoleName, type Standing, type CentraluToolName } from './roles.js'
import { SESSIONS_TOOL } from './sessions-tool.js'

const SPECS: Record<Exclude<CentraluToolName, 'centralu'>, ToolSpec<ToolContext>> = { mail: MAIL_TOOL, sessions: SESSIONS_TOOL, addon: APP_TOOL }

export type ServedTool = AnyServedTool & { name: CentraluToolName }

const CENTRALU_SHAPE = { action: z.string(), args: ACTION_ARGS }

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

function fromOldAddonCall(input: Record<string, unknown>): Record<string, unknown> {
  const args = argsObject(input.args)
  if (!isObj(args) || !('app' in args)) return input
  const { app, ...rest } = args
  return { ...input, args: { addon: app, ...rest } }
}

export async function runTool(ctx: ToolContext, name: string, input: Record<string, unknown>): Promise<ToolOutput> {
  if (name === OLD_ADDON_TOOL) return runTool(ctx, ADDON_TOOL, fromOldAddonCall(input))
  const tool = TOOL_NAMES.find((t) => t === name && ROLES[ctx.role].tools[t])
  if (!tool) {
    const have = TOOL_NAMES.filter((t) => ROLES[ctx.role].tools[t])
    return { text: `No tool ${JSON.stringify(name)} in Centralu. The tools you have: ${have.join(', ')}.`, isError: true }
  }
  if (tool === 'centralu') return runCentralu(ctx, typeof input.action === 'string' ? input.action : '', argsObject(input.args))
  return runAction(SPECS[tool], shownActions(ctx.role, tool, SPECS[tool].actions), input, ctx)
}
