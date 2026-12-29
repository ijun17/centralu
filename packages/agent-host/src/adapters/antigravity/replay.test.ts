import { afterEach, describe, expect, it } from 'vitest'
import { toolCallLine } from '@cc/protocol'
import { memoryOs } from '../../os/memory.js'
import { callOrder, of, recordingAt, replaySpawner, temporaryFolder } from '../frames/replay.test-helpers.js'
import { drive, scenariosFor } from '../frames/scenarios.test-helpers.js'
import { AntigravityAdapter, antigravityProfile } from './index.js'

const folders: { remove(): void }[] = []
afterEach(() => {
  for (const f of folders.splice(0)) f.remove()
})

const recording = (name: string) => recordingAt(new URL(`./recordings/antigravity-1.6.5/${name}.jsonl`, import.meta.url))

function world(name: string) {
  const os = memoryOs({ as: 'posix' })
  os.programs.add('/home/person/.local/bin/agy', ({ stdout }) => void stdout.write('1.6.5\n'))
  const folder = temporaryFolder('agy-replay-')
  folders.push(folder)
  const { spawn, state, peers } = replaySpawner(recording(name))
  const profile = antigravityProfile({ os, dataDir: folder.path, reportsFolder: `${folder.path}/Centralu/reports` })
  return { adapter: new AntigravityAdapter(profile, spawn), state, peers }
}

async function replay(name: string) {
  const { adapter, state, peers } = world(name)
  const scenario = scenariosFor('antigravity').find((s) => s.name === name)!
  const events = await drive(adapter, scenario, name === 'history' ? '<cwd>' : '/work', 'agy-replay', 20_000, () => {}, { tool: 'antigravity', seed: () => {}, session: { centraluBridge: { url: 'ws://127.0.0.1:0', token: 'replay' } }, replay: state })
  return { events, state, peers }
}

const rows = (events: Awaited<ReturnType<typeof replay>>['events']) => {
  const results = new Map(of(events, 'tool_result').map((r) => [r.callId, r.ok]))
  return of(events, 'tool_call').map((c) => [toolCallLine(c.summary), results.get(c.callId)])
}

describe('Antigravity 1.6.5, replayed', () => {
  it.each(['permissions', 'tool-error', 'interrupt-tool', 'mcp-other', 'load', 'history', 'question-form', 'centralu-mail', 'centralu-miniapp', 'centralu-agents'])('%s: the adapter says what it said when it was recorded, and every call ends', async (name) => {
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
      ['Edit', 'File notes.txt'],
      ['Read', expect.stringContaining('secret.txt')],
    ])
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

  it('a call to a server of the person is no command', async () => {
    const { events } = await replay('mcp-other')
    expect(of(events, 'tool_call').map((c) => [c.summary.tool, c.summary.title])).toEqual([['MCP Tool shot', 'MCP Tool shot']])
    expect(of(events, 'tool_result').map((r) => [r.ok, r.output])).toEqual([[true, 'a red kite']])
  })

  it('question-form: two questions on one card, answered by option, by several and in own words', async () => {
    const { events, peers } = await replay('question-form')
    expect(peers[0]!.lines[0]).toMatchObject({ method: 'initialize', params: { clientCapabilities: { terminal: false, elicitation: { form: {} } } } })
    expect(of(events, 'question_request').map((q) => q.questions)).toEqual([
      [
        { question: 'Which fruit?', header: '', multiSelect: false, options: ['Apple', 'Pear'].map((label) => ({ label, description: '' })) },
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

  it('signed-out: a start is refused with how to sign in', async () => {
    const started = world('signed-out').adapter.createSession({ sessionId: 's', cwd: '/work' }, () => {})
    await expect(started).rejects.toMatchObject({ code: 'not_logged_in', message: expect.stringContaining('agy login') })
  })
})
