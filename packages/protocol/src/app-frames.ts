// Frames for text handed to an agent from an app (docs/security-boundaries/untrusted-text.md "Text an app sends").
// Here, not in the host, so the e2e mock builds the same frame: a copy would let screen tests pass on text the host
// never builds.

import { oneLineText } from './plain-line.js'

/** A party's string in a frame's one-line header (#120): a newline in it could draw a fake `Person:` field */
export function frameField(value: string): string {
  return oneLineText(value, 120)
}
