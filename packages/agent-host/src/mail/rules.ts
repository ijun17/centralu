import { createHash } from 'node:crypto'
import { oneLineText } from '@cc/protocol'
import { asObj } from '../kernel/json-value.js'
import { rpcError, type RpcError } from '../kernel/rpc-error.js'
import type { MailRow } from '../dev-services/store/mailbox.js'
import { MailRefused, type Refusal } from './port.js'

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

export const MINUTE_MS = 60_000
export const HOUR_MS = 60 * MINUTE_MS
/** The dedupe key of a notice sent at most once a clock hour: `key` and the hour `now` falls in (the warnings and refusals, §7.5) */
export const hourlyKey = (key: string, now: number): string => `${key}:${Math.floor(now / HOUR_MS) * HOUR_MS}`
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

/** The first line of a text on one line, cut at `max`: how a message or a call is quoted in a notice, a card or a record */
export function firstLineOf(text: string, max = Infinity): string {
  return oneLineText(text.split(/\r\n|[\n\r]/)[0] ?? '', max)
}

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

/** The choice a reply picks from what its mail offers: a number from the list, or 0 (none of them) with words of its own */
export function pickedChoice(target: MailRow, choice: number | undefined, text: string | undefined): { n: number; text: string } | undefined {
  if (!target.choices) {
    if (choice !== undefined) throw new MailRefused({ why: 'no_choices', mailId: target.id })
    return undefined
  }
  if (choice === undefined || !Number.isInteger(choice) || choice < 0 || choice > target.choices.length) throw new MailRefused({ why: 'choice_needed', mailId: target.id, choices: target.choices, ...(choice !== undefined ? { given: choice } : {}) })
  if (choice === 0) {
    if (!text?.trim()) throw new MailRefused({ why: 'choice_zero_text' })
    return { n: 0, text: 'None of these' }
  }
  return { n: choice, text: target.choices[choice - 1] ?? '' }
}
