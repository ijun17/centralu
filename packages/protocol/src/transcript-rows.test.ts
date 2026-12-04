import { describe, expect, it } from 'vitest'
import { NormalizedEvent } from './events.js'
import {
  continuesStreamRow,
  endsStreamRow,
  keepsSubagentStep,
  recordedRowKind,
  setsAsideStreamRow,
  streamRowKind,
  subagentStepRow,
} from './transcript-rows.js'

const delta = (text: string, messageId?: string): NormalizedEvent => ({
  type: 'message_delta',
  sessionId: 's',
  role: 'assistant',
  text,
  ...(messageId ? { messageId } : {}),
})

describe('transcript rows', () => {
  it('a chunk grows the open row of its kind unless it names another message (#77, #212)', () => {
    const open = { kind: 'text' as const, payload: delta('a', 'm1') }
    expect(continuesStreamRow(open, delta('b', 'm1'))).toBe(true)
    expect(continuesStreamRow(open, delta('b'))).toBe(true)
    expect(continuesStreamRow(open, delta('b', 'm2'))).toBe(false)
    expect(continuesStreamRow({ kind: 'text', payload: delta('a') }, delta('b', 'm2'))).toBe(true)
    expect(continuesStreamRow({ kind: 'reasoning', payload: {} }, delta('b'))).toBe(false)
    expect(continuesStreamRow(undefined, delta('b'))).toBe(false)
  })

  it('a tool\'s row sets aside a message that names itself, which only a chunk naming it grows again (#2657)', () => {
    const call: NormalizedEvent = { type: 'tool_call', sessionId: 's', callId: 'c', summary: { tool: 'Read', title: 'Read', paths: [] } }
    const result: NormalizedEvent = { type: 'tool_result', sessionId: 's', callId: 'c', ok: true, summary: 'ok' }
    const notice: NormalizedEvent = { type: 'notice', sessionId: 's', level: 'info', text: 'n' }
    const named = { kind: 'text' as const, payload: delta('a', 'm1') }
    expect(setsAsideStreamRow(named, call)).toBe(true)
    expect(setsAsideStreamRow(named, result)).toBe(true)
    expect(setsAsideStreamRow(named, notice)).toBe(false)
    expect(setsAsideStreamRow({ kind: 'text', payload: delta('a') }, call)).toBe(false)
    const aside = { ...named, aside: true }
    expect(continuesStreamRow(aside, delta('b', 'm1'))).toBe(true)
    expect(continuesStreamRow(aside, delta('b'))).toBe(false)
    expect(continuesStreamRow(aside, delta('b', 'm2'))).toBe(false)
    const thinking = { kind: 'reasoning' as const, payload: { messageId: 'm1' }, aside: true }
    expect(continuesStreamRow(thinking, { type: 'reasoning_delta', sessionId: 's', text: 'x', messageId: 'm1' })).toBe(true)
    expect(continuesStreamRow(thinking, { type: 'reasoning_delta', sessionId: 's', text: 'x' })).toBe(false)
  })

  it('a reasoning chunk with no text is not a recorded chunk (#58)', () => {
    expect(streamRowKind({ type: 'reasoning_delta', sessionId: 's', estTokens: 10 })).toBeNull()
    expect(streamRowKind({ type: 'reasoning_delta', sessionId: 's', text: 'x' })).toBe('reasoning')
  })

  it('an error is a marker row and ends the open message (#107)', () => {
    const error: NormalizedEvent = {
      type: 'error',
      sessionId: 's',
      error: { code: 'internal', message: 'x', retryable: false },
    }
    expect(recordedRowKind(error)).toBe('marker')
    expect(endsStreamRow(error)).toBe(true)
    expect(endsStreamRow({ type: 'state_change', sessionId: 's', state: 'working' })).toBe(false)
    expect(endsStreamRow({ type: 'turn_complete', sessionId: 's' })).toBe(true)
    // An agent's image is a row of its own between the text around it
    expect(endsStreamRow({ type: 'message_image', sessionId: 's', mime: 'image/png', data: '' })).toBe(true)
    // …and its event keeps the row's number through the wire schema, which drops a key it does not know
    expect(
      NormalizedEvent.parse({ type: 'message_image', sessionId: 's', mime: 'image/png', data: '', seq: 7 }),
    ).toMatchObject({ seq: 7 })
  })

  it('a subagent step keeps its kind and role, and a chunk with no text is dropped (#222)', () => {
    expect(subagentStepRow({ type: 'message_delta', sessionId: 's', role: 'assistant', text: 'x' })).toEqual({
      kind: 'text',
      role: 'assistant',
    })
    expect(keepsSubagentStep({ type: 'message_delta', sessionId: 's', role: 'assistant', text: '' })).toBe(
      false,
    )
  })
})
