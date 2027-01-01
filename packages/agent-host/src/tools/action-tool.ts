import { z } from 'zod'
import { miniappNamed, type ToolOutput } from '../adapters/contract/tool-contract.js'
import { call, FILL, type CallArgs } from '../kernel/call-shape.js'
import { isObj, type Obj } from '../kernel/json-value.js'
import { issuesText, wrongArguments } from '../kernel/tool-answers.js'
import { FIRST_LEVEL, type Standing } from './roles.js'

export type ActionSpec<C> = {
  name: string
  summary: string
  detail?: string
  args: z.ZodObject<z.ZodRawShape>
  example?: CallArgs
  toldByRefusal?: string
  tags?: readonly string[]
  run(args: unknown, ctx: C): Promise<ToolOutput> | ToolOutput
}

export function action<S extends z.ZodRawShape, C>(spec: Omit<ActionSpec<C>, 'args' | 'run'> & { args: z.ZodObject<S>; run(args: z.output<z.ZodObject<S>>, ctx: C): Promise<ToolOutput> | ToolOutput }): ActionSpec<C> {
  return { ...spec, run: (a, ctx) => spec.run(spec.args.parse(a), ctx) }
}

export type ToolSpec<C> = {
  name: string
  title: string
  purpose: string
  purposeFor?: (standing: Standing) => string
  actions: readonly ActionSpec<C>[]
  unknownHint?: string
  optionalNames?: true
}

export const findWords = () => z.union([z.string(), z.array(z.string())]).describe('text matched exactly as written; in a list, any item may match')

export const ACTION_ARGS = z.union([z.record(z.string(), z.unknown()), z.string()]).optional()

export function argLine(schema: z.ZodObject<z.ZodRawShape>, optional = true): string {
  const isOptional = (f: z.core.$ZodType) => z.safeParse(f, undefined).success
  const keys = Object.entries(schema.shape)
  const ordered = [...keys.filter(([, f]) => !isOptional(f)), ...(optional ? keys.filter(([, f]) => isOptional(f)) : [])]
  if (!ordered.length) return ''
  return `{${ordered.map(([k, f]) => (isOptional(f) ? `${k}?` : k)).join(', ')}}`
}

export const actionLine = (a: ActionSpec<unknown>, optional = true) => [a.name, argLine(a.toldByRefusal === undefined ? a.args : a.args.omit({ [a.toldByRefusal]: true }), optional)].filter(Boolean).join(' ')

export function toolDescription<C>(spec: ToolSpec<C>, shown: readonly ActionSpec<C>[], standing: Standing = FIRST_LEVEL): string {
  return `${spec.purposeFor?.(standing) ?? spec.purpose}\nActions:\n${shown.map((a) => `- ${actionLine(a, spec.optionalNames === true)}: ${a.summary}`).join('\n')}`
}

export function inputShape(shown: readonly ActionSpec<unknown>[]) {
  const names: [string, ...string[]] = ['help', ...shown.map((a) => a.name)]
  return { action: z.enum(names), args: ACTION_ARGS }
}

export function inputJsonSchema(shown: readonly ActionSpec<unknown>[]): Record<string, unknown> {
  const { $schema: _, ...rest } = z.toJSONSchema(z.object(inputShape(shown))) as Record<string, unknown>
  return rest
}

const TypeJson = z.object({ type: z.union([z.string(), z.array(z.string())]).optional(), enum: z.array(z.unknown()).optional(), items: z.object({ type: z.string().optional() }).optional() })
const FieldJson = TypeJson.extend({ description: z.string().optional(), anyOf: z.array(TypeJson).optional() })
type FieldJson = z.infer<typeof FieldJson>
type TypeJson = z.infer<typeof TypeJson>
const SchemaJson = z.object({ properties: z.record(z.string(), FieldJson).optional(), required: z.array(z.string()).optional() })

function argsJson(a: ActionSpec<unknown>) {
  const read = SchemaJson.safeParse(z.toJSONSchema(a.args, { io: 'input' }))
  const json = read.success ? read.data : {}
  return { json, required: new Set(json.required ?? []) }
}

export function requiredCall(tool: string, a: ActionSpec<unknown>, also: readonly string[] = []): string {
  const { json, required } = argsJson(a)
  return call(tool, a.name, requiredExample(json.properties ?? {}, new Set([...required, ...also])))
}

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

function requiredExample(properties: Record<string, FieldJson>, required: ReadonlySet<string>): CallArgs {
  const one = (p: FieldJson): CallArgs[string] => {
    if (p.enum?.length && typeof p.enum[0] === 'string') return p.enum[0]
    if (p.type === 'array') return ['…']
    return FILL
  }
  return Object.fromEntries(Object.entries(properties).filter(([k]) => required.has(k)).map(([k, p]) => [k, one(p)]))
}

export function helpText<C>(spec: ToolSpec<C>, shown: readonly ActionSpec<C>[], only?: string): string {
  const head = `${spec.name}: ${spec.title}. Call it as ${spec.name}(action="<action>", args={…}).`
  const one = only === undefined ? undefined : shown.find((a) => a.name === only)
  return [head, ...(one ? [one] : shown).map((a) => usage(spec.name, a))].join('\n\n')
}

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
  if (!schema || !isObj(v)) return v ?? {}
  return Object.fromEntries(
    Object.entries(withMiniappArg(v, schema)).filter(([key, value]) => {
      const field = schema.shape[key]
      const blank = value === null || (typeof value === 'string' && !value.trim())
      return !(field && blank && !z.safeParse(field, value).success && z.safeParse(field, undefined).success)
    }),
  )
}

function withMiniappArg(args: Obj, schema: z.ZodObject<z.ZodRawShape>): Obj {
  if (!('miniapp' in schema.shape) || !('app' in args)) return args
  const { app: _app, ...rest } = args
  return { ...rest, miniapp: miniappNamed(args) ?? args.miniapp ?? args.app }
}

const HELP_ARGS = z.object({ action: z.string().optional() }).strict()

export function unknownAction<C>(spec: ToolSpec<C>, shown: readonly ActionSpec<C>[], action: string): ToolOutput {
  const names = [...shown.map((a) => a.name), 'help'].join(', ')
  return { text: `No action ${JSON.stringify(action)} in ${spec.name}. The actions you have: ${names}.${spec.unknownHint ? ` ${spec.unknownHint}` : ''}`, isError: true }
}

export async function runAction<C>(spec: ToolSpec<C>, shown: readonly ActionSpec<C>[], input: { action?: unknown; args?: unknown }, ctx: C): Promise<ToolOutput> {
  const action = typeof input.action === 'string' ? input.action.trim() : ''
  if (action === 'help') {
    const h = HELP_ARGS.safeParse(argsObject(input.args))
    return { text: helpText(spec, shown, h.success ? h.data.action : undefined) }
  }
  const a = shown.find((s) => s.name === action.toLowerCase())
  if (!a) return unknownAction(spec, shown, action)
  const parsed = a.args.strict().safeParse(argsObject(input.args, a.args), { reportInput: true })
  if (!parsed.success) {
    return { text: `${wrongArguments(`${spec.name} ${a.name}`, issuesText(parsed.error))}\n\n${usage(spec.name, a)}`, isError: true }
  }
  return a.run(parsed.data, ctx)
}
