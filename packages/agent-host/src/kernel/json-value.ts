import { isRecord, trimmed } from '@cc/protocol'

export type Obj = Record<string, unknown>

export const isObj: (v: unknown) => v is Obj = isRecord

export const asObj = (v: unknown): Obj => (isObj(v) ? v : {})

export const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback)

export const isFilled = (v: unknown): v is string => typeof v === 'string' && v.length > 0

export const filled = (v: unknown): string | null => (isFilled(v) ? v : null)

export { trimmed }

export const finite = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)

export const tryParseJson = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown
  } catch {
    return undefined
  }
}


export const jsonObject = (v: unknown): Obj => (typeof v === 'string' ? jsonObject(tryParseJson(v)) : asObj(v))

export function trustedJsonText(value: string): string {
  return JSON.stringify(value).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
}
