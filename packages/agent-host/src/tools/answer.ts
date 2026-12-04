import type { ToolOutput } from '../apps/contract.js'
import { trustedJsonText } from '../sessions/tool-answers.js'

/*
 * Every answer a tool gives has one of four shapes (docs/agent-host/tool-profiles.md "Answers"): done, refused, someone
 * else's words quoted, or a card the person answers. And every call an answer, a notice or help names is written by `call`,
 * so no text names a tool by hand.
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

/** A result: what was done, the words it carries, and the next step */
export function done(what: string, opts: { quote?: string; next?: string } = {}): ToolOutput {
  return { text: [what, opts.quote, opts.next ? `Next: ${opts.next}` : ''].filter(Boolean).join('\n') }
}

/** A refusal: what was not done, why, and what to do instead */
export function refuse(what: string, why: string, instead?: string): ToolOutput {
  return { text: `Not ${what}: ${why}${instead ? `\nInstead: ${instead}` : ''}`, isError: true }
}

/**
 * Someone else's words: a session's or a report's line by line under `>`, an app's under its name. None of it can pose as
 * a line of Centralu's own
 */
export function quote(text: string, app?: string): string {
  const lines = text.split('\n').map((l) => `> ${l}`).join('\n')
  return app === undefined ? lines : `From the app ${trustedJsonText(app)}:\n${lines}`
}

/** A card the person answers: the call ends here, and the caller is told when they do */
export function asked(card: string): ToolOutput {
  return { text: `Asked the person ${card} (a card in their window). You are told when they answer; end your turn.` }
}
