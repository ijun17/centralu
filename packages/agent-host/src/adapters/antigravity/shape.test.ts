import { describe, expect, it } from 'vitest'
import type { CreateSessionOpts } from '../contract.js'
import { SHARED_PROMPT } from '../contract/system-prompt.js'
import { ChildSessions } from '../acp/children.js'
import { AcpNormalizer } from '../acp/normalize.js'
import { SessionUpdate, ToolCallFields } from '../acp/wire.js'
import { readToolCall } from '../acp/profile.js'
import { realOs } from '../../os/real.js'
import { recordingAt } from '../frames/replay.test-helpers.js'
import { fakeCentraluTools } from '../frames/fakes.test-helpers.js'
import { antigravityProfile } from './index.js'
import { agyMcpCall, agyPictures, agyQuestions, readAgyCall } from './shape.js'

const FAILED = {
  sessionUpdate: 'tool_call_update',
  toolCallId: 'c1',
  name: 'run_command',
  status: 'completed',
  kind: 'execute',
  title: 'echo out; exit 3',
  rawInput: { CommandLine: 'echo out; exit 3', WaitMsBeforeAsync: 3000, toolSummary: 'x' },
  rawOutput: { output: 'Command exited with code 3.\n\nCommand output:\nout\r\n', exit_code: 3 },
  content: [{ type: 'content', content: { type: 'text', text: 'Command exited with code 3.\n\nCommand output:\nout\r\n' } }],
}

const results = (frame: object) => {
  const update = SessionUpdate.parse(frame)
  if (update.sessionUpdate !== 'tool_call_update') throw new Error('not a call')
  return new AcpNormalizer('s').update({ ...readToolCall({ readCall: readAgyCall }, update), sessionUpdate: 'tool_call_update' }).flatMap((e) => (e.type === 'tool_result' ? [e.ok] : []))
}

describe("the agent's calls", () => {
  it('a command that ended with an exit code did not succeed, though the agent calls it completed', () => {
    expect(results(FAILED)).toEqual([false])
    expect(results({ ...FAILED, rawOutput: { ...FAILED.rawOutput, exit_code: 0 } })).toEqual([true])
  })

  it("a call to Centralu's own tool is known by its name, one to another server by its input, and no other call is one", () => {
    const call = (name: string, rawInput: object = {}): ToolCallFields => ToolCallFields.parse({ toolCallId: 'c', name, rawInput })
    expect(agyMcpCall(call('mcp_centralu_mail', { action: 'find' }))).toEqual({ server: 'centralu', tool: 'mail', args: { action: 'find' } })
    expect(agyMcpCall(call('call_mcp_tool', { ServerName: 'pic', ToolName: 'shot', Arguments: { a: 1 } }))).toEqual({ server: 'pic', tool: 'shot', args: { a: 1 } })
    for (const other of ['mcp_other_mail', 'run_command']) expect(agyMcpCall(call(other)), other).toBeNull()
  })
})

describe("a sub-agent's steps", () => {
  const shape = antigravityProfile().shape!
  const recorded = recordingAt(new URL('./recordings/antigravity-1.6.5/subagents.jsonl', import.meta.url)).frames.flatMap((f) => {
    const update = SessionUpdate.safeParse((f.msg?.params as { update?: unknown } | undefined)?.update).data
    return update?.sessionUpdate === 'tool_call' || update?.sessionUpdate === 'tool_call_update' ? [update] : []
  })
  const parents = (children: ChildSessions, updates: typeof recorded) =>
    updates.map((u) => {
      const call = readToolCall(shape, u)
      const steps = children.step(call, u.sessionUpdate)
      if (!steps) children.called(call, u.sessionUpdate === 'tool_call')
      return steps?.flatMap((e) => (e.type === 'subagent_event' ? [e.parentCallId] : [])) ?? null
    })
  const [launch, launched] = recorded.filter((u) => u.toolCallId === 'call-1')
  const later = { toolCallId: 'call-later' }

  it('of one whose first step could not be placed stay in the conversation, while one new call is open (a changed copy of the recording)', () => {
    const children = new ChildSessions('s', shape)
    expect(new Set(parents(children, recorded))).toEqual(new Set([null]))
    children.turnOver()
    const step = recorded.find((u) => u.toolCallId.startsWith('ses-'))!
    const again = { ...step, toolCallId: step.toolCallId.replace(/:.*/, ':again') }
    const fresh = { ...step, toolCallId: 'ses-9:first' }
    expect(parents(children, [{ ...launch!, ...later }, { ...launched!, ...later }, again, fresh, again])).toEqual([null, null, null, ['call-later'], null])
  })

  it('are not placed under a call of an earlier turn whose sub-agent showed none', () => {
    const children = new ChildSessions('s', shape)
    const step = recorded.find((u) => u.toolCallId.startsWith('ses-'))!
    parents(children, [launch!, launched!])
    children.turnOver()
    expect(parents(children, [{ ...launch!, ...later }, step])).toEqual([null, ['call-later']])
  })

  it('that are open as the turn ends are closed with it', () => {
    const children = new ChildSessions('s', shape)
    parents(children, [launch!, recorded.find((u) => u.toolCallId.startsWith('ses-'))!])
    expect(children.turnOver()).toMatchObject([{ type: 'subagent_event', parentCallId: 'call-1', step: { type: 'tool_result', ok: false } }])
    expect(children.turnOver()).toEqual([])
  })
})

describe('the pictures the agent keeps of a tool', () => {
  const said = (text: string) => agyPictures(ToolCallFields.parse({ toolCallId: 'c', content: [{ type: 'content', content: { type: 'text', text } }] }), realOs().paths)
  const drive = process.platform === 'win32' ? '/C:' : ''
  const kept = (path: string) => `[Resource offloaded to file://${path}/.system_generated/steps/4/media_0.png]`

  it('are those files alone, each once, whatever else a tool writes', () => {
    expect(said(`two\n${kept(`${drive}/a%20b`)}\n${kept(`${drive}/c`).replace('media_0', 'media_1')}`)).toEqual([expect.stringMatching(/a b.*media_0\.png$/), expect.stringMatching(/media_1\.png$/)])
    for (const other of ['a red kite', kept('//server/share'), kept('server/share'), kept('/a%2Fb'), `see ${kept(`${drive}/a`)}`, `[Resource offloaded to file://${drive}/home/p/photo.png]`]) expect(said(other), other).toEqual([])
  })
})

const ASKED = {
  sessionId: 'ses',
  toolCallId: 'call-1',
  mode: 'form',
  requestedSchema: {
    type: 'object',
    properties: {
      q1: { type: 'string', title: 'Which fruit?', oneOf: [{ const: '1', title: 'Apple' }, { const: '2', title: 'Pear' }] },
      q1_other: { type: 'string', title: 'Other' },
      q2: { type: 'array', title: 'Which toppings?', items: { anyOf: [{ const: '1', title: 'Nuts' }, { const: '2', title: 'Honey' }] } },
      q2_other: { type: 'string', title: 'Other' },
    },
  },
}

describe("the agent's questions", () => {
  const reply = (fruit: string[], toppings: string[]) =>
    agyQuestions('elicitation/create', ASKED)?.reply([
      { question: 'Which fruit?', answers: fruit },
      { question: 'Which toppings?', answers: toppings },
    ])

  it('are answered by the number of each option, and own words in the field beside it', () => {
    expect(reply(['Pear'], ['Nuts', 'Honey'])).toEqual({ action: 'accept', content: { q1: '2', q2: ['1', '2'] } })
    expect(reply(['a kiwi'], ['Honey', 'salt'])).toEqual({ action: 'accept', content: { q1_other: 'a kiwi', q2: ['2'], q2_other: 'salt' } })
  })

  it('are cancelled when nobody answers', () => {
    expect(agyQuestions('elicitation/create', ASKED)?.reply(null)).toEqual({ action: 'cancel' })
  })

  it('are no form without a choice, and no other request', () => {
    expect(agyQuestions('elicitation/create', { ...ASKED, requestedSchema: { properties: { name: { type: 'string', title: 'Name' } } } })).toBeNull()
    expect(agyQuestions('session/request_permission', ASKED)).toBeNull()
  })
})

describe('what the agent is told at the start', () => {
  const told = (opts: Partial<CreateSessionOpts>) => antigravityProfile().shape?.sessionMeta?.({ sessionId: 's', cwd: '/work', ...opts })
  const tools = { centraluTools: fakeCentraluTools(), centraluBridge: { url: 'ws://127.0.0.1:0', token: 'tok' } }

  it("is Centralu's prompt and its server's name with Centralu's tools, a role alone without them, and nothing with neither", () => {
    expect(told({ ...tools, systemPromptAppend: 'You review.' })).toEqual({ antigravity: { systemPrompt: { append: `${SHARED_PROMPT}\n\nYou review.` }, eagerMcpServers: ['centralu'] } })
    expect(told({ systemPromptAppend: 'You review.' })).toEqual({ antigravity: { systemPrompt: { append: 'You review.' } } })
    expect(told({})).toBeUndefined()
  })
})
