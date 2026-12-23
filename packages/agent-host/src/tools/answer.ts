import type { ToolOutput } from '../adapters/contract/tool-contract.js'
import { trustedJsonText } from '../kernel/json-value.js'
import { WORDS_CHARS } from '../kernel/find.js'

export function toolDone(what: string, opts: { quote?: string; next?: string } = {}): ToolOutput {
  return { text: [what, opts.quote, opts.next ? `Next: ${opts.next}` : ''].filter(Boolean).join('\n') }
}

export function toolRefusal(what: string, why: string, instead?: string, sameLine = false): ToolOutput {
  return { text: `Not ${what}: ${why}${instead ? `${sameLine ? ' ' : '\n'}Instead: ${instead}` : ''}`, isError: true }
}

export const wordsRefused = (what: string): ToolOutput => toolRefusal(what, `words holds at most ${WORDS_CHARS} characters in all.`, 'a shorter string.')

export function quote(text: string, app?: string): string {
  const lines = text.split('\n').map((l) => `> ${l}`).join('\n')
  return app === undefined ? lines : `From the mini app ${trustedJsonText(app)}:\n${lines}`
}

export function asked(card: string): ToolOutput {
  return { text: `Asked the person ${card} (a card in their window). You are told when they answer; end your turn.` }
}
