import { trustedJsonText } from './json-value.js'

export const FILL = Symbol('fill')

export type CallArgs = Record<string, string | number | boolean | typeof FILL | readonly string[] | Record<string, unknown>>

const value = (v: CallArgs[string]): string =>
  v === FILL ? '"…"' : typeof v === 'string' ? trustedJsonText(v) : JSON.stringify(v)

export function call(tool: string, action: string, args: CallArgs = {}): string {
  const pairs = Object.entries(args).map(([k, v]) => `${k}: ${value(v)}`)
  return `${tool}(action="${action}"${pairs.length ? `, args={${pairs.join(', ')}}` : ''})`
}
