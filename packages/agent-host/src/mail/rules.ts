import { createHash } from 'node:crypto'
import { asObj } from '../kernel/json-value.js'
import { rpcError, type RpcError } from '../kernel/rpc-error.js'
import type { MailRow } from '../dev-services/store/mailbox.js'
import { MailRefused, type Refusal } from './port.js'
import { hourFloor } from '../kernel/time-constants.js'
import type { RefusedBy } from '../tool-sign-ins.js'

const REFUSALS = [
  'bad_address',
  'not_found',
  'not_allowed',
  'empty',
  'too_long',
  'rate_limited',
  'bad_value',
  'policy',
  'gone',
  'ambiguous',
  'unknown',
  'elsewhere',
  'unknown_message',
  'recipients',
  'not_yours',
  'repeat',
  'removed',
  'untrusted_project',
  'answered',
  'busy',
] as const
export type MailRefusal = (typeof REFUSALS)[number]

export function refuse(reason: MailRefusal, message: string, more: Record<string, unknown> = {}): RpcError {
  return rpcError(message, 'refused', { retryable: false, data: { reason, ...more } })
}

export function refuseAcross(why: string, text: string): RpcError {
  return refuse(REFUSALS.find((r) => r === why) ?? 'elsewhere', text)
}

export function refusalReason(err: unknown): MailRefusal | undefined {
  const reason = asObj(asObj(err).data).reason
  return REFUSALS.find((r) => r === reason)
}


export const hourlyKey = (key: string, now: number): string => `${key}:${hourFloor(now)}`
export const WARN_PAIR_TURNS_PER_HOUR = 20
export const WARN_HOST_TURNS_PER_HOUR = 60

export const REFUSAL_TEXT = {
  answered: (id: string) => `${id} is answered already: a question is answered once. Write to say more.`,
} as const

export const WARNING_TEXT = {
  pair: (a: string, b: string, turns: number) =>
    `${a} and ${b} started ${turns} turns of each other by mail in the last hour, with no word from you. Their mail still goes: write to either, or stop one, if they are going round in circles.`,
  host: (turns: number, computer: string) =>
    `Mail between sessions started ${turns} turns on ${computer} in the last hour. It still goes: look at the busy sessions if that is more than you expect.`,
  signInLost: ({ label, step, by }: { label: string; step: string; by: RefusedBy }, computer: string) =>
    `${label}'s sign-in on ${computer} stopped working: ${by === 'turn' ? 'a turn was refused' : 'its usage read was refused'}. ${step}`,
  compactCycles: (session: string, cycles: number) =>
    `${session} asked to compact its conversation and went on to its next step ${cycles} times in the last hour. It keeps working: look at it if that is more than you expect.`,
  noStoreCopy: (short: { free: string; needed: string } | null, computer: string) =>
    `This update changed Centralu's data on ${computer} without keeping a copy first: ${short ? `the disk has ${short.free === short.needed ? 'just under ' : ''}${short.free} free, and the copy is made only when ${short.needed} is free (twice the size of the data)` : 'the copy could not be written'}. The change cannot be undone, and there is no copy to go back to. Centralu works as usual.`,
} as const

export function hash16(parts: readonly string[]): string {
  return createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 16)
}

export const BODY_CHARS = 19_000

export function checkedBody(text: string): string {
  const refusal = bodyRefusal(text)
  if (refusal) throw new MailRefused(refusal)
  return text
}

export const bodyRefusal = (text: string): Extract<Refusal, { why: 'too_long' }> | null =>
  text.length > BODY_CHARS ? { why: 'too_long', limit: BODY_CHARS } : null

const CHOICES = { min: 2, max: 6, chars: 80 }

export function checkedChoices(choices: readonly string[] | undefined): string[] | null {
  if (!choices?.length) return null
  const words = choices.map((c) => c.trim())
  const fit = choices.length >= CHOICES.min && choices.length <= CHOICES.max && new Set(words).size === words.length
  if (!fit || choices.some((c, i) => words[i] === '' || c.length > CHOICES.chars || /[\r\n\u2028\u2029]/.test(c))) throw new MailRefused({ why: 'bad_choices' })
  return [...choices]
}

export function kindRefusal(kind: 'answer' | 'ask' | 'note', a: { text?: string | undefined; choice?: number | undefined; choices?: readonly string[] | undefined }): Refusal | null {
  if (a.choices?.length && kind !== 'ask') return { why: 'choices_need_ask' }
  if (a.choice !== undefined && kind !== 'answer') return { why: 'choice_needs_answer' }
  if (!a.text?.trim() && a.choice === undefined) return { why: 'no_text' }
  return null
}

export function choiceAt(ask: MailRow | undefined, n = 0): { n: number; text: string } | undefined {
  const text = ask?.choices?.[n - 1]
  return text === undefined ? undefined : { n, text }
}

export function pickedChoice(ask: MailRow | undefined, mailId: string, choice: number | undefined): { n: number; text: string } | undefined {
  if (choice === undefined) return undefined
  if (!ask?.choices) throw new MailRefused({ why: 'no_choices', mailId: ask?.id ?? mailId })
  const picked = choiceAt(ask, choice)
  if (!picked) throw new MailRefused({ why: 'choice_needed', mailId: ask.id, choices: ask.choices, given: choice })
  return picked
}
