import { z } from 'zod'
import type { ToolOutput } from '../apps/contract.js'
import { call, type CallArgs } from '../call-shape.js'
import { FIRST_LEVEL, type Standing } from './roles.js'

/*
 * One tool as a spec (docs/agent-host/tool-profiles.md "One spec per tool"): a purpose sentence and its actions. Everything
 * an agent reads of a tool is generated from it, so the description, the schema, `help`, a wrong call's answer and every
 * call an answer names cannot drift apart.
 */

/** One action of a tool. `args` is the one source of its arguments: the description's line, help, and the check */
export type ActionSpec<C> = {
  name: string
  /** One line: in the description, in help and in find */
  summary: string
  /** What help adds below the summary: rules and effects too long for every request */
  detail?: string
  args: z.ZodObject<z.ZodRawShape>
  example?: CallArgs
  /** Other words a model calls it by ("list" for find): an unknown action that is one of them is answered with this one */
  aliases?: readonly string[]
  run(args: unknown, ctx: C): Promise<ToolOutput> | ToolOutput
}

/** One action, its `run` handed the arguments its own schema reads: the runner checked them already, so the parse only types them */
export function action<S extends z.ZodRawShape, C>(spec: Omit<ActionSpec<C>, 'args' | 'run'> & { args: z.ZodObject<S>; run(args: z.output<z.ZodObject<S>>, ctx: C): Promise<ToolOutput> | ToolOutput }): ActionSpec<C> {
  return { ...spec, run: (a, ctx) => spec.run(spec.args.parse(a), ctx) }
}

export type ToolSpec<C> = {
  name: string
  /** What it is for in a few words, heading its help: "see and run sessions" */
  title: string
  /** The one hand-written sentence or paragraph opening its description: what the tool is for, and the rules a caller must not lose */
  purpose: string
  /** The purpose as one session reads it, where it depends on where the session stands */
  purposeFor?: (standing: Standing) => string
  actions: readonly ActionSpec<C>[]
}

/** What every tool takes: an action and its arguments, which Claude sends as JSON text and Codex as an object */
export const ACTION_ARGS = z.union([z.record(z.string(), z.unknown()), z.string()]).optional()

/** `{id, turns?}`: an action's arguments as one line, required ones first. '' for none */
export function argLine(schema: z.ZodObject<z.ZodRawShape>): string {
  const keys = Object.entries(schema.shape)
  if (!keys.length) return ''
  const optional = (f: z.core.$ZodType) => z.safeParse(f, undefined).success
  const ordered = [...keys.filter(([, f]) => !optional(f)), ...keys.filter(([, f]) => optional(f))]
  return `{${ordered.map(([k, f]) => (optional(f) ? `${k}?` : k)).join(', ')}}`
}

export const lineOf = (a: ActionSpec<unknown>) => [a.name, argLine(a.args)].filter(Boolean).join(' ')

/**
 * The tool's description: its purpose, then one line per action it shows this seat, with the names of its arguments and
 * no types (`?` marks one that may be left out). The types, values and defaults are help's: they are read when needed
 */
export function describe<C>(spec: ToolSpec<C>, shown: readonly ActionSpec<C>[], standing: Standing = FIRST_LEVEL): string {
  return `${spec.purposeFor?.(standing) ?? spec.purpose}\nActions:\n${shown.map((a) => `- ${lineOf(a)}: ${a.summary}`).join('\n')}`
}

/** The input schema every tool has: the actions it shows this seat, plus help */
export function inputShape(shown: readonly ActionSpec<unknown>[]) {
  const names: [string, ...string[]] = ['help', ...shown.map((a) => a.name)]
  return { action: z.enum(names), args: ACTION_ARGS }
}

/** The input schema as JSON, as a bridge serves it: no `$schema` line, which every tool would carry for nothing */
export function inputJsonSchema(shown: readonly ActionSpec<unknown>[]): Record<string, unknown> {
  const { $schema: _, ...rest } = z.toJSONSchema(z.object(inputShape(shown))) as Record<string, unknown>
  return rest
}

/** The part of a field's JSON Schema `help` reads; zod writes it, and anything else is shown as `any` */
const FieldJson = z.object({ type: z.union([z.string(), z.array(z.string())]).optional(), enum: z.array(z.unknown()).optional(), description: z.string().optional(), items: z.object({ type: z.string().optional() }).optional() })
type FieldJson = z.infer<typeof FieldJson>
const SchemaJson = z.object({ properties: z.record(z.string(), FieldJson).optional(), required: z.array(z.string()).optional() })

/** One action's usage: its summary, its arguments with their types and descriptions, and an example call */
export function usage(tool: string, a: ActionSpec<unknown>): string {
  const read = SchemaJson.safeParse(z.toJSONSchema(a.args, { io: 'input' }))
  const json = read.success ? read.data : {}
  const required = new Set(json.required ?? [])
  const typeOf = (p: FieldJson) =>
    p.enum ? p.enum.map((v) => JSON.stringify(v)).join(' | ') : p.type === 'array' ? `${p.items?.type ?? 'any'}[]` : Array.isArray(p.type) ? p.type.join(' | ') : (p.type ?? 'any')
  const fields = Object.entries(json.properties ?? {}).map(
    ([k, p]) => `  - ${k} (${typeOf(p)}${required.has(k) ? ', required' : ''})${p.description ? `: ${p.description}` : ''}`,
  )
  return [`## ${a.name}`, a.summary, ...(a.detail ? [a.detail] : []), fields.length ? `Arguments:\n${fields.join('\n')}` : 'Arguments: none.', `Example: ${call(tool, a.name, a.example ?? {})}`].join('\n')
}

/** `help {action?}`: every shown action's usage, or one's */
export function helpText<C>(spec: ToolSpec<C>, shown: readonly ActionSpec<C>[], only?: string): string {
  const head = `${spec.name}: ${spec.title}. Call it as ${spec.name}(action="<action>", args={…}).`
  const one = only === undefined ? undefined : shown.find((a) => a.name === only)
  return [head, ...(one ? [one] : shown).map((a) => usage(spec.name, a))].join('\n\n')
}

/**
 * The arguments as an object: JSON text read, null or nothing as none. A field left blank or null that its schema would refuse
 * but can leave out is left out: models send null or "" for an optional field they mean to skip
 */
export function argsObject(raw: unknown, schema?: z.ZodObject<z.ZodRawShape>): unknown {
  let v: unknown = raw ?? {}
  if (typeof v === 'string') {
    const t = v.trim()
    if (!t) return {}
    try {
      v = JSON.parse(t) as unknown
    } catch {
      return v
    }
  }
  if (!schema || typeof v !== 'object' || v === null || Array.isArray(v)) return v ?? {}
  return Object.fromEntries(
    Object.entries(v).filter(([key, value]) => {
      const field = schema.shape[key]
      const blank = value === null || (typeof value === 'string' && !value.trim())
      return !(field && blank && !z.safeParse(field, value).success && z.safeParse(field, undefined).success)
    }),
  )
}

const HELP_ARGS = z.object({ action: z.string().optional() }).strict()

/** The edit distance of two short words: how the nearest action to a mistyped one is chosen */
export function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++) next.push(Math.min((row[j] ?? 0) + 1, (next[j - 1] ?? 0) + 1, (row[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1)))
    row = next
  }
  return row[b.length] ?? 0
}

/**
 * The refusal of an action this seat was not shown: the actions it has, and the one it may have meant, by a name a typo
 * away or by another word for it, with its line as the description gives it
 */
export function unknownAction<C>(spec: ToolSpec<C>, shown: readonly ActionSpec<C>[], action: string): ToolOutput {
  const word = action.toLowerCase()
  const near = shown.find((a) => a.aliases?.includes(word)) ?? shown.find((a) => distance(a.name, word) <= 2)
  const names = [...shown.map((a) => a.name), 'help'].join(', ')
  return {
    text: `No action ${JSON.stringify(action)} in ${spec.name}. The actions you have: ${names}.${near ? `\nYou may mean ${lineOf(near)}: ${near.summary}` : ''}`,
    isError: true,
  }
}

/**
 * Runs one call of a tool for a seat: help, an action it was not shown, arguments its schema refuses (answered with its usage),
 * or the action itself
 */
export async function runAction<C>(spec: ToolSpec<C>, shown: readonly ActionSpec<C>[], input: { action?: unknown; args?: unknown }, ctx: C): Promise<ToolOutput> {
  const action = typeof input.action === 'string' ? input.action.trim() : ''
  if (action === 'help') {
    const h = HELP_ARGS.safeParse(argsObject(input.args))
    return { text: helpText(spec, shown, h.success ? h.data.action : undefined) }
  }
  const a = shown.find((s) => s.name === action.toLowerCase())
  if (!a) return unknownAction(spec, shown, action)
  const parsed = a.args.strict().safeParse(argsObject(input.args, a.args))
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.') || 'args'}: ${i.message}`).join('; ')
    return { text: `Wrong arguments for ${spec.name} ${a.name} (${issues}). It takes: ${lineOf(a)}.\n\n${usage(spec.name, a)}`, isError: true }
  }
  return a.run(parsed.data, ctx)
}
