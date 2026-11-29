import { describe, expect, it } from 'vitest'
import { readAgyCall } from '../antigravity/shape.js'
import { UPDATE_NOTE_HEAD } from '../input-receipts.js'
import { recordingAt } from '../frames/replay.test-helpers.js'
import type { HistoryMessage } from '../contract.js'
import { ReplayedHistory } from './history.js'
import { readUpdate, SessionUpdate } from './wire.js'

/**
 * The one mapper from a `session/load` replay to the lines an import stores (#2479), for Cursor, OpenCode and Antigravity alike:
 * against the replays the recordings hold, and against hand-written frames for what no recording has.
 */

const ACP = (path: string) => new URL(`./recordings/${path}`, import.meta.url)
const AGY = (path: string) => new URL(`../antigravity/recordings/${path}`, import.meta.url)

/** The updates a recording's `session/load` replayed, in order */
function replayed(url: URL): SessionUpdate[] {
  const frames = recordingAt(url).frames
  const at = frames.findIndex((f) => f.dir === 'out' && f.msg?.method === 'session/load')
  const loadId = frames[at]!.msg!.id
  const out: SessionUpdate[] = []
  for (const f of frames.slice(at + 1)) {
    if (f.dir === 'in' && f.msg?.id === loadId && f.msg?.method === undefined) break
    const read = f.dir === 'in' && f.msg?.method === 'session/update' ? readUpdate(f.msg.params) : null
    if (read && 'update' in read) out.push(read.update)
  }
  return out
}

/** `updates` read as the wire reads a frame, then mapped */
function read(updates: readonly unknown[], limit = 200, shape?: ConstructorParameters<typeof ReplayedHistory>[1]): HistoryMessage[] {
  const history = new ReplayedHistory('Tool', shape)
  for (const u of updates) history.add(SessionUpdate.parse(u))
  return history.read(limit)
}

const words = (lines: readonly HistoryMessage[]) => lines.map((l) => (l.role === 'system' ? `${l.event.type}${l.event.type === 'tool_result' ? `:${l.event.ok}` : ''}` : `${l.role}: ${l.text}`))
const user = (text: string, messageId?: string) => ({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text }, ...(messageId ? { messageId } : {}) })
const agent = (text: string) => ({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })

describe('a conversation read back from its load replay', () => {
  it("Cursor's: the person's line and the answer, its thinking left out", () => {
    expect(words(read(replayed(ACP('cursor-agent-2026.10.22/resume.jsonl'))))).toEqual(['user: Remember the code word: pelican. Reply with exactly: noted', 'assistant: noted'])
  })

  it("leaves out the block Centralu led the first prompt with, keeping the person's words after it", () => {
    const block = '<cc>\nThe builder role.\n</cc>'
    expect(words(read([user(block, 'm1'), user('fix the build', 'm1'), agent('done')]))).toEqual(['user: fix the build', 'assistant: done'])
    // The person's own tag, never closed, is their words
    expect(words(read([user('add <cc> to the mail form', 'm2')]))).toEqual(['user: add <cc> to the mail form'])
  })

  it("OpenCode's: the person's line and the answer", () => {
    expect(words(read(replayed(ACP('opencode-1.19.4/resume.jsonl'))))).toEqual(['user: Remember the code word: pelican. Reply with exactly: noted', 'assistant: noted'])
  })

  it("the history recordings' (Cursor and OpenCode): the line of a new process's load is the one the session sent", () => {
    for (const path of ['cursor-agent-2026.10.22/history.jsonl', 'opencode-1.19.4/history.jsonl']) {
      expect(words(read(replayed(ACP(path)))), path).toEqual(['user: Reply with exactly: noted', 'assistant: noted'])
    }
  })

  it("Antigravity's: each call a card with its result, read with its own call fields, between the person's line and the answer", () => {
    const lines = read(replayed(AGY('antigravity-1.5.2/load.jsonl')), 200, { readCall: readAgyCall })
    expect(words(lines)).toEqual(['user: Run the shell command `echo hello-from-shell`. Then say done.', 'tool_call', 'tool_result:true', 'assistant: done'])
    const call = lines[1]
    // Its command is in a string of JSON of its own: read as the session reads it, the card names the command
    expect(call?.role === 'system' && call.event.type === 'tool_call' ? call.event.summary : null).toMatchObject({ tool: 'Bash', title: 'echo hello-from-shell' })
    expect(call?.role === 'system' && call.event.type === 'tool_call' ? call.event.input : null).toMatchObject({ command: 'echo hello-from-shell' })
  })

  it("Antigravity 1.4.3's: four calls, each ended once, and the commands of the replay are not part of it", () => {
    const lines = words(read(replayed(AGY('antigravity-1.4.3/load.jsonl')), 200, { readCall: readAgyCall }))
    expect(lines[0]).toMatch(/^user: Do these three steps in order/)
    expect(lines.slice(1, -1)).toEqual(Array.from({ length: 4 }, () => ['tool_call', 'tool_result:true']).flat())
    expect(lines.at(-1)).toMatch(/^assistant: ### Step 1/)
  })
})

describe('the lines a replay makes', () => {
  it("joins a line's chunks, and ends the agent's line where a call comes", () => {
    const lines = read([
      user('Hello '),
      user('there'),
      agent('Let me '),
      agent('look.'),
      { sessionUpdate: 'tool_call', toolCallId: 'c1', title: 'ls', kind: 'execute', status: 'completed', rawInput: { command: 'ls' } },
      agent('Done.'),
    ])
    expect(words(lines)).toEqual(['user: Hello there', 'assistant: Let me look.', 'tool_call', 'tool_result:true', 'assistant: Done.'])
  })

  it('starts a new line of the person at a new message id, and keeps one line across chunks of the same id', () => {
    expect(words(read([user('one', 'm1'), user(' more', 'm1'), user('two', 'm2')]))).toEqual(['user: one more', 'user: two'])
  })

  it('ends a call the record never ended as failed, at the next line of the person and at the end, so no card spins', () => {
    const open = (id: string) => ({ sessionUpdate: 'tool_call', toolCallId: id, title: 'run', kind: 'execute', status: 'in_progress', rawInput: { command: 'sleep 9' } })
    const lines = read([user('first'), open('c1'), user('second'), open('c2')])
    expect(words(lines)).toEqual(['user: first', 'tool_call', 'tool_result:false', 'user: second', 'tool_call', 'tool_result:false'])
    const result = lines[2]
    expect(result?.role === 'system' && result.event.type === 'tool_result' ? result.event.summary : null).toMatch(/no end of this call/)
  })

  it('a call ended in the record is not ended twice', () => {
    const lines = read([
      user('go'),
      { sessionUpdate: 'tool_call', toolCallId: 'c1', title: 'run', kind: 'execute', status: 'in_progress', rawInput: { command: 'echo x' } },
      { sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'completed', rawOutput: { output: 'x' } },
      user('next'),
    ])
    expect(words(lines)).toEqual(['user: go', 'tool_call', 'tool_result:true', 'user: next'])
  })

  it("strips the blocks a machine put in the person's line, and drops a line left empty", () => {
    expect(words(read([user('<system-reminder>be brief</system-reminder>Hi'), agent('Hello'), user('<system-reminder>only this</system-reminder>')]))).toEqual(['user: Hi', 'assistant: Hello'])
  })

  it("marks Centralu's own Continue note as Centralu's, and nothing else", () => {
    const lines = read([user(`${UPDATE_NOTE_HEAD}. Go on with the turn.`), agent('ok'), user('mine')])
    expect(lines[0]).toMatchObject({ role: 'user', sent: true })
    expect(lines[2]).toEqual({ role: 'user', text: 'mine' })
  })

  it("keeps the agent's text without the `</think>` a model leaves in it, as live", () => {
    expect(words(read([user('q'), agent('Thinking.</think> The answer')]))).toEqual(['user: q', 'assistant: Thinking.The answer'])
  })

  it('leaves out thinking, plans and the commands the replay says', () => {
    const lines = read([
      user('q'),
      { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'hmm' } },
      { sessionUpdate: 'plan', entries: [{ content: 'step', status: 'pending' }] },
      { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'x' }] },
      agent('a'),
    ])
    expect(words(lines)).toEqual(['user: q', 'assistant: a'])
  })

  it('keeps the newest lines up to the limit, a compaction counted as one', () => {
    const lines = read(
      [user('1'), agent('a'), user('2'), { sessionUpdate: 'compaction_update', compactionId: 'k', status: 'completed' }, agent('b'), user('3'), agent('c')],
      4,
    )
    expect(words(lines)).toEqual(['compaction', 'assistant: b', 'user: 3', 'assistant: c'])
  })
})
