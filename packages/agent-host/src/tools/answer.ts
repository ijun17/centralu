import type { ToolOutput } from '../adapters/contract/tool-contract.js'
import { trustedJsonText } from '../kernel/json-value.js'
import { WORDS_CHARS } from '../kernel/find.js'

/*
 * Every answer a tool gives has one of four shapes (docs/agent-host/tool-profiles.md "Answers"): done, refused, someone
 * else's words quoted, or a card the person answers. The calls they name are written by `call` (call-shape.ts).
 */

export function toolDone(what: string, opts: { quote?: string; next?: string } = {}): ToolOutput {
  return { text: [what, opts.quote, opts.next ? `Next: ${opts.next}` : ''].filter(Boolean).join('\n') }
}

/** `sameLine`: "Instead:" after the reason on its line, as W22 writes it; on a line of its own otherwise, as W24 does */
export function toolRefusal(what: string, why: string, instead?: string, sameLine = false): ToolOutput {
  return { text: `Not ${what}: ${why}${instead ? `${sameLine ? ' ' : '\n'}Instead: ${instead}` : ''}`, isError: true }
}

/** Words longer in all than a find takes: nothing is searched (owner 12-05 Q5) */
export const wordsRefused = (what: string): ToolOutput => toolRefusal(what, `words holds at most ${WORDS_CHARS} characters in all.`, 'a shorter string.')

/**
 * Someone else's words: a session's or a report's line by line under `>`, an app's under its name. None of it can pose as
 * a line of Centralu's own
 */
export function quote(text: string, app?: string): string {
  const lines = text.split('\n').map((l) => `> ${l}`).join('\n')
  return app === undefined ? lines : `From the app ${trustedJsonText(app)}:\n${lines}`
}

export function asked(card: string): ToolOutput {
  return { text: `Asked the person ${card} (a card in their window). You are told when they answer; end your turn.` }
}
