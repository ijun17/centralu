import { z } from 'zod'
import type { ToolOutput } from '../apps/contract.js'
import { commandHelp, runCommand } from '../sessions/centralu-commands.js'
import { argsObject } from './action-tool.js'
import { refuse } from './answer.js'
import { sessionNamed, type ToolContext } from './context.js'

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
  // A session is named as every tool names it (its id or short id): the commands take its whole id
  const raw = argsObject(args)
  const read = z.object({ sessionId: z.unknown() }).loose().safeParse(raw)
  const given = read.success ? read.data : null
  if (given && typeof given.sessionId === 'string' && given.sessionId.trim() && given.sessionId.trim() !== ctx.sessionId) {
    const named = sessionNamed(ctx, given.sessionId)
    if (!named.ok) return refuse('run', named.why)
    return runCommand(ctx.ops, name, { ...given, sessionId: named.session.id }, ctx.sessionId, ctx.signal)
  }
  return runCommand(ctx.ops, name, args, ctx.sessionId, ctx.signal)
}
