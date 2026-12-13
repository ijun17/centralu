import { z } from 'zod'

export const OPENCODE_AUTH_FILE = ['opencode', 'auth.json'] as const

export const AUTH_ENTRIES = { openai: 'openai', githubCopilot: 'github-copilot' } as const

export const OPENCODE_USAGE_CONTRACT = {
  file: [
    /\w+\.XDG_DATA_HOME\|\|\(\w+\?\w+\.join\(\w+,"\.local","share"\)/,
    /var (\w+)="opencode",(\w+)=\w+\.join\(\w+,\1\)[^;]{0,200}\bdata:\2,/,
    /\.join\(\w+\.data,"auth\.json"\)/,
  ],
  entries: [/openai:\w+\.make\("openai"\)/, /githubCopilot:\w+\.make\("github-copilot"\)/],
  oauth: [/\("OAuth"\)\(\{type:\w+\("oauth"\),refresh:\w+,access:\w+,expires:\w+,accountId:\w+\(\w+\),enterpriseUrl:\w+\(\w+\)/],
} as const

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

export function missingFromBinary(text: string): string[] {
  return Object.values(OPENCODE_USAGE_CONTRACT)
    .flat()
    .filter((p) => !p.test(text))
    .map((p) => p.source)
}
