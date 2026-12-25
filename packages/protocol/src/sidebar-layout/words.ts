import { oneLineText } from '../plain-line.js'
import { shortQuote, type Faults } from './faults.js'
import { LAYOUT_LIMITS } from './limits.js'

const ENTITIES: ReadonlyMap<string, string> = new Map([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['nbsp', '\u00a0'],
])

export function readWords(piece: string, line: number, faults: Faults): string {
  if (piece.trim().length > LAYOUT_LIMITS.textPiece) faults.add(line, `A piece of text is longer than ${LAYOUT_LIMITS.textPiece} characters.`)
  const flat = oneLineText(`|${piece}|`).slice(1, -1)
  return flat.replace(/&(#?\w+);/g, (whole, name: string) => {
    const character = ENTITIES.get(name)
    if (character === undefined) faults.add(line, `${shortQuote(whole)} is not known here. Write the character itself, or &amp;, &lt;, &gt;, &quot;, &nbsp;.`)
    return character ?? ''
  })
}
