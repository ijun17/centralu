import { createHash } from 'node:crypto'
import { asObj } from '../kernel/json-value.js'
import { rpcError, type RpcError } from '../kernel/rpc-error.js'
import type { MailRow } from '../dev-services/store/mailbox.js'
import { MailRefused, type Refusal } from './port.js'
import { hourFloor } from '../kernel/time-constants.js'

/**
 * The rules of the mailbox that need no store (docs/plans/mailbox.md §3.2, §3.3, §9.4): who may send which kind, who may
 * move a thread's state. `MailService` asks them; they are here so each is read and tested alone.
 */

/** Why a call was refused, for the caller to act on (the message says it in words) */
const REFUSALS = [
  'bad_address',
  'not_found',
  'not_allowed',
  'empty',
  'too_long',
  'rate_limited',
  'bad_value',
  'policy',
  // mail without threads (docs/plans/mailbox.md §15, S9)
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
  // held mail across that is going now
  'busy',
] as const
export type MailRefusal = (typeof REFUSALS)[number]

/**
 * A refusal is an error with the protocol's `refused` code and a `data.reason` word the caller can act on: the host understood
 * the call and said no, which is not a fault and not worth a retry
 */
export function refuse(reason: MailRefusal, message: string, more: Record<string, unknown> = {}): RpcError {
  return rpcError(message, 'refused', { retryable: false, data: { reason, ...more } })
}

/** A refusal another computer gave in its own word (`MailAcross`): that word when the mailbox has it, else `elsewhere`, with the other side's text */
export function refuseAcross(why: string, text: string): RpcError {
  return refuse(REFUSALS.find((r) => r === why) ?? 'elsewhere', text)
}

/** The words of a refusal: `err.data.reason`, or undefined for an error that is not one */
export function refusalReason(err: unknown): MailRefusal | undefined {
  const reason = asObj(asObj(err).data).reason
  return REFUSALS.find((r) => r === reason)
}


// ── Mail without threads (docs/plans/mailbox.md §1, §8.2, §15; M2). The constants of the design are here and nowhere else ──

/** The dedupe key of a notice sent at most once a clock hour: `key` and the hour `now` falls in (the warnings and refusals, §7.5) */
export const hourlyKey = (key: string, now: number): string => `${key}:${hourFloor(now)}`
/**
 * Mail-started turns an hour, with no word from the person, past which Centralu writes the person one warning (#2014): between one pair of sessions,
 * and across the host. Mail is never held or deferred for them
 */
export const WARN_PAIR_TURNS_PER_HOUR = 20
export const WARN_HOST_TURNS_PER_HOUR = 60

/** The words of the refusals mail itself raises (§15, S9 and S15), without the `Refused (<reason>): ` the tool puts in front. A session is named by its shown id (`MailReach.shownId`) */
export const REFUSAL_TEXT = {
  answered: (id: string) => `${id} is answered already: a question is answered once. Write to say more.`,
} as const

/** Centralu's warning to the person (#2014): what ran on, and that nothing was stopped */
export const WARNING_TEXT = {
  pair: (a: string, b: string, turns: number) =>
    `${a} and ${b} started ${turns} turns of each other by mail in the last hour, with no word from you. Their mail still goes: write to either, or stop one, if they are going round in circles.`,
  host: (turns: number) =>
    `Mail between sessions started ${turns} turns on this computer in the last hour. It still goes: look at the busy sessions if that is more than you expect.`,
  compactCycles: (session: string, cycles: number) =>
    `${session} asked to compact its conversation and went on to its next step ${cycles} times in the last hour. It keeps working: look at it if that is more than you expect.`,
  /**
   * An update changed the store past what an older build reads without the copy kept before it: the disk was `short` of the
   * room a copy is made with, or (null) the copy could not be written, which the log explains. Said plainly, since nothing
   * brings back what the change removed
   */
  // Free space just short of what the copy needs can round to the same figure: it then reads "just under"
  noStoreCopy: (short: { free: string; needed: string } | null) =>
    `This update changed Centralu's data on this computer without keeping a copy first: ${short ? `the disk has ${short.free === short.needed ? 'just under ' : ''}${short.free} free, and the copy is made only when ${short.needed} is free (twice the size of the data)` : 'the copy could not be written'}. The change cannot be undone, and there is no copy to go back to. Centralu works as usual.`,
} as const

/** The first 16 hex digits of the sha256 of the parts: the stable part of a Centralu dedupe key (§6.5) */
export function hash16(parts: readonly string[]): string {
  return createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 16)
}

/** The words a mail's body may have, counted as written (design §5.3, the body limit): the read limit (20,000) less what Centralu adds around it */
export const BODY_CHARS = 19_000

/** The body of a new mail, or the refusal: at most `BODY_CHARS` (design §5.3), on this computer and toward a linked one alike */
export function checkedBody(text: string): string {
  const refusal = bodyRefusal(text)
  if (refusal) throw new MailRefused(refusal)
  return text
}

/** What the mailbox refuses of a body (`checkedBody`), or null: also a start's task, which goes as mail, checked before a session is made for it */
export const bodyRefusal = (text: string): Extract<Refusal, { why: 'too_long' }> | null =>
  text.length > BODY_CHARS ? { why: 'too_long', limit: BODY_CHARS } : null

/** An ask's choices (owner, #2813): 2 to 6, each one line of at most 80 characters, none empty and no two the same */
const CHOICES = { min: 2, max: 6, chars: 80 }

/**
 * The choices a new ask offers, as they are kept; null for none (none given and an empty list are one). Outside the bounds the mail is refused, never cut,
 * so the reader sees the asker's words or none: one check for every path a mail is written by (`Mailbox.send`, a reply's `said`, a send to another computer)
 */
export function checkedChoices(choices: readonly string[] | undefined): string[] | null {
  if (!choices?.length) return null
  const words = choices.map((c) => c.trim())
  const fit = choices.length >= CHOICES.min && choices.length <= CHOICES.max && new Set(words).size === words.length
  if (!fit || choices.some((c, i) => words[i] === '' || c.length > CHOICES.chars || /[\r\n\u2028\u2029]/.test(c))) throw new MailRefused({ why: 'bad_choices' })
  return [...choices]
}

/** §1.4: choices go only with an ask, choice only with an answer, and every mail has words (an answer may pick a choice instead) */
export function kindRefusal(kind: 'answer' | 'ask' | 'note', a: { text?: string | undefined; choice?: number | undefined; choices?: readonly string[] | undefined }): Refusal | null {
  if (a.choices?.length && kind !== 'ask') return { why: 'choices_need_ask' }
  if (a.choice !== undefined && kind !== 'answer') return { why: 'choice_needs_answer' }
  if (!a.text?.trim() && a.choice === undefined) return { why: 'no_text' }
  return null
}

/** The choice an answer picks from what its ask offers (docs/plans/mail-kinds.md §2.2 rule 6): none, or a number from the list */
export function pickedChoice(ask: MailRow | undefined, mailId: string, choice: number | undefined): { n: number; text: string } | undefined {
  if (choice === undefined) return undefined
  if (!ask?.choices) throw new MailRefused({ why: 'no_choices', mailId: ask?.id ?? mailId })
  if (!Number.isInteger(choice) || choice < 1 || choice > ask.choices.length) throw new MailRefused({ why: 'choice_needed', mailId: ask.id, choices: ask.choices, given: choice })
  return { n: choice, text: ask.choices[choice - 1] ?? '' }
}
