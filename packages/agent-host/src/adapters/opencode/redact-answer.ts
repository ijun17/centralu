import { z } from 'zod'

/** A key printed as it is: a field's name, letters and underscores. Anything else (an email, an id as a key) is `<key>` */
const NAME = /^[A-Za-z][A-Za-z_]{0,63}$/

function unwrapped(schema: z.ZodType): z.ZodType {
  let s = schema
  while (s instanceof z.ZodOptional || s instanceof z.ZodNullable) {
    const inner: unknown = s.unwrap()
    if (!(inner instanceof z.ZodType)) break
    s = inner
  }
  return s
}

function typeOf(value: unknown): string {
  return value === null ? 'null' : Array.isArray(value) ? `array(${value.length})` : typeof value
}

/**
 * A provider's answer as `pnpm drift:opencode-usage --read` prints it, for a reviewer to record a fixture from: the fields
 * `schema` reads keep their values, every other field keeps its name with its value replaced by its type. So an id, a login,
 * an email or a token the answer carries never reaches the output, whichever field it is in
 */
export function redactAnswer(value: unknown, schema: z.ZodType | null): unknown {
  const s = schema ? unwrapped(schema) : null
  if (value === null || typeof value !== 'object') {
    return s && !(s instanceof z.ZodObject) ? value : `<${typeOf(value)}>`
  }
  if (Array.isArray(value)) return `<${typeOf(value)}>`
  const shape: Readonly<Record<string, z.ZodType>> = s instanceof z.ZodObject ? s.shape : {}
  const out: Record<string, unknown> = {}
  for (const [key, field] of Object.entries(value)) {
    const read = Object.hasOwn(shape, key) ? shape[key] : undefined
    out[NAME.test(key) ? key : '<key>'] = read ? redactAnswer(field, read) : redactAnswer(field, null)
  }
  return out
}
