import { trustedJsonText } from './json-value.js'

/*
 * The one shape every call takes in a text an agent reads (design §4⑥): results, help, notices and refusals alike, so no
 * text names a tool by hand.
 */

/** An argument the caller fills in itself, written `…` */
export const FILL = Symbol('fill')

export type CallArgs = Record<string, string | number | boolean | typeof FILL | readonly string[] | Record<string, unknown>>

const value = (v: CallArgs[string]): string =>
  v === FILL ? '"…"' : typeof v === 'string' ? trustedJsonText(v) : JSON.stringify(v)

/** The one form of a call in any text: `sessions(action="read", args={sessionId: "9b3e10f2"})` */
export function call(tool: string, action: string, args: CallArgs = {}): string {
  const pairs = Object.entries(args).map(([k, v]) => `${k}: ${value(v)}`)
  return `${tool}(action="${action}"${pairs.length ? `, args={${pairs.join(', ')}}` : ''})`
}
