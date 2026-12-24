import { describe, expect, it } from 'vitest'
import type { NormalizedEvent, SubagentStep } from '@cc/protocol'
import type { ClaudeMessage } from './json.js'
import { ClaudeStreamNormalizer } from './normalize.js'
import { recordedMessages, recordedThinking, recordedWhere } from './recorded.test-helpers.js'
import { sdk } from './sdk-message.test-helpers.js'

const { thoughts, notes } = recordedThinking('progress-note')
const wholes = recordedWhere('progress-note', (m) => m.type === 'assistant')
const texts = (all: readonly { text: string }[]) => all.map((t) => t.text)

function read(messages: readonly ClaudeMessage[]): (NormalizedEvent | SubagentStep)[] {
  const stream = new ClaudeStreamNormalizer('s1')
  return messages.flatMap((m) => stream.push(m)).map((e) => (e.type === 'subagent_event' ? e.step : e))
}

const words = (events: readonly (NormalizedEvent | SubagentStep)[], type: 'message_delta' | 'reasoning_delta') =>
  events.flatMap((e) => (e.type === type && e.text ? [e.text] : []))

describe("Claude's progress notes, each a thinking block right after another in one response (#3113)", () => {
  it('the recording holds both kinds', () => {
    expect(thoughts.length).toBeGreaterThan(0)
    expect(notes.length).toBeGreaterThan(0)
  })

  it('are messages, and the first block a thought, when the blocks arrive whole', () => {
    const events = read(wholes)
    expect(words(events, 'message_delta')).toEqual(expect.arrayContaining(texts(notes)))
    expect(words(events, 'reasoning_delta')).toEqual(texts(thoughts))
  })

  it("are messages in a subagent's steps, with the main agent's own response arriving in between", () => {
    const helper = wholes.map((m) => sdk({ ...m, parent_tool_use_id: 'agent-1' }))
    const main = recordedMessages('thinking').flatMap((m) => (m.type === 'assistant' ? [sdk({ ...m, message: { ...m.message, id: `main-${m.message.id}` } })] : []))
    const steps = read(helper.flatMap((m) => [m, ...main]))
    expect(words(steps, 'message_delta')).toEqual(expect.arrayContaining(texts(notes)))
    expect(words(steps, 'reasoning_delta').filter((t) => texts(thoughts).includes(t))).toEqual(texts(thoughts))
  })

  it('a thought after an encrypted one, or in the next response, stays a thought', () => {
    const [first] = thoughts
    const thought = wholes.find((m) => m.type === 'assistant' && m.message.id === first!.id)!
    const encrypted = sdk({ ...thought, message: { id: first!.id, content: [{ type: 'redacted_thinking', data: 'x' }] } })
    const next = sdk({ ...thought, message: { id: 'another', content: [{ type: 'thinking', thinking: first!.text }] } })
    const events = read([thought, encrypted, thought, next])
    expect(words(events, 'reasoning_delta')).toEqual([first!.text, first!.text, first!.text])
    expect(words(events, 'message_delta')).toEqual([])
  })

  it('the pieces of a response that opens with thinking are a thought, right after a response that ended with one', () => {
    const opening = wholes.find((m) => m.type === 'assistant' && m.message.id === thoughts[0]!.id)!
    const earlier = sdk({ ...opening, message: { id: 'earlier', content: [{ type: 'thinking', thinking: 'Before.' }] } })
    const events = read([earlier, ...recordedMessages('thinking')])
    expect(words(events, 'reasoning_delta').join('')).toBe(['Before.', ...texts(recordedThinking('thinking').thoughts)].join(''))
  })
})
