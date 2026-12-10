// Frames for text handed to an agent from an app (docs/security-boundaries/untrusted-text.md "Text an app sends").
// Here, not in the host, so the e2e mock builds the same frame: a copy would let screen tests pass on text the host
// never builds.

/** A party's string in a frame's one-line header (#120): a newline in it could draw a fake `Person:` field */
export function frameField(value: string): string {
  return oneLineText(value, 120)
}

/** What breaks a line: control characters (NEL among them) and the line and paragraph separators */
const LINE_BREAKS = String.raw`[\p{Cc}\p{Zl}\p{Zp}]`
/**
 * The one set of what a line does not show (untrusted-text.md "Text an app sends"): what breaks it, and the format
 * characters (bidi controls, zero-width space, word joiner, the tag characters that hide text from a reader), except
 * ZWJ, ZWNJ and the soft hyphen, which are part of names
 */
const HIDDEN = String.raw`${LINE_BREAKS}|(?![\u00ad\u200c\u200d])[\p{Cf}\u{e0000}-\u{e007f}]`

/** A character a one-line text may not carry: a card or a list line would not show what it hides */
export const HIDDEN_CHARS = new RegExp(HIDDEN, 'u')

const NOT_ON_ONE_LINE = new RegExp(String.raw`(?:\s|${HIDDEN})+`, 'gu')
const BREAKS_IN_PATH = new RegExp(`${LINE_BREAKS}+`, 'gu')

/**
 * A path on one line, otherwise as written (#428): only what breaks a line goes. A path is not a label: its runs of
 * spaces and its joiners are part of the name, and `oneLineText` would name a folder that does not exist.
 */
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
