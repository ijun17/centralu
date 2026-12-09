// Frames for text handed to an agent from an app (docs/security-boundaries/untrusted-text.md "Text an app sends").
// Here, not in the host, so the e2e mock builds the same frame: a copy would let screen tests pass on text the host
// never builds.

/** A party's string in a frame's one-line header (#120): a newline in it could draw a fake `Person:` field */
export function frameField(value: string): string {
  return oneLineText(value, 120)
}

// The set is untrusted-text.md's: the tag characters hide text from a reader; ZWJ, ZWNJ and a soft hyphen are part of
// a name and stay
const NOT_ON_ONE_LINE =
  /[\s\p{Cc}\u061c\u200b\u200e\u200f\u202a-\u202e\u2060\u2066-\u2069\u{e0000}-\u{e007f}]+/gu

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
