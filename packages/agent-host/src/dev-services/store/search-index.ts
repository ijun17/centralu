import { asObj } from '../../kernel/json-value.js'
import { parseJson } from '../../kernel/json.js'

export const INDEXED_KINDS: ReadonlySet<string> = new Set(['text', 'reasoning'])

export function indexedText(kind: string, payload: string): string {
  if (!INDEXED_KINDS.has(kind)) return ''
  const p = asObj(parseJson(payload))
  return typeof p.text === 'string' ? p.text : ''
}
