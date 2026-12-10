const LINE_BREAKS = String.raw`[\p{Cc}\p{Zl}\p{Zp}]`
// The one set a line does not show (untrusted-text.md "Text an app sends"): ZWJ, ZWNJ and the soft hyphen are part of names
const FORMAT = String.raw`[\p{Cf}\u{e0000}-\u{e007f}]`
const HIDDEN = String.raw`${LINE_BREAKS}|(?![\u00ad\u200c\u200d])${FORMAT}`

/** What a typed name or value may not carry: the joiners too, as one between letters makes a lookalike of another name */
export const HIDDEN_CHARS = new RegExp(`${LINE_BREAKS}|${FORMAT}`, 'u')

const NOT_ON_ONE_LINE = new RegExp(String.raw`(?:\s|${HIDDEN})+`, 'gu')
const BREAKS_IN_PATH = new RegExp(`${LINE_BREAKS}+`, 'gu')

/** A path on one line (#428): only control characters and line separators go, as its spaces and joiners are part of the name */
export function oneLinePath(text: string): string {
  return text.replace(BREAKS_IN_PATH, ' ')
}

/**
 * The one reduction of a name, a task line or a label to one line: a narrower copy lets a bidi override or a NEL
 * through. Not for a path, whose spaces are its own. An object is no text (not `[object Object]`)
 */
export function oneLineText(value: unknown, max = Infinity): string {
  const text =
    typeof value === 'string'
      ? value
      : typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint'
        ? String(value)
        : ''
  const flat = text.replace(NOT_ON_ONE_LINE, ' ').trim()
  return flat.length > max ? flat.slice(0, max) + '…' : flat
}

/** A line's own marks: a fence, a heading, a quote, a list bullet or number, a task box */
const LINE_MARKS = /^\s*(?:`{3,}|~{3,}|#{1,6}\s+|>\s?|(?:[-*+]|\d{1,9}[.)])\s+(?:\[[ xX]\]\s+)?)+/

/**
 * A Markdown body as one line of plain words (#2228), for a subject, a preview or a notification. A link keeps its
 * text, not its address; a mark counts only where Markdown reads one (`snake_case` and `2 * 3` keep theirs).
 */
export function plainLine(body: string, max: number): string {
  return oneLineText(plainText(body), max)
}

export function sentenceStart(words: string): string {
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** The lines kept, for a question's card */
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
