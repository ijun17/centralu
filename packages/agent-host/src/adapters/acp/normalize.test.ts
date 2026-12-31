import { describe, expect, it } from 'vitest'
import { AcpNormalizer, pathsOf } from './normalize.js'
import { ToolCallFields, type SessionUpdate } from './wire.js'

const frame = (u: Record<string, unknown>) => u as unknown as SessionUpdate

describe('a call’s result', () => {
  it('reads the exit code the call reported before its end, though its last update carries none (#1562 review)', () => {
    const n = new AcpNormalizer('s')
    n.update(frame({ sessionUpdate: 'tool_call', toolCallId: 'c', title: 'Run', kind: 'execute', status: 'pending', rawInput: { command: 'false' } }))
    n.update(frame({ sessionUpdate: 'tool_call_update', toolCallId: 'c', status: 'in_progress', rawOutput: { exitCode: 1, stdout: '', stderr: 'no' } }))
    const end = n.update(frame({ sessionUpdate: 'tool_call_update', toolCallId: 'c', status: 'completed' }))
    expect(end).toEqual([expect.objectContaining({ type: 'tool_result', callId: 'c', ok: false })])
  })
})

describe('a call that ended', () => {
  it('still names the files an edit gave only in its diff, and lets the diff go', () => {
    const n = new AcpNormalizer('s')
    n.update(frame({ sessionUpdate: 'tool_call', toolCallId: 'e', kind: 'edit', status: 'completed', content: [{ type: 'diff', path: '/p/a.ts', oldText: 'a', newText: 'b' }] }))
    const kept = n.call(ToolCallFields.parse({ toolCallId: 'e' }))
    expect(pathsOf(kept)).toEqual(['/p/a.ts'])
    expect(kept.content).toBeUndefined()
  })

  it('keeps what it was asked to do until the turn ends, not what it gave back', () => {
    const n = new AcpNormalizer('s')
    n.update(frame({ sessionUpdate: 'tool_call', toolCallId: 'c', title: 'Run', kind: 'execute', status: 'pending', rawInput: { command: 'ls' } }))
    n.update(frame({ sessionUpdate: 'tool_call_update', toolCallId: 'c', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'a.ts' } }], rawOutput: { output: 'a.ts' } }))
    expect(n.call(ToolCallFields.parse({ toolCallId: 'c' }))).toEqual({ toolCallId: 'c', title: 'Run', kind: 'execute', status: 'completed', rawInput: { command: 'ls' }, locations: [] })
    n.endTurn()
    expect(n.call(ToolCallFields.parse({ toolCallId: 'c' }))).toEqual({ toolCallId: 'c' })
  })
})

describe('a report on a call after its turn', () => {
  const late = (fields: Record<string, unknown>) => {
    const n = new AcpNormalizer('s')
    const told = [
      ...n.update(frame({ sessionUpdate: 'tool_call', toolCallId: 'c', title: 'Run', kind: 'execute', status: 'pending', rawInput: { command: 'ls' } })),
      ...n.endTurn(),
      ...n.update(frame({ sessionUpdate: 'tool_call_update', toolCallId: 'c', title: 'Run', kind: 'execute', rawInput: { command: 'ls' }, ...fields })),
    ]
    return told.filter((e) => e.type === 'tool_call' || e.type === 'tool_result' || e.type === 'tool_output_delta')
  }
  const content = [{ type: 'content', content: { type: 'text', text: 'a.ts' } }]

  it.each([['completed', true], ['failed', false]])('that says %s gives the call’s card its result, and draws no second card (#3459)', (status, ok) => {
    expect(late({ status, content })).toEqual([
      expect.objectContaining({ type: 'tool_call', callId: 'c' }),
      expect.objectContaining({ type: 'tool_result', callId: 'c', ok, output: 'a.ts' }),
    ])
  })

  it('that says it still runs draws nothing', () => {
    expect(late({ status: 'in_progress', content })).toEqual([expect.objectContaining({ type: 'tool_call', callId: 'c' })])
  })
})

const LEAKED: Array<[string, string]> = [
  ['msg-1', 'The user wants me to remember a code word, run a command, then say done. Simple.</th'],
  ['msg-1', 'ink>'],
  ['msg-2', '</think>'],
  ['msg-2', '\n\nCode word noted. Done.'],
  ['msg-3', '</think>heron'],
]

describe('a message’s text', () => {
  const said = (n: AcpNormalizer, chunks: Array<[string, string]>) =>
    chunks.flatMap(([messageId, text]) => n.update(frame({ sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text } }))).concat(n.endTurn())
  const text = (events: ReturnType<AcpNormalizer['endTurn']>, id: string) => events.filter((e) => e.type === 'message_delta' && e.messageId === id).map((e) => (e.type === 'message_delta' ? e.text : '')).join('')

  it('drops the `</think>` a model leaves where it put its reasoning in the reply, a tag split over chunks too', () => {
    const events = said(new AcpNormalizer('s'), LEAKED)
    expect(text(events, 'msg-1')).toBe('The user wants me to remember a code word, run a command, then say done. Simple.')
    expect(text(events, 'msg-2')).toBe('Code word noted. Done.')
    expect(text(events, 'msg-3')).toBe('heron')
  })

  it('gets no made-up id when the agent names none, so no two pass for one message (#3065), and its held text is not lost', () => {
    const n = new AcpNormalizer('s')
    const turn = () => [...n.update(frame({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'done <' } })), ...n.endTurn()]
    const said = (text: string) => ({ type: 'message_delta', sessionId: 's', role: 'assistant', text, messageId: undefined })
    expect([...turn(), ...turn()]).toEqual([said('done '), said('<'), said('done '), said('<')])
  })

  it('keeps a tag the reply opened, a later one, and a text that only looked like the start of one', () => {
    const events = said(new AcpNormalizer('s'), [
      ['a', 'Write <think>x</think> to mark it.'],
      ['b', '</think>Use </think> to close.'],
      ['c', 'a </t'],
      ['c', 'able>'],
      ['d', 'ends with <'],
    ])
    expect(text(events, 'a')).toBe('Write <think>x</think> to mark it.')
    expect(text(events, 'b')).toBe('Use </think> to close.')
    expect(text(events, 'c')).toBe('a </table>')
    expect(text(events, 'd')).toBe('ends with <')
  })

  it('says a message’s held text before the next message’s (second review of PR 3)', () => {
    const events = said(new AcpNormalizer('s'), [['a', 'x </th'], ['b', 'next']])
    expect(events.map((e) => (e.type === 'message_delta' ? `${e.messageId}:${e.text}` : e.type))).toEqual(['a:x ', 'a:</th', 'b:next'])
  })
})

describe('the title of a call', () => {
  const titled = (u: Record<string, unknown>) => {
    const [row] = new AcpNormalizer('s').update(frame({ sessionUpdate: 'tool_call', toolCallId: 'c', status: 'in_progress', ...u }))
    return row?.type === 'tool_call' ? [row.summary.title, row.summary.paths] : null
  }
  const long = `/w/${'deep/'.repeat(60)}a.txt`

  it.each(['read', 'edit', 'delete', 'move'])('of kind %s is its files, each whole, so that the window finds and links them (#3499)', (kind) => {
    expect(titled({ kind, title: 'patch', rawInput: { x: 1 }, locations: [{ path: '/w/b.txt' }, { path: long }] })).toEqual([`/w/b.txt, ${long}`, ['/w/b.txt', long]])
  })

  it('of a command is the command whole, all its lines; a title of the agent of several lines says that it is cut', () => {
    const command = 'python - <<EOF\nprint(1)\nEOF'
    expect(titled({ kind: 'execute', title: 'Run', rawInput: { command } })).toEqual([command, []])
    expect(titled({ kind: 'execute', title: command })).toEqual(['python - <<EOF …', []])
  })

  it("of a search is what it looks for, not the folder its place names; a call that holds neither keeps the agent's own", () => {
    expect(titled({ kind: 'search', title: 'grep', rawInput: { pattern: 'plover', path: 'src' }, locations: [{ path: '/w/src' }] })).toEqual(['plover', ['/w/src']])
    expect(titled({ kind: 'edit', title: 'write', rawInput: { x: 1 } })).toEqual(['write', []])
    expect(titled({ kind: 'search', title: 'Find it', rawInput: { pattern: ['a'] } })).toEqual(['Find it', []])
    expect(titled({ kind: 'fetch', title: 'Get a page', rawInput: { url: 'https://example.com' }, locations: [{ path: '/w/page.html' }] })).toEqual(['Get a page', ['/w/page.html']])
  })
})

describe('files an edit marks', () => {
  const edit = (n: AcpNormalizer) =>
    n.update(frame({ sessionUpdate: 'tool_call', toolCallId: 'e', title: 'Edit a.txt', kind: 'edit', status: 'pending', rawInput: { path: '/w/a.txt' }, locations: [{ path: '/w/a.txt' }] }))

  it('marks them when the edit ends ok, not when it is announced (#843, as Claude and Codex)', () => {
    const n = new AcpNormalizer('s')
    expect(edit(n).map((e) => e.type)).toEqual(['tool_call'])
    const end = n.update(frame({ sessionUpdate: 'tool_call_update', toolCallId: 'e', status: 'completed' }))
    expect(end.map((e) => e.type)).toEqual(['tool_result', 'files_touched'])
    expect(end[1]).toMatchObject({ paths: ['/w/a.txt'] })
  })

  it('marks nothing for an edit the person refused', () => {
    const n = new AcpNormalizer('s')
    const start = edit(n)
    n.refuse('e')
    const end = [...start, ...n.update(frame({ sessionUpdate: 'tool_call_update', toolCallId: 'e', status: 'completed' }))]
    expect(end.map((e) => e.type)).toEqual(['tool_call', 'tool_result'])
  })

  it('marks nothing for an edit that failed', () => {
    const n = new AcpNormalizer('s')
    const end = [...edit(n), ...n.update(frame({ sessionUpdate: 'tool_call_update', toolCallId: 'e', status: 'failed' }))]
    expect(end.map((e) => e.type)).toEqual(['tool_call', 'tool_result'])
  })
})
