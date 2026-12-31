import { brotliCompressSync, brotliDecompressSync, constants } from 'node:zlib'
import { isObj } from '../../kernel/json-value.js'

export type PackedPayload = { payload: string; output: Buffer | null }

const FAST = { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } }

export function packOutput(kind: string, payload: unknown): PackedPayload {
  const whole = { payload: JSON.stringify(payload), output: null }
  if (kind !== 'tool_result' || !isObj(payload)) return whole
  const { output, ...card } = payload
  const { summary } = card
  if (typeof output !== 'string' || typeof summary !== 'string' || !output.startsWith(summary)) return whole
  const rest = Buffer.from(output.slice(summary.length))
  const packed = rest.length === 0 ? rest : brotliCompressSync(rest, FAST)
  return unpackOutput(summary, packed) === output ? { payload: JSON.stringify(card), output: packed } : whole
}

export function unpackOutput(summary: string, packed: Uint8Array): string {
  return packed.length === 0 ? summary : summary + brotliDecompressSync(packed).toString()
}
