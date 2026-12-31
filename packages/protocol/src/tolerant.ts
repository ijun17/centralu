import type { z } from 'zod'

export function parseTolerant<S extends z.ZodType>(schema: S, raw: unknown): z.output<S>
export function parseTolerant(schema: z.ZodType, raw: unknown): unknown {
  const parsed = schema.safeParse(raw)
  return parsed.success ? parsed.data : salvage(schema, raw)
}

type Def = {
  type: string
  innerType?: z.ZodType
  shape?: Record<string, z.ZodType>
  catchall?: z.ZodType
  element?: z.ZodType
  valueType?: z.ZodType
  getter?: () => z.ZodType | undefined
  options?: z.ZodType[]
  discriminator?: string
}

export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

export const tryParseJson = (text: string): unknown => {
  try {
    const parsed: unknown = JSON.parse(text)
    return parsed
  } catch {
    return undefined
  }
}

export const trimmed = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined)

const isSchema = (v: unknown): v is z.ZodType =>
  isRecord(v) && typeof v.safeParse === 'function' && isRecord(v.def)
const isFunction = (v: unknown): v is () => unknown => typeof v === 'function'
const schemaOrUndefined = (v: unknown): z.ZodType | undefined => (isSchema(v) ? v : undefined)

function defOf(schema: z.ZodType): Def {
  const d: Record<string, unknown> = isRecord(schema.def) ? schema.def : {}
  const { shape, getter, options, discriminator } = d
  return {
    type: typeof d.type === 'string' ? d.type : '',
    innerType: schemaOrUndefined(d.innerType),
    shape: isRecord(shape)
      ? Object.fromEntries(Object.entries(shape).filter((e): e is [string, z.ZodType] => isSchema(e[1])))
      : undefined,
    catchall: schemaOrUndefined(d.catchall),
    element: schemaOrUndefined(d.element),
    valueType: schemaOrUndefined(d.valueType),
    getter: isFunction(getter) ? () => schemaOrUndefined(getter()) : undefined,
    options: Array.isArray(options) ? options.filter(isSchema) : undefined,
    discriminator: typeof discriminator === 'string' ? discriminator : undefined,
  }
}

function salvage(schema: z.ZodType, raw: unknown): unknown {
  const def = defOf(schema)
  switch (def.type) {
    case 'optional':
    case 'nullable':
      return raw === undefined || raw === null || !def.innerType ? raw : parseTolerant(def.innerType, raw)
    case 'default':
    case 'prefault':
      if (raw === undefined) return schema.safeParse(undefined).data
      return def.innerType ? parseTolerant(def.innerType, raw) : raw
    case 'lazy': {
      const inner = def.getter?.()
      return inner ? parseTolerant(inner, raw) : raw
    }
    case 'object': {
      if (!isRecord(raw)) return raw
      const out: Record<string, unknown> = def.catchall && def.catchall.def.type !== 'never' ? { ...raw } : {}
      for (const [key, field] of Object.entries(def.shape ?? {})) {
        const value = parseTolerant(field, raw[key])
        if (value !== undefined || key in raw) out[key] = value
      }
      return out
    }
    case 'array': {
      const element = def.element
      return Array.isArray(raw) && element ? raw.map((item: unknown) => parseTolerant(element, item)) : raw
    }
    case 'record': {
      const valueType = def.valueType
      return isRecord(raw) && valueType
        ? Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, parseTolerant(valueType, v)]))
        : raw
    }
    case 'union': {
      const tagName = def.discriminator
      if (!tagName) {
        const alike = def.options?.filter((o) => defOf(o).type === (Array.isArray(raw) ? 'array' : 'object')) ?? []
        return alike.length === 1 && alike[0] ? salvage(alike[0], raw) : raw
      }
      if (!isRecord(raw)) return raw
      const tag = raw[tagName]
      const branch = def.options?.find((o) => defOf(o).shape?.[tagName]?.safeParse(tag).success)
      return branch ? salvage(branch, raw) : raw
    }
    default:
      return raw
  }
}
