import { describe, expect, it } from 'vitest'
import type { NormalizedEvent } from '@cc/protocol/client'
import { framedOutput } from './framedOutput.js'
import { LIVE_OUTPUT_CHARS } from '../transcript.js'

function setUp() {
  const seen: NormalizedEvent[] = []
  const frames: (() => void)[] = []
  const send = framedOutput((e) => void seen.push(e), (run) => void frames.push(run))
  const frame = () => frames.splice(0).forEach((run) => run())
  return { seen, send, frame }
}

const delta = (callId: string, text: string): NormalizedEvent => ({ type: 'tool_output_delta', sessionId: 's', callId, text })

describe('a running tool’s output reaches the conversation once a frame', () => {
  it('joins the pieces of one call that arrive within a frame into one', () => {
    const { seen, send, frame } = setUp()
    for (let i = 0; i < 50; i++) send(delta('c1', `line ${i}\n`))
    send(delta('c2', 'other\n'))
    expect(seen).toEqual([])
    frame()
    expect(seen).toHaveLength(2)
    expect(seen[0]).toMatchObject({ callId: 'c1', text: Array.from({ length: 50 }, (_, i) => `line ${i}\n`).join('') })
    expect(seen[1]).toMatchObject({ callId: 'c2', text: 'other\n' })
  })

  it('holds no more of a call than the conversation keeps, however much it prints between two frames', () => {
    const { seen, send, frame } = setUp()
    for (let i = 0; i < 10_000; i++) send(delta('c1', 'x'.repeat(100)))
    frame()
    expect((seen[0] as { text: string }).text).toHaveLength(LIVE_OUTPUT_CHARS)
  })

  it('lets any other event pass at once, after the output held before it, so the order stays', () => {
    const { seen, send, frame } = setUp()
    send(delta('c1', 'a\n'))
    send({ type: 'tool_result', sessionId: 's', callId: 'c1', ok: true, summary: 'a' })
    expect(seen.map((e) => e.type)).toEqual(['tool_output_delta', 'tool_result'])
    frame()
    expect(seen).toHaveLength(2)
  })
})
