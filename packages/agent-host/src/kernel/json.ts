import { z } from 'zod'
import { isObj, tryParseJson, type Obj } from './json-value.js'

export const parseJson = (raw: string | null | undefined): unknown => (raw == null ? undefined : tryParseJson(raw))

export const JsonObject = z.custom<Obj>(isObj)
export type JsonObject = Obj

export function readJson<T>(raw: string | null | undefined, schema: z.ZodType<T>, fallback: T): T {
  const r = schema.safeParse(parseJson(raw))
  return r.success ? r.data : fallback
}

export function readJsonList<T>(raw: string | null | undefined, item: z.ZodType<T>): T[] {
  const v = parseJson(raw)
  if (!Array.isArray(v)) return []
  const out: T[] = []
  for (const x of v) {
    const r = item.safeParse(x)
    if (r.success) out.push(r.data)
  }
  return out
}

export function readJsonObjects<T extends object>(raw: string | null | undefined, has: (x: JsonObject) => boolean): T[]
export function readJsonObjects(raw: string | null | undefined, has: (x: JsonObject) => boolean): JsonObject[] {
  return readJsonList(raw, JsonObject).filter(has)
}
