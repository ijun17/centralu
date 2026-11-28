/**
 * What reading OpenCode's provider limits depends on in the installed binary (#2462; docs/agent-host/adapters/vendor-drift-checks.md),
 * as its bundled code spells it, read in 1.19.4. Its names are minified, so each is a pattern with the short names left open.
 * The limits' addresses are not in the binary (OpenCode never asks them), so only the sign-ins file is watched
 */
import { z } from 'zod'

/** The sign-ins file under the data folder (`os.ts` `xdgDataFile`) */
export const OPENCODE_AUTH_FILE = ['opencode', 'auth.json'] as const

/** The entries of the sign-ins file whose limits are read: OpenCode's provider ids */
export const AUTH_ENTRIES = { openai: 'openai', githubCopilot: 'github-copilot' } as const

export const OPENCODE_USAGE_CONTRACT = {
  /** Where the file is (`OPENCODE_AUTH_FILE`): xdg-basedir's data folder, OpenCode's own under it, the file in that */
  file: [
    /\w+\.XDG_DATA_HOME\|\|\(\w+\?\w+\.join\(\w+,"\.local","share"\)/,
    /var (\w+)="opencode",(\w+)=\w+\.join\(\w+,\1\)[^;]{0,200}\bdata:\2,/,
    /\.join\(\w+\.data,"auth\.json"\)/,
  ],
  /** The provider ids the entries are keyed by */
  entries: [/openai:\w+\.make\("openai"\)/, /githubCopilot:\w+\.make\("github-copilot"\)/],
  /** The OAuth entry's fields, in its class's order: the ones `sign-ins.ts` reads are all here */
  oauth: [/\("OAuth"\)\(\{type:\w+\("oauth"\),refresh:\w+,access:\w+,expires:\w+,accountId:\w+\(\w+\),enterpriseUrl:\w+\(\w+\)/],
} as const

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

/** The contract's patterns the binary's text does not match, by their source */
export function missingFromBinary(text: string): string[] {
  return Object.values(OPENCODE_USAGE_CONTRACT)
    .flat()
    .filter((p) => !p.test(text))
    .map((p) => p.source)
}
