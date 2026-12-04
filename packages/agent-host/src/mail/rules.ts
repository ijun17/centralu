import { createHash } from 'node:crypto'
import { oneLineText } from '@cc/protocol'
import { asObj } from '../json-value.js'
import { rpcError, type RpcError } from '../rpc-error.js'
import { call } from '../tools/answer.js'

/**
 * The rules of the mailbox that need no store (docs/plans/mailbox.md §3.2, §3.3, §9.4): who may send which kind, who may
 * move a thread's state, how big a post may be. `MailService` asks them; they are here so each is read and tested alone.
 */

/** What a sender is, from its address */
export type SenderClass = 'session' | 'app' | 'person' | 'centralu'

/** Why a call was refused, for the caller to act on (the message says it in words) */
const REFUSALS = [
  'bad_address',
  'not_local',
  'not_found',
  'not_participant',
  'thread_done',
  'kind_not_allowed',
  'field_not_allowed',
  'not_allowed',
  'empty',
  'too_long',
  'too_many_blockers',
  'blockers_stand',
  'no_blocker',
  'bad_follows',
  'no_mailbox',
  'rate_limited',
  'bad_value',
  'policy',
  // mail without threads (docs/plans/mailbox.md §15, S9)
  'gone',
  'ambiguous',
  'unknown',
  'elsewhere',
  'unknown_message',
  'own_message',
  'recipients',
  'not_yours',
  'repeat',
  'ask_rate',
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

/** A body's longest, by sender: 16,000 characters from a session or the person, 4,000 from an app, as `notify` (§3.2) */
export function bodyLimit(sender: SenderClass): number {
  return sender === 'app' ? 4_000 : 16_000
}

/** The words of a `too_long` refusal, as the mailbox says them (`MessageService` and a mail to a parent on a hub, #2067) */
export function tooLongText(sender: SenderClass): string {
  return `a body from ${sender === 'app' ? 'an app' : 'this sender'} is at most ${bodyLimit(sender)} characters`
}

// ── Mail without threads (docs/plans/mailbox.md §1, §8.2, §15; M2). The constants of the design are here and nowhere else ──

export const MINUTE_MS = 60_000
export const HOUR_MS = 60 * MINUTE_MS
/** The dedupe key of a notice sent at most once a clock hour: `key` and the hour `now` falls in (the warnings and refusals, §7.5) */
export const hourlyKey = (key: string, now: number): string => `${key}:${Math.floor(now / HOUR_MS) * HOUR_MS}`
export const READ_CHAIN = 9
/**
 * Mail-started turns an hour, with no word from the person, past which Centralu writes the person one warning (#2014): between one pair of sessions,
 * and across the host. Mail is never held or deferred for them
 */
export const WARN_PAIR_TURNS_PER_HOUR = 20
export const WARN_HOST_TURNS_PER_HOUR = 60

/** The words of the refusals mail itself raises (§15, S9 and S15), without the `Refused (<reason>): ` the tool puts in front. A session is named by its shown id (`MailReach.shownId`) */
export const REFUSAL_TEXT = {
  answered: (id: string) => `${id} is answered already: a question is answered once. Write to say more.`,
  unknown_message: (id: string) => `there is no message ${id} you can read; check the id with ${call('mail', 'read')}.`,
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
