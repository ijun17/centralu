import { describe, expect, it } from 'vitest'
import type { ChatItem } from '../../../store/store.js'
import { withoutSentCalls } from './sentCalls.js'

const call = (seq: number, result: string | undefined, tool = 'mcp__centralu__mail'): ChatItem => ({ kind: 'tool', seq, tool, title: 'FYI', ...(result === undefined ? {} : { result, ok: true }) })
const line = (seq: number, messageId: string, sent: boolean): ChatItem => ({
  kind: 'mark',
  seq,
  mark: 'notice',
  text: '',
  notice: { head: '', from: 'Centralu', body: 'Sent a mail', mail: true, delivered: [{ messageId }], ...(sent ? { sent } : {}) },
})
const seqs = (chat: ChatItem[]) => withoutSentCalls(chat).map((i) => i.seq)

describe('the call that sent a mail shown as a bubble (#2985)', () => {
  it.each([
    ['a send', 'Sent to Parser (s1) as hub-1.m_01AB. You are woken when it answers.'],
    ['a note', 'Sent to Parser (s1) as hub-1.m_01AB, a note. It needs no answer.'],
    ['an ask in reply', 'Asked Parser (s1) as hub-1.m_01AB. You are woken when it answers.'],
    ['an answer', 'Answered hub-1.m_00ZZ "Which branch?" from Parser (s1) as hub-1.m_01AB: it no longer waits on you.'],
  ])('%s leaves the conversation, on this computer and on a linked one', (_what, result) => {
    expect(seqs([call(1, result), line(2, 'hub-1.m_01AB', true)])).toEqual([2])
    expect(seqs([call(1, result), line(2, 'box.hub-1.m_01AB', true)])).toEqual([2])
  })

  it('stays with no bubble for its mail: a line of mail received, another mail, a call still running, a refusal, another tool', () => {
    const result = 'Sent to Parser (s1) as hub-1.m_01AB, a note.'
    expect(seqs([call(1, result), line(2, 'hub-1.m_01AB', false)])).toEqual([1, 2])
    expect(seqs([call(1, result), line(2, 'hub-1.m_09XY', true)])).toEqual([1, 2])
    expect(seqs([call(1, undefined), line(2, 'hub-1.m_01AB', true)])).toEqual([1, 2])
    expect(seqs([call(1, 'Not sent: no session is called Parsr.'), line(2, 'hub-1.m_01AB', true)])).toEqual([1, 2])
    expect(seqs([call(1, result, 'Bash'), line(2, 'hub-1.m_01AB', true)])).toEqual([1, 2])
  })

  it('leaves a conversation with nothing to drop as it is', () => {
    const chat = [call(1, 'Sent to Parser (s1) as hub-1.m_01AB.')]
    expect(withoutSentCalls(chat)).toBe(chat)
  })
})
