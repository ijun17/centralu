import { z } from 'zod'
import { MINIAPP_TOOL, OLD_MINIAPP_TOOL, type ServedTool as AnyServedTool, type ToolOutput } from '../adapters/contract/tool-contract.js'
import { asObj } from '../kernel/json-value.js'
import { ACTION_ARGS, argsObject, toolDescription, inputJsonSchema, inputShape, runAction, type ToolSpec } from './action-tool.js'
import { APP_TOOL } from './app-tool.js'
import { CENTRALU_DESCRIPTION, COMMAND_NAMES, runCentralu } from './centralu-tool.js'
import type { ToolContext } from './context.js'
import { MAIL_TOOL } from './mail-tool.js'
import { FIRST_LEVEL, shownActions, TOOL_NAMES, ROLES, type RoleName, type Standing, type CentraluToolName } from './roles.js'
import { SESSIONS_TOOL } from './sessions-tool.js'

const SPECS: Record<Exclude<CentraluToolName, 'centralu'>, ToolSpec<ToolContext>> = { mail: MAIL_TOOL, sessions: SESSIONS_TOOL, miniapp: APP_TOOL }

export type ServedTool = AnyServedTool & { name: CentraluToolName }

function callLabel(name: CentraluToolName, action: unknown): string {
  const actions = name === 'centralu' ? ['find', ...COMMAND_NAMES] : SPECS[name].actions.map((a) => a.name)
  const own = ['help', ...actions].find((a) => a === action)
  return own ? `${name} ${own}` : name
}

export function rpcLabel(method: string, params: unknown): string {
  const { name, args } = method === 'assistant.tool' ? asObj(params) : {}
  const tool = TOOL_NAMES.find((t) => t === name)
  return tool ? `${method} ${callLabel(tool, asObj(args).action)}` : method
}

const CENTRALU_SHAPE = { action: z.string(), args: ACTION_ARGS }

export function servedTools(role: RoleName, standing: Standing = FIRST_LEVEL): ServedTool[] {
  return TOOL_NAMES.flatMap((name): ServedTool[] => {
    if (!ROLES[role].tools[name]) return []
    const label = (action: unknown) => callLabel(name, action)
    if (name === 'centralu') {
      const { $schema: _, ...inputSchema } = z.toJSONSchema(z.object(CENTRALU_SHAPE)) as Record<string, unknown>
      return [{ name, label, description: CENTRALU_DESCRIPTION, shape: CENTRALU_SHAPE, inputSchema }]
    }
    const spec = SPECS[name]
    const shown = shownActions(role, name, spec.actions)
    return [{ name, label, description: toolDescription(spec, shown, standing), shape: inputShape(shown), inputSchema: inputJsonSchema(shown) }]
  })
}

export async function runTool(ctx: ToolContext, name: string, input: Record<string, unknown>): Promise<ToolOutput> {
  if (name === OLD_MINIAPP_TOOL) return runTool(ctx, MINIAPP_TOOL, input)
  const tool = TOOL_NAMES.find((t) => t === name && ROLES[ctx.role].tools[t])
  if (!tool) {
    const have = TOOL_NAMES.filter((t) => ROLES[ctx.role].tools[t])
    return { text: `No tool ${JSON.stringify(name)} in Centralu. The tools you have: ${have.join(', ')}.`, isError: true }
  }
  if (tool === 'centralu') return runCentralu(ctx, typeof input.action === 'string' ? input.action : '', argsObject(input.args))
  return runAction(SPECS[tool], shownActions(ctx.role, tool, SPECS[tool].actions), input, ctx)
}
