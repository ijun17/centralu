import type { z } from 'zod'
import type { ToolOutput } from '../../adapters/contract/tool-contract.js'
import { action, type ActionSpec } from '../action-tool.js'
import type { CallArgs } from '../../kernel/call-shape.js'
import type { ToolContext } from '../context.js'
import type { ProposalAnswer } from '../../sessions/assistant/port.js'
import { proposalAnswer } from './words.js'
import type { FlowAnswer } from '../../kernel/tool-answers.js'

export const AREAS = ['updates', 'projects', 'sessions', 'archive', 'machines', 'miniapps', 'preferences', 'limits', 'reports'] as const
export type Area = (typeof AREAS)[number]

export type CommandSpec = ActionSpec<ToolContext> & { area: Area; asks?: (args: unknown) => string | null }

export function command<S extends z.ZodRawShape>(
  area: Area,
  spec: {
    name: string
    about: string
    args: z.ZodObject<S>
    example?: CallArgs
    tags?: readonly string[]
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

export function proposal<S extends z.ZodRawShape, P>(
  area: Area,
  spec: {
    name: string
    about: string
    args: z.ZodObject<S>
    proposed: (args: z.output<z.ZodObject<S>>) => P
    lacking: (p: P) => string | null
    send: (proposals: ToolContext['proposals'], p: P) => ProposalAnswer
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
      return lacking ? { text: lacking, isError: true } : proposalAnswer(spec.send(ctx.proposals, p), spec.words(p))
    },
  })
}

function asksOf<S extends z.ZodRawShape>(schema: z.ZodObject<S>, asks: (args: z.output<z.ZodObject<S>>) => string): (args: unknown) => string | null {
  return (raw) => {
    const given = schema.safeParse(raw)
    return given.success ? asks(given.data) : null
  }
}

export async function flowAnswer(pending: Promise<FlowAnswer>): Promise<ToolOutput> {
  const r = await pending
  return r.ok ? { text: r.text } : { text: `Nothing changed: ${r.error}`, isError: true }
}
