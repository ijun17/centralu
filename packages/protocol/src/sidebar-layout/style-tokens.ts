import { shortQuote, type Faults } from './faults.js'

export type StyleToken = {
  kind: 'word' | 'number' | 'hash' | 'string' | 'sign'
  text: string
  unit: string
  line: number
  spaced: boolean
}

const PIECE =
  /(?<space>\s+|\/\*[\s\S]*?\*\/)|(?<string>"[^"\n\\]*"|'[^'\n\\]*')|(?<hash>#[\w-]+)|(?<number>[+-]?(?:\d+\.?\d*|\.\d+))(?<unit>%|[a-zA-Z]+)?|(?<word>@?-{0,2}[a-zA-Z_][\w-]*)|(?<sign>[{}()[\]:;,.=*>+~!&|^$])/y

export function styleTokens(css: string, lineOf: (index: number) => number, faults: Faults): StyleToken[] {
  const tokens: StyleToken[] = []
  let spaced = true
  PIECE.lastIndex = 0
  while (PIECE.lastIndex < css.length) {
    const at = PIECE.lastIndex
    const found = PIECE.exec(css)?.groups
    if (!found) {
      const comment = css.startsWith('/*', at)
      faults.overLimit(lineOf(at), comment ? 'A comment in the style is not closed with */.' : `The style has ${shortQuote(css.charAt(at))}, which is not part of this format.`)
    }
    if (found.space !== undefined) {
      spaced = true
      continue
    }
    const kind = (['word', 'number', 'hash', 'string', 'sign'] as const).find((k) => found[k] !== undefined) ?? 'sign'
    const raw = found[kind] ?? ''
    tokens.push({ kind, text: kind === 'string' ? raw.slice(1, -1) : raw, unit: found.unit ?? '', line: lineOf(at), spaced })
    spaced = false
  }
  return tokens
}

export const isSign = (token: StyleToken | undefined, sign: string): boolean => token?.kind === 'sign' && token.text === sign
export const written = (tokens: readonly StyleToken[]): string =>
  tokens.map((t, i) => `${t.spaced && i > 0 ? ' ' : ''}${t.text}${t.unit}`).join('')
