import { afterEach, describe, expect, it, vi } from 'vitest'
import type { NormalizedEvent } from '@cc/protocol'
import { memoryOs } from '../../os/memory.js'
import { realOs } from '../../os/real.js'
import { callLine, callOrder, of, recordingAt, replaySpawner, temporaryFolder } from '../frames/replay.test-helpers.js'
import { drive, scenariosFor } from '../frames/scenarios.test-helpers.js'
import { AntigravityAdapter, antigravityProfile } from './index.js'

const folders: { remove(): void }[] = []
afterEach(() => {
  for (const f of folders.splice(0)) f.remove()
})

const disk = realOs()
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg==', 'base64')

const recording = (name: string) => recordingAt(new URL(`./recordings/antigravity-1.6.5/${name}.jsonl`, import.meta.url))

function world(name: string, recorded = recording(name)) {
  const os = memoryOs({ as: 'posix' })
  os.programs.add('/home/person/.local/bin/agy', ({ stdout }) => void stdout.write('1.6.5\n'))
  const folder = temporaryFolder('agy-replay-')
  folders.push(folder)
  const { spawn, state, peers } = replaySpawner(recorded)
  const profile = antigravityProfile({ os: { ...os, paths: { ...os.paths, fromFileUrl: disk.paths.fromFileUrl } }, dataDir: folder.path, reportsFolder: `${folder.path}/Centralu/reports` })
  return { adapter: new AntigravityAdapter(profile, spawn), state, peers }
}

async function replay(name: string, recorded = recording(name)) {
  const { adapter, state, peers } = world(name, recorded)
  const scenario = scenariosFor('antigravity').find((s) => s.name === name)!
  const events = await drive(adapter, scenario, name === 'history' ? '<cwd>' : '/work', 'agy-replay', 20_000, () => {}, { tool: 'antigravity', seed: () => {}, session: { centraluBridge: { url: 'ws://127.0.0.1:0', token: 'replay' } }, replay: state })
  return { events, state, peers }
}

const rows = (events: Awaited<ReturnType<typeof replay>>['events']) => {
  const results = new Map(of(events, 'tool_result').map((r) => [r.callId, r.ok]))
  return of(events, 'tool_call').map((c) => [callLine(c.summary), results.get(c.callId)])
}

describe('Antigravity 1.6.5, replayed', () => {
  it.each(['permissions', 'tool-error', 'interrupt-tool', 'mcp-other', 'message-refused', 'messages-at-rest', 'message-takes-over', 'message-takes-over-stopped', 'message-stopped', 'subagents', 'subagent-one', 'subagent-stopped', 'load', 'history', 'question-form', 'centralu-mail', 'centralu-miniapp', 'centralu-agents'])('%s: the adapter says what it said when it was recorded, and every call ends', async (name) => {
    const { events, state } = await replay(name)
    expect(state.problems).toEqual([])
    expect(state.left()).toBe(0)
    expect(callOrder(events)).toEqual([])
    expect(of(events, 'approval_request')).toEqual([])
    expect(of(events, 'error')).toEqual([])
  })

  it('permissions: a command, an edit and a read outside the folder, each one card with its own name', async () => {
    const { events } = await replay('permissions')
    expect(of(events, 'tool_call').map((c) => [c.summary.tool, c.summary.title])).toEqual([
      ['Bash', 'echo hello-from-shell'],
      ['Edit', '<cwd>/notes.txt'],
      ['Read', '<cwd>-outside/secret.txt'],
    ])
    expect(of(events, 'tool_call').map((c) => c.summary.paths)).toEqual([[], ['<cwd>/notes.txt'], ['<cwd>-outside/secret.txt']])
    expect(of(events, 'tool_call').map((c) => c.input)).toMatchObject([{ command: 'echo hello-from-shell' }, { file_path: expect.stringContaining('notes.txt'), content: 'edited\n' }, { file_path: expect.stringContaining('secret.txt') }])
    expect(rows(events).map(([, ok]) => ok)).toEqual([true, true, true])
    expect(of(events, 'context_update').at(-1)).toMatchObject({ exactness: 'exact' })
    expect(of(events, 'agent_version').map((e) => e.version)).toEqual(['1.6.5'])
  })

  it('a command that ended with an exit code, a file that is not there and a stopped command did not succeed', async () => {
    expect(rows((await replay('tool-error')).events).map(([, ok]) => ok)).toEqual([false, false])
    const stopped = await replay('interrupt-tool')
    expect(rows(stopped.events).map(([, ok]) => ok)).toEqual([false])
    expect(of(stopped.events, 'turn_complete')).toHaveLength(1)
  })

  it('a call to a server of the person is no command, and its picture is shown from where the agent keeps it', async () => {
    const folder = temporaryFolder('agy-picture-')
    folders.push(folder)
    const recorded = recording('mcp-other')
    const text = JSON.stringify(recorded.frames).replaceAll('file://<tmp>', disk.paths.toFileUrl(folder.path).href)
    const kept = disk.paths.fromFileUrl(/offloaded to (file:[^\]]+)\]/.exec(text)![1]!)
    disk.files.mkdirSync(disk.paths.path.dirname(kept), { recursive: true })
    disk.files.writeFileSync(kept, PNG)
    const { events } = await replay('mcp-other', { ...recorded, frames: JSON.parse(text) })
    expect(of(events, 'tool_call').map((c) => [c.summary.tool, c.summary.title])).toEqual([['MCP Tool shot', 'MCP Tool shot']])
    expect(of(events, 'tool_result').map((r) => [r.ok, r.output])).toEqual([[true, expect.stringContaining('a red kite')]])
    await vi.waitFor(() => expect(of(events, 'message_image')).toEqual([expect.objectContaining({ mime: 'image/png', data: PNG.toString('base64'), path: kept })]))
  })

  const told = (events: Awaited<ReturnType<typeof replay>>['events']) =>
    events.flatMap((e) => (e.type === 'message_delta' ? [e.text] : e.type === 'turn_complete' ? ['end'] : e.type === 'state_change' ? [e.reason ?? e.state] : []))

  it('message-takes-over: a message sent while a command runs is answered in that turn, which counts the tokens of both prompts', async () => {
    const { events } = await replay('message-takes-over')
    expect(told(events)).toEqual(['working', 'joined', 'end', 'working', 'ok', 'end'])
    expect(of(events, 'usage_update').map((e) => e.tokens.inputTokens)).toEqual([5_000, 10_000, 15_000])
  })

  it('messages-at-rest: the second of two is given once the model speaks in the turn of the first, as the agent swaps some it gets at once', async () => {
    const recorded = recording('messages-at-rest')
    const speaks = recorded.frames.findIndex((f) => JSON.stringify(f.msg).includes('agent_message_chunk'))
    for (const [frames, given] of [[recorded.frames.slice(0, speaks), ['Say one.']], [recorded.frames, ['Say one.', 'Say two.']]] as const) {
      const { adapter, state, peers } = world('messages-at-rest', { ...recorded, frames: [...frames] })
      const session = await adapter.createSession({ sessionId: 'agy-replay', cwd: '/work', projectTrusted: true }, () => {})
      session.send('Say one.')
      session.send('Say two.')
      await vi.waitFor(() => expect(state.waitingFor()).toBe(frames === recorded.frames ? 'outgoing session/close' : 'nothing more'))
      await new Promise(setImmediate)
      expect(peers[0]!.lines.filter((l) => l.method === 'session/prompt').map((l) => /Say \w+\./.exec(JSON.stringify(l))?.[0])).toEqual(given)
      await session.dispose()
    }
  })

  it('message-refused: a message the agent refuses while it asks for permission is sent again after the turn', async () => {
    const { events, peers } = await replay('message-refused')
    expect(told(events)).toEqual(['working', 'done', 'end', 'working', 'joined', 'end'])
    expect(peers[0]!.lines.filter((l) => l.method === 'session/prompt')).toHaveLength(3)
  })

  it.each(['message-takes-over-stopped', 'message-stopped'])('%s: a Stop right after a message ends the turn once, and the next message is a turn of its own', async (name) => {
    expect(told((await replay(name)).events)).toEqual(['working', 'interrupted', 'working', 'ok', 'end'])
  })

  const stepsOf = (events: Awaited<ReturnType<typeof replay>>['events']) => {
    const calls = of(events, 'tool_call').map((e) => e.callId)
    return of(events, 'subagent_event').map((e) => [calls.indexOf(e.parentCallId), e.step.type === 'tool_call' ? e.step.summary.title : e.step.type === 'tool_result' ? e.step.ok : ''])
  }

  it("subagent-one: a sub-agent's commands are under its call, also when it is spoken to again", async () => {
    const { events } = await replay('subagent-one')
    expect(of(events, 'tool_call').map((e) => `${e.summary.tool} ${e.summary.title}`)).toEqual(['Agent a command', 'Run send_message Run send_message'])
    expect(stepsOf(events)).toEqual([[0, 'node -e "console.log(1)"'], [0, true], [0, 'node -e "console.log(2)"'], [0, true]])
  })

  it('subagents: the commands of two started at once stay in the conversation, as nothing says whose they are', async () => {
    const { events } = await replay('subagents')
    expect(stepsOf(events)).toEqual([])
    expect(of(events, 'tool_call').map((e) => e.summary.tool)).toEqual(['Agent', 'Agent', 'Bash', 'Bash'])
  })

  it("subagent-stopped: the agent ends the sub-agent's command", async () => {
    const { events } = await replay('subagent-stopped')
    expect(stepsOf(events)).toEqual([[0, 'node -e "setTimeout(() => console.log(1), 20000)"'], [0, false]])
  })

  it('question-form: two questions on one card, answered by option, by several and in own words', async () => {
    const { events, peers } = await replay('question-form')
    expect(peers[0]!.lines[0]).toMatchObject({ method: 'initialize', params: { clientCapabilities: { terminal: false, elicitation: { form: {} } } } })
    expect(of(events, 'question_request').map((q) => q.questions)).toEqual([
      [
        { question: 'The agent has 2 questions.\nWhich fruit?', header: '', multiSelect: false, options: ['Apple', 'Pear'].map((label) => ({ label, description: '' })) },
        { question: 'Which toppings?', header: '', multiSelect: true, options: ['Nuts', 'Honey', 'Cream'].map((label) => ({ label, description: '' })) },
      ],
    ])
  })

  it("Centralu's own tools are named to the model from the start, and their calls are Centralu's rows", async () => {
    const mail = await replay('centralu-mail')
    expect(rows(mail.events)).toEqual([['Mail', true], ['Sent mail: use LICENSE', true]])
    const created = recording('centralu-mail').frames.find((f) => f.dir === 'out' && f.msg?.method === 'session/new')?.msg?.params
    expect(created).toMatchObject({ _meta: { antigravity: { eagerMcpServers: ['centralu'], systemPrompt: { append: expect.stringContaining('You are running inside Centralu') } } } })
    const apps = await replay('centralu-miniapp')
    expect(of(apps.events, 'tool_call').map((c) => c.summary.centralu?.app ?? c.summary.centralu?.tool)).toEqual(['mail', 'sessions', 'weather', 'weather'])
  })

  const QUOTA = 'You have exhausted your quota on this model.'
  const CREDITS = 'Your AI credits balance is too low to continue.'
  const limited = async (from: string, to: string) => {
    const recorded = recording('usage-limit')
    const { events, state } = await replay('usage-limit', { ...recorded, frames: JSON.parse(JSON.stringify(recorded.frames).replace(JSON.stringify(from).slice(1, -1), JSON.stringify(to).slice(1, -1))) })
    expect(state.problems).toEqual([])
    return { texts: of(events, 'message_delta').map((e) => e.text), errors: of(events, 'error').map((e) => e.error), ends: of(events, 'turn_complete').length }
  }

  it('usage-limit: a turn that ends on one of the two sentences the program has for it stopped at a limit, as in the other agents (#2480)', async () => {
    const at = (words: string, data: object) => ({ texts: [], errors: [{ code: 'internal', message: `Antigravity: ${words}`, retryable: true, data }], ends: 0 })
    expect(await limited(QUOTA, QUOTA)).toEqual(at(QUOTA, { reason: 'usage_limit' }))
    expect(await limited(QUOTA, CREDITS)).toEqual(at(CREDITS, { reason: 'usage_limit', credits: true }))
  })

  it.each([
    ['another sentence', `\n⚠ ${QUOTA}\n`, '\n⚠ The server is on fire.\n'],
    ['the sentence without its frame', `\n⚠ ${QUOTA}\n`, QUOTA],
    ['the sentence within more words', `\n⚠ ${QUOTA}\n`, `It says:\n⚠ ${QUOTA}\n`],
  ])('usage-limit: %s is a reply', async (_, from, to) => {
    expect(await limited(from, to)).toEqual({ texts: [to], errors: [], ends: 1 })
  })

  it('usage-limit: the sentence is a reply when more follows it; a title is no more', async () => {
    const recorded = recording('usage-limit')
    const said = recorded.frames.findIndex((f) => JSON.stringify(f).includes('exhausted your quota'))
    const after = JSON.parse(JSON.stringify(recorded.frames[said]).replace(/"text":"[^"]*"/, '"text":"Going on."'))
    const then = (next: unknown) => replay('usage-limit', { ...recorded, frames: [...recorded.frames.slice(0, said + 1), next as (typeof recorded.frames)[number], ...recorded.frames.slice(said + 1)] })
    for (const [next, text] of [[after, 'Going on.'], [JSON.parse(JSON.stringify(after).replace('msg-1', 'msg-2')), 'Going on.'], [recorded.frames[said], `\n⚠ ${QUOTA}\n`]]) {
      const { events } = await then(next)
      expect(of(events, 'message_delta').map((e) => e.text).join('')).toBe(`\n⚠ ${QUOTA}\n${text}`)
      expect([of(events, 'error'), of(events, 'turn_complete').length]).toEqual([[], 1])
    }
    const title = JSON.parse(JSON.stringify(after).replace(/"update":\{.*\}(?=\}\})/, '"update":{"sessionUpdate":"session_info_update","title":"A title"}'))
    const { events } = await then(title)
    expect([of(events, 'session_title').length, of(events, 'error').map((e) => e.error.data)]).toEqual([1, [{ reason: 'usage_limit' }]])
  })

  it.each(['end_turn', 'cancelled'])('usage-limit: a turn the person stopped is no limit to go on from, whatever the agent ends it with (%s)', async (reason) => {
    const recorded = recording('usage-limit')
    const { frames } = recorded
    const events: NormalizedEvent[] = []
    const cancel = { t: 0, dir: 'out', msg: { jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: 'ses-1' } } } as (typeof frames)[number]
    const said = frames.findIndex((f) => JSON.stringify(f).includes('exhausted your quota'))
    const stopped = world('usage-limit', { ...recorded, frames: JSON.parse(JSON.stringify([...frames.slice(0, said), cancel, ...frames.slice(said)]).replace('end_turn', reason)) })
    const session = await stopped.adapter.createSession({ sessionId: 's', cwd: '/work', projectTrusted: true }, (e) => events.push(e))
    session.send('Reply with exactly: ok')
    await vi.waitFor(() => expect(stopped.state.waitingFor()).toBe('outgoing session/cancel'))
    session.interrupt()
    await vi.waitFor(() => expect(stopped.state.waitingFor()).toBe('outgoing session/close'))
    await session.dispose()
    expect(of(events, 'error')).toEqual([])
    expect(of(events, 'message_delta').map((e) => e.text)).toEqual([`\n⚠ ${QUOTA}\n`])
  })

  it('signed-out: a start is refused with how to sign in', async () => {
    const started = world('signed-out').adapter.createSession({ sessionId: 's', cwd: '/work' }, () => {})
    await expect(started).rejects.toMatchObject({ code: 'not_logged_in', message: expect.stringContaining('agy login') })
  })
})
