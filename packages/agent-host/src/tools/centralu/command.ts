import type { z } from 'zod'
import type { ToolOutput } from '../../apps/contract.js'
import { action, type ActionSpec } from '../action-tool.js'
import type { CallArgs } from '../../call-shape.js'
import type { ToolContext } from '../context.js'

/*
 * One command of the Assistant's `centralu` tool (docs/agent-host/tool-profiles.md "The centralu tool"): an action like
 * any tool's, filed under the area of Centralu it manages. Each area is its own module, so an area that grows can become a
 * tool of its own by moving its module, with nothing else to change.
 */

/** The areas, in the order the description and help name them */
export const AREAS = ['updates', 'projects', 'sessions', 'archive', 'machines', 'apps', 'preferences', 'limits'] as const
export type Area = (typeof AREAS)[number]

export type CommandSpec = ActionSpec<ToolContext> & { area: Area; tags?: readonly string[] }

/**
 * A command: its `about` text's first sentence is its summary (the line find and help list), the rest its detail (what
 * help adds). `tags` are words a search should find it by that its text lacks, added where a search missed it
 */
export function command<S extends z.ZodRawShape>(
  area: Area,
  spec: {
    name: string
    about: string
    args: z.ZodObject<S>
    example?: CallArgs
    tags?: readonly string[]
    run: (args: z.output<z.ZodObject<S>>, ctx: ToolContext) => Promise<ToolOutput> | ToolOutput
  },
): CommandSpec {
  const end = spec.about.indexOf('. ')
  const [summary, detail] = end < 0 ? [spec.about, ''] : [spec.about.slice(0, end + 1), spec.about.slice(end + 2)]
  return {
    ...action({ name: spec.name, summary, ...(detail ? { detail } : {}), args: spec.args.strict(), ...(spec.example ? { example: spec.example } : {}), run: spec.run }),
    area,
    ...(spec.tags ? { tags: spec.tags } : {}),
  }
}

/** What the operations behind whole areas answer: their own text, or why nothing changed */
type FlowAnswer = { ok: true; text: string } | { ok: false; error: string }

/**
 * A command answered by a flow that writes its own text (machines, trust, the archive…): `pending` is the call, or
 * undefined when the session has no such operation, which it is told with `missing`
 */
export async function answered(pending: Promise<FlowAnswer> | undefined, missing: string): Promise<ToolOutput> {
  if (!pending) return { text: missing, isError: true }
  const r = await pending
  return r.ok ? { text: r.text } : { text: `Nothing changed: ${r.error}`, isError: true }
}
