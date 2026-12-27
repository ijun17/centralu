import { beforeEach, describe, expect, it } from 'vitest'
import type { NormalizedEvent, StoredMessage } from '@cc/protocol'
import { MockPlatform } from '@cc/platform/mock'
import { useStore } from './store.js'
import { notedAside, withHeardAside } from './heardAside.js'
import type { ChatItem } from './transcript.js'
import { resetStore, sessionInfo } from './store.test-helpers.js'

beforeEach(resetStore)

const S = 'aside'
const s = () => useStore.getState()
const piece = (text: string, storedTextLength?: number): NormalizedEvent => ({ type: 'message_delta', sessionId: S, seq: 4, role: 'assistant', messageId: 'm1', text, storedTextLength })
const row = (text: string): ChatItem => ({ kind: 'assistant', seq: 70, storedSeq: 4, text, messageId: 'm1' })
const stored = (seq: number, text: string, role: StoredMessage['role'] = 'user'): StoredMessage => ({ sessionId: S, seq, role, kind: 'text', payload: { text, messageId: 'm1' }, ts: seq })

describe('pieces of a reply whose row is not on hand', () => {
  const aside = (...pieces: NormalizedEvent[]) => pieces.reduce((held, e) => notedAside(held, S, e), { heardAside: {} })

  it('complete the row a page brings, under the key of that row, and only once', () => {
    const state = { ...s(), ...aside(piece('two ', 8), piece('three ', 14)) }
    const drawn = withHeardAside(state, S, [row('one ')])
    expect(drawn.chat[S]).toMatchObject([{ seq: 70, text: 'one two three ' }])
    expect(drawn.heardAside).toEqual({})
  })

  it('leave the row its key when all of its text was heard', () => {
    const state = { ...s(), ...aside(piece('one ', 4), piece('two ', 8)) }
    expect(withHeardAside(state, S, [row('one ')]).chat[S]).toMatchObject([{ seq: 70, text: 'one two ' }])
  })

  it('are kept only while the row is not on hand', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set(S, sessionInfo(S))
    await s().attach(mock)
    s().dispatchEvent(piece('one ', 4))
    s().dispatchEvent(piece('two ', 8))
    expect(s().chat[S]).toMatchObject([{ text: 'one two ' }])
    expect(s().heardAside).toEqual({})
  })

  it('wait while a page brings other rows', () => {
    const state = { ...s(), ...aside(piece('two ', 8)) }
    const drawn = withHeardAside(state, S, [{ ...row('other'), storedSeq: 3 }])
    expect(drawn.chat[S]).toMatchObject([{ text: 'other' }])
    expect(drawn.heardAside).toBe(state.heardAside)
  })

  it('leave a page that holds more, or that ends before what was heard, as it is', () => {
    const state = { ...s(), ...aside(piece('two ', 8)) }
    expect(withHeardAside(state, S, [row('one two three ')]).chat[S]).toMatchObject([{ seq: 70, text: 'one two three ' }])
    expect(withHeardAside(state, S, [row('on')]).chat[S]).toMatchObject([{ seq: 70, text: 'on' }])
  })

  it('are not kept from a host that sends no length', () => {
    expect(aside(piece('two '))).toEqual({ heardAside: {} })
  })

  it('complete a row trimmed off the top that is read back while they arrive', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set(S, sessionInfo(S))
    mock.heldMessages.set(S, [stored(3, 'ask'), stored(4, 'one ', 'assistant')])
    await s().attach(mock)
    useStore.setState({ chat: { [S]: [{ kind: 'user', seq: 90, storedSeq: 5, text: 'later' }] }, held: { [S]: [{ from: 5, to: 5 }] }, history: { [S]: { loading: false } } })
    const load = mock.messages.load
    mock.messages.load = async (q) => {
      const rows = await load(q)
      s().dispatchEvent(piece('two ', 8))
      return rows
    }
    await s().loadOlder(S)
    expect(s().chat[S]!.flatMap((it) => ('text' in it ? [it.text] : []))).toEqual(['ask', 'one two ', 'later'])
  })
})
