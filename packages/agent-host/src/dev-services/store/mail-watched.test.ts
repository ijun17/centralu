import { describe, expect, it } from 'vitest'
import { MailDeliveryRows } from './mail-delivery.js'
import { MailMessages } from './mail-messages.js'
import { MailMoves } from './mail-moves.js'
import { MailReplies } from './mail-replies.js'
import { MUTATORS, watched } from './mail-watched.js'

describe('the watched mail store', () => {
  // A store with a repository MailStore does not name: the watch must not depend on the list of repositories
  const store = () => {
    const calls: string[] = []
    const messages = { insert: (x: number) => (calls.push(`insert ${x}`), x + 1), message: () => (calls.push('message'), 'm') }
    return { calls, store: { messages, other: { settle: () => calls.push('settle') }, transaction: <T>(fn: () => T) => fn() } }
  }

  it('tells after each mutator of every repository it holds, whatever its name, and not after a read', () => {
    const { calls, store: raw } = store()
    let told = 0
    const w = watched(raw, () => told++)
    expect(w.messages.insert(1)).toBe(2)
    expect(told).toBe(1)
    expect(w.messages.message()).toBe('m')
    expect(told).toBe(1)
    w.other.settle()
    expect(told).toBe(2)
    expect(calls).toEqual(['insert 1', 'message', 'settle'])
    // One watched repository per name, so it can be held and compared
    expect(w.messages).toBe(w.messages)
  })

  it('passes the transaction through', () => {
    const { store: raw } = store()
    expect(watched(raw, () => {}).transaction(() => 7)).toBe(7)
  })
})

/**
 * Every other method of the mail repositories: reads, and writes of no field a crossing row carries. A method that is on neither list fails
 * the test below until it is put on one, so a new writer cannot be left untold
 */
const TELLS_NOTHING = new Set([
  // Reads
  'isTargetMissing', 'answersItself', 'message', 'recipients', 'recipient', 'feedOf', 'chainOf', 'repliesTo', 'search', 'firstOf', 'pendingFor', 'unreadFor',
  'dueRecipients', 'interrupted', 'linkHeldUntold', 'undeliveredNotices', 'watchedFrom', 'awaitingAnswer', 'owedBy', 'isAnswer', 'awaitingRecipients',
  'sentToward', 'acrossRows', 'movable',
  // Writes of fields no crossing row carries: the reminder count and the told stamp
  'countReminder', 'markLinkHeldTold', 'markStopTold',
  // Written only inside a mutator (moveRows, moveRole), which tells
  'carryRelease',
])

describe("the mail repositories' methods", () => {
  it('are each a mutator that tells, or on the list of those that tell nothing', () => {
    const methods = [MailMessages, MailDeliveryRows, MailReplies, MailMoves].flatMap((c) => Object.getOwnPropertyNames(c.prototype).filter((n) => n !== 'constructor'))
    expect(methods.filter((n) => !MUTATORS.has(n) && !TELLS_NOTHING.has(n))).toEqual([])
    expect([...MUTATORS, ...TELLS_NOTHING].filter((n) => !methods.includes(n))).toEqual([])
  })
})
