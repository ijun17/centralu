const LINE_BREAKS = String.raw`[\p{Cc}\p{Zl}\p{Zp}]`
const FORMAT = String.raw`[\p{Cf}\u{e0000}-\u{e007f}]`
const HIDDEN = String.raw`${LINE_BREAKS}|(?![\u00ad\u200c\u200d])${FORMAT}`

export const HIDDEN_CHARS = new RegExp(`${LINE_BREAKS}|${FORMAT}`, 'u')

export const HIDDEN_IN_TEXT = new RegExp(HIDDEN, 'u')

export const FORMAT_CHARS = new RegExp(FORMAT, 'u')

export const SESSION_NAME_HIDDEN = 'Session name cannot contain invisible characters'

const NOT_ON_ONE_LINE = new RegExp(String.raw`(?:\s|${HIDDEN})+`, 'gu')
const NOT_IN_A_NAME = new RegExp(String.raw`(?:\s|${LINE_BREAKS}|${FORMAT})+`, 'gu')
const BREAKS_IN_PATH = new RegExp(`${LINE_BREAKS}+`, 'gu')

export function oneLinePath(text: string): string {
  return text.replace(BREAKS_IN_PATH, ' ')
}

export function oneLineText(value: unknown, max = Infinity): string {
  return flattened(value, NOT_ON_ONE_LINE, max)
}

export function displayName(value: unknown, max = Infinity): string {
  return flattened(value, NOT_IN_A_NAME, max)
}

function flattened(value: unknown, gaps: RegExp, max: number): string {
  const text =
    typeof value === 'string'
      ? value
      : typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint'
        ? String(value)
        : ''
  const flat = text.replace(gaps, ' ').trim()
  return flat.length > max ? flat.slice(0, max) + '\u2026' : flat
}

const LINE_MARKS = /^\s*(?:`{3,}|~{3,}|#{1,6}\s+|>\s?|(?:[-*+]|\d{1,9}[.)])\s+(?:\[[ xX]\]\s+)?)+/

export function plainLine(body: string, max: number): string {
  return oneLineText(plainText(body), max)
}

export function sentenceStart(words: string): string {
  return words.charAt(0).toUpperCase() + words.slice(1)
}

export function plainLines(body: string, lines: number, max: number): string {
  const text = plainText(body)
    .split('\n')
    .map((l) => oneLineText(l))
    .filter((l) => l !== '')
    .slice(0, lines)
    .join('\n')
  return text.length > max ? `${text.slice(0, max)}…` : text
}

function plainText(body: string): string {
  return body
    .split('\n')
    .map((line) => line.replace(LINE_MARKS, ''))
    .join('\n')
    .replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, '$1')
    .replace(/`+([^`\n]+?)`+/g, '$1')
    .replace(/(\*\*|__|~~)(?=\S)(.+?)(?<=\S)\1/g, '$2')
    .replace(/(?<![\w*])\*(?=\S)([^*\n]+?)(?<=\S)\*(?![\w*])/g, '$1')
    .replace(/(?<![\w_])_(?=\S)([^_\n]+?)(?<=\S)_(?![\w_])/g, '$1')
}
