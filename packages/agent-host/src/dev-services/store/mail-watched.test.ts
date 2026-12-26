import { describe, expect, it } from 'vitest'
import { MailDeliveryRows } from './mail-delivery.js'
import { MailMessages } from './mail-messages.js'
import { MailMoves } from './mail-moves.js'
import { MailReplies } from './mail-replies.js'
import { MUTATORS, watched } from './mail-watched.js'

describe('the watched mail store', () => {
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
    expect(w.messages).toBe(w.messages)
  })

  it.each([
    [0, 0],
    [false, 0],
    [[], 0],
    [1, 1],
    [true, 1],
    [['h1.m_1'], 1],
    [undefined, 1],
  ])('a mutator that returns %j tells %i times', (out, times) => {
    let told = 0
    expect(watched({ other: { settle: () => out } }, () => told++).other.settle()).toBe(out)
    expect(told).toBe(times)
  })

  it('passes the transaction through', () => {
    const { store: raw } = store()
    expect(watched(raw, () => {}).transaction(() => 7)).toBe(7)
  })
})

const TELLS_NOTHING = new Set([
  'isTargetMissing', 'answersItself', 'message', 'recipients', 'recipient', 'feedOf', 'sentTexts', 'chainOf', 'chainRowsOf', 'repliesTo', 'search', 'firstOf', 'pendingFor', 'unreadFor',
  'nextFor', 'hasMessageAfter', 'dueRecipients', 'interrupted', 'linkHeldUntold', 'undeliveredNotices', 'watchedFrom', 'awaitingAnswer', 'owedBy', 'isAnswer', 'awaitingRecipients',
  'sentToward', 'acrossRows', 'movable',
  'countReminder', 'remindOnceMore', 'markLinkHeldTold', 'markStopTold',
  'carryRelease', 'dropOld',
  'markAttempt', 'failedTry', 'takeBack', 'handledWhy', 'deleteRows', 'purgeParty', 'sweep',
])

describe("the mail repositories' methods", () => {
  it('are each a mutator that tells, or on the list of those that tell nothing', () => {
    const methods = [MailMessages, MailDeliveryRows, MailReplies, MailMoves].flatMap((c) => Object.getOwnPropertyNames(c.prototype).filter((n) => n !== 'constructor'))
    expect(methods.filter((n) => !MUTATORS.has(n) && !TELLS_NOTHING.has(n))).toEqual([])
    expect([...MUTATORS, ...TELLS_NOTHING].filter((n) => !methods.includes(n))).toEqual([])
  })
})
