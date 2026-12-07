import type { z } from 'zod'
import type { ToolOutput } from '../../adapters/contract/tool-contract.js'
import { action, type ActionSpec } from '../action-tool.js'
import type { CallArgs } from '../../kernel/call-shape.js'
import type { ToolContext } from '../context.js'
import type { CentraluTools, ProposalAnswer } from '../../adapters/contract.js'
import { proposalAnswer } from './words.js'
import type { AppUpkeepRequest } from '../../sessions/app-upkeep-flow.js'
import type { HousekeepingRequest } from '../../sessions/archive/housekeeping-flow.js'
import type { MachineRequest } from '../../sessions/machine-flow.js'
import type { PreferencesRequest } from '../../sessions/preferences-flow.js'
import type { TrashRequest } from '../../sessions/archive/trash-flow.js'
import type { TrustRequest } from '../../sessions/trust-flow.js'

/*
 * One command of the Assistant's `centralu` tool (docs/agent-host/tool-profiles.md "The centralu tool"): an action like
 * any tool's, filed under the area of Centralu it manages. Each area is its own module, so an area that grows can become a
 * tool of its own by moving its module, with nothing else to change.
 */

/** The areas, in the order the description and help name them */
export const AREAS = ['updates', 'projects', 'sessions', 'archive', 'machines', 'apps', 'preferences', 'limits'] as const
export type Area = (typeof AREAS)[number]

/** `asks`: what the person's card asks, for the answer given while it stands (design §13 W24: `to unlink "lab"`), or null for arguments it cannot read */
export type CommandSpec = ActionSpec<ToolContext> & { area: Area; tags?: readonly string[]; asks?: (args: unknown) => string | null }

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
    /** What the person's card asks, as "to …", for a command that can raise one */
    asks?: (args: z.output<z.ZodObject<S>>) => string
    run: (args: z.output<z.ZodObject<S>>, ctx: ToolContext) => Promise<ToolOutput> | ToolOutput
  },
): CommandSpec {
  const end = spec.about.indexOf('. ')
  const [summary, detail] = end < 0 ? [spec.about, ''] : [spec.about.slice(0, end + 1), spec.about.slice(end + 2)]
  return {
    ...action({ name: spec.name, summary, ...(detail ? { detail } : {}), args: spec.args.strict(), ...(spec.example ? { example: spec.example } : {}), run: spec.run }),
    area,
    ...(spec.tags ? { tags: spec.tags } : {}),
    ...(spec.asks ? { asks: asksOf(spec.args, spec.asks) } : {}),
  }
}

/**
 * A command that proposes what the person approves on a card (a skill, an MCP server): `lacking` names what the proposal
 * misses, which refuses it before it is sent; `words` say what it is and what approval does (`proposalAnswer`)
 */
export function proposal<S extends z.ZodRawShape, P>(
  area: Area,
  spec: {
    name: string
    about: string
    args: z.ZodObject<S>
    proposed: (args: z.output<z.ZodObject<S>>) => P
    lacking: (p: P) => string | null
    send: (ops: CentraluTools, p: P) => Promise<ProposalAnswer>
    words: (p: P) => Parameters<typeof proposalAnswer>[1]
  },
): CommandSpec {
  return command(area, {
    name: spec.name,
    about: spec.about,
    args: spec.args,
    run: async (args, ctx) => {
      const p = spec.proposed(args)
      const lacking = spec.lacking(p)
      return lacking ? { text: lacking, isError: true } : proposalAnswer(await spec.send(ctx.ops, p), spec.words(p))
    },
  })
}

function asksOf<S extends z.ZodRawShape>(schema: z.ZodObject<S>, asks: (args: z.output<z.ZodObject<S>>) => string): (args: unknown) => string | null {
  return (raw) => {
    const given = schema.safeParse(raw)
    return given.success ? asks(given.data) : null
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

/** The commands answered by a flow, one per flow the session's operations run */
export const trustFlow = (req: TrustRequest, ctx: ToolContext) => answered(ctx.ops.trust?.(req, ctx.signal), 'This session cannot change trust.')
export const housekeepingFlow = (req: HousekeepingRequest, ctx: ToolContext) => answered(ctx.ops.housekeeping?.(req, ctx.signal), 'This session cannot do this housekeeping.')
export const trashFlow = (req: TrashRequest, ctx: ToolContext) => answered(ctx.ops.trash?.(req, ctx.signal), 'This session cannot manage the session archive.')
export const machineFlow = (req: MachineRequest, ctx: ToolContext) => answered(ctx.ops.machine?.(req, ctx.signal), 'This session cannot change linked machines.')
export const preferencesFlow = (req: PreferencesRequest, ctx: ToolContext) => answered(ctx.ops.preferences?.(req, ctx.signal), 'This session cannot change preferences.')
export const upkeepFlow = (req: AppUpkeepRequest, ctx: ToolContext) => answered(ctx.ops.appUpkeep?.(req, ctx.signal), 'This session cannot look after apps.')
