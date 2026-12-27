import { describe, expect, it } from 'vitest'
import { PendingCards, adapterNotice, couldNotStop, QUEUED_AT_STOP, undeliveredNotice } from './session-kit.js'

describe('PendingCards', () => {
  it('hands a card over once', () => {
    const cards = new PendingCards<string>()
    cards.set('a', 'card a')
    expect(cards.take('a')).toBe('card a')
    expect(cards.take('a')).toBeUndefined()
    expect(cards.size).toBe(0)
  })

  it('releases the cards a match picks, the newest first so that none behind it is shown (#3340), and leaves the rest open', () => {
    const cards = new PendingCards<{ thread: string }>()
    cards.set('a', { thread: 't1' })
    cards.set('b', { thread: 't2' })
    cards.set('c', { thread: 't1' })
    const closed: string[] = []
    cards.release((id) => closed.push(id), (card) => card.thread === 't1')
    expect(closed).toEqual(['c', 'a'])
    expect(cards.ids()).toEqual(['b'])
  })

  it('removes a card before closing it, so an answer from inside the close finds nothing', () => {
    const cards = new PendingCards<string>()
    cards.set('a', 'card a')
    const seen: (string | undefined)[] = []
    cards.release((id) => seen.push(cards.take(id)))
    expect(seen).toEqual([undefined])
    expect(cards.size).toBe(0)
  })
})

describe('what an adapter says itself', () => {
  it('a notice is its own message, never the id of an earlier one', () => {
    const a = adapterNotice('s', 'one')
    const b = adapterNotice('s', 'two')
    expect(a).toMatchObject({ type: 'message_delta', role: 'assistant', text: 'one' })
    expect(a.type === 'message_delta' && a.messageId).toMatch(/^centralu-notice-\d+$/)
    expect(a.type === 'message_delta' && b.type === 'message_delta' && a.messageId !== b.messageId).toBe(true)
  })

  it('undelivered messages are a warning with the person’s words, and a Stop that did not land an error, each with a way forward', () => {
    expect(undeliveredNotice('s', 2, QUEUED_AT_STOP, ['mine'])).toEqual({ type: 'notice', sessionId: 's', level: 'warning', text: '2 message(s) were still queued when the turn stopped and were not delivered — please resend', undelivered: ['mine'] })
    expect(undeliveredNotice('s', 1, QUEUED_AT_STOP, [])).toEqual({ type: 'notice', sessionId: 's', level: 'warning', text: '1 message(s) were still queued when the turn stopped and were not delivered — please resend' })
    expect(undeliveredNotice('s', 0, QUEUED_AT_STOP, [])).toBeNull()
    expect(undeliveredNotice('s', 2, QUEUED_AT_STOP, ['\n\n@/tmp/shot.png', ''])).toMatchObject({ undelivered: ['@/tmp/shot.png'] })
    expect(undeliveredNotice('s', 1, QUEUED_AT_STOP, [''])).not.toHaveProperty('undelivered')
    expect(couldNotStop('s', new Error('gone'))).toEqual({
      type: 'error',
      sessionId: 's',
      error: { code: 'internal', message: 'Could not stop: gone', retryable: true },
    })
  })
})
