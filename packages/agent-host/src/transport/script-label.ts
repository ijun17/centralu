import { displayName } from '@cc/protocol'

const LABEL_MAX = 40
const NOT_IN_A_LABEL = /[^\p{L}\p{N} ._:@/+-]/gu

export function scriptLabel(raw: string | null | undefined): string {
  const plain = displayName(raw ?? '', 120).replace(NOT_IN_A_LABEL, '').replace(/ +/g, ' ').trim().slice(0, LABEL_MAX).trim()
  return plain || 'unnamed'
}
