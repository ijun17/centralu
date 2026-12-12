import { z } from 'zod'
import type { ToolOutput } from '../adapters/contract/tool-contract.js'
import { call, FILL, type CallArgs } from '../kernel/call-shape.js'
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
  /** Words a search should find it by that its text lacks, added where a search missed it */
  tags?: readonly string[]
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
  /** What the refusal of an unknown action adds after the list of actions (W24) */
  unknownHint?: string
  /**
   * Its description names the optional arguments too (owner 2026-12-12, #2749 item 5): measured, without them a session
   * read `sessions` help before every start, read or find
   */
  optionalNames?: true
}

/** What every tool takes: an action and its arguments, which Claude sends as JSON text and Codex as an object */
/** The words a find takes, in every tool (design §4④, owner 12-05 Q5): a string, or a list of strings; help says how they match */
export const findWords = () => z.union([z.string(), z.array(z.string())]).describe('text matched exactly as written; in a list, any item may match')

export const ACTION_ARGS = z.union([z.record(z.string(), z.unknown()), z.string()]).optional()

/** `{id, turns?}`: an action's arguments as one line, required ones first; without `optional`, the required ones only. '' for none */
export function argLine(schema: z.ZodObject<z.ZodRawShape>, optional = true): string {
  const isOptional = (f: z.core.$ZodType) => z.safeParse(f, undefined).success
  const keys = Object.entries(schema.shape)
  const ordered = [...keys.filter(([, f]) => !isOptional(f)), ...(optional ? keys.filter(([, f]) => isOptional(f)) : [])]
  if (!ordered.length) return ''
  return `{${ordered.map(([k, f]) => (isOptional(f) ? `${k}?` : k)).join(', ')}}`
}

export const actionLine = (a: ActionSpec<unknown>, optional = true) => [a.name, argLine(a.args, optional)].filter(Boolean).join(' ')

/**
 * The tool's description: its purpose, then one line per action it shows this seat, with the names of its required
 * arguments and no types (owner 12-06, #2678): the optional ones, types, values and defaults are help's, read when needed.
 * A tool that sets `optionalNames` shows the optional names too, marked `?`
 */
export function toolDescription<C>(spec: ToolSpec<C>, shown: readonly ActionSpec<C>[], standing: Standing = FIRST_LEVEL): string {
  return `${spec.purposeFor?.(standing) ?? spec.purpose}\nActions:\n${shown.map((a) => `- ${actionLine(a, spec.optionalNames === true)}: ${a.summary}`).join('\n')}`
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
const TypeJson = z.object({ type: z.union([z.string(), z.array(z.string())]).optional(), enum: z.array(z.unknown()).optional(), items: z.object({ type: z.string().optional() }).optional() })
/** `anyOf`: a field that takes either of its shapes, as find's words (a string or a list) */
const FieldJson = TypeJson.extend({ description: z.string().optional(), anyOf: z.array(TypeJson).optional() })
type FieldJson = z.infer<typeof FieldJson>
type TypeJson = z.infer<typeof TypeJson>
const SchemaJson = z.object({ properties: z.record(z.string(), FieldJson).optional(), required: z.array(z.string()).optional() })

function argsJson(a: ActionSpec<unknown>) {
  const read = SchemaJson.safeParse(z.toJSONSchema(a.args, { io: 'input' }))
  const json = read.success ? read.data : {}
  return { json, required: new Set(json.required ?? []) }
}

/** A call of `a` with its required arguments and `also`, each to fill or choose: where another tool's answer points to it */
export function requiredCall(tool: string, a: ActionSpec<unknown>, also: readonly string[] = []): string {
  const { json, required } = argsJson(a)
  return call(tool, a.name, requiredExample(json.properties ?? {}, new Set([...required, ...also])))
}

/** One action's usage: its summary, its arguments with their types and descriptions, and an example call */
export function usage(tool: string, a: ActionSpec<unknown>): string {
  const { json, required } = argsJson(a)
  const typeOf = (p: TypeJson & { anyOf?: TypeJson[] }): string =>
    p.anyOf ? p.anyOf.map(typeOf).join(' | ') : p.enum ? p.enum.map((v) => JSON.stringify(v)).join(' | ') : p.type === 'array' ? `${p.items?.type ?? 'any'}[]` : Array.isArray(p.type) ? p.type.join(' | ') : (p.type ?? 'any')
  const fields = Object.entries(json.properties ?? {}).map(
    ([k, p]) => `  - ${k} (${typeOf(p)}${required.has(k) ? ', required' : ''})${p.description ? `: ${p.description}` : ''}`,
  )
  const example = a.example ?? requiredExample(json.properties ?? {}, required)
  return [`## ${a.name}`, a.summary, ...(a.detail ? [a.detail] : []), fields.length ? `Arguments:\n${fields.join('\n')}` : 'Arguments: none.', `Example: ${call(tool, a.name, example)}`].join('\n')
}

/**
 * An action with no example of its own shows a call with every required argument (#2789): a bare call there was one the action
 * refuses, and a wrong call's refusal shows this usage. A value to choose is the first one; any other is the caller's to fill, a
 * number or a switch too: a live value would be refused by a bound (`min(2)`) or, copied, act (`remove_approval_rule {id: 1}`)
 */
function requiredExample(properties: Record<string, FieldJson>, required: ReadonlySet<string>): CallArgs {
  const one = (p: FieldJson): CallArgs[string] => {
    if (p.enum?.length && typeof p.enum[0] === 'string') return p.enum[0]
    if (p.type === 'array') return ['…']
    return FILL
  }
  return Object.fromEntries(Object.entries(properties).filter(([k]) => required.has(k)).map(([k, p]) => [k, one(p)]))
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

/** The refusal of an action this seat was not shown: the actions it has, and the tool's hint (W24) */
export function unknownAction<C>(spec: ToolSpec<C>, shown: readonly ActionSpec<C>[], action: string): ToolOutput {
  const names = [...shown.map((a) => a.name), 'help'].join(', ')
  return { text: `No action ${JSON.stringify(action)} in ${spec.name}. The actions you have: ${names}.${spec.unknownHint ? ` ${spec.unknownHint}` : ''}`, isError: true }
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
    // The action's whole help, as W1 promises (design §3 "틀린 인자")
    return { text: `Wrong arguments for ${spec.name} ${a.name}.\n\n${usage(spec.name, a)}`, isError: true }
  }
  return a.run(parsed.data, ctx)
}
