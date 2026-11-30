import type { ToolOutput } from '../apps/contract.js'
import { commandHelp, runCommand } from '../sessions/centralu-commands.js'
import type { ToolContext } from './context.js'

/*
 * The Assistant's `centralu` tool: its action is a command's name, so it has no enum and its description names the areas,
 * never the commands. A command keeps the handler, result and card it had as a tool of its own.
 */

export const CENTRALU_DESCRIPTION =
  "Use this to manage Centralu: updates, projects, sessions' settings and the archive, linked machines, apps' versions and runs, preferences and limits.\n" +
  'Actions: help {command?}: the commands, or one command\'s arguments; any command by name with its args. A command that cannot be undone asks the person first.'

export function runCentralu(ctx: ToolContext, action: string, args: unknown): Promise<ToolOutput> | ToolOutput {
  const name = action.trim()
  if (name === 'help') {
    const command = typeof args === 'object' && args !== null && 'command' in args && typeof args.command === 'string' ? args.command : undefined
    return commandHelp(command)
  }
  return runCommand(ctx.ops, name, args, ctx.sessionId, ctx.signal)
}
