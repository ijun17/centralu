import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import type { ToolName } from '@cc/protocol'
import { AcpAdapter } from '../adapters/acp/adapter.js'
import type { AcpProfile } from '../adapters/acp/profile.js'
import { antigravityProfile } from '../adapters/antigravity/index.js'
import { ClaudeAdapter } from '../adapters/claude/index.js'
import { CodexAdapter } from '../adapters/codex/index.js'
import type { AgentAdapter, CreateSessionOpts, EventSink, SessionHandle } from '../adapters/contract.js'
import { alive, goneWithin, killLeftovers, ownCli } from '../adapters/fake-agent-cli.test-helpers.js'
import { grokProfile } from '../adapters/grok/index.js'
import { spawnLocalAgent, type LocalAgentProcess, type LocalSpawnSpec } from '../adapters/local-process.js'
import { openCodeProfile } from '../adapters/opencode/index.js'
import { Store } from '../dev-services/store.js'
import { KILL_GRACE_MS } from '../os/kill-tree.js'
import { realOs } from '../os/real.js'
import { parentOf } from '../process.test-helpers.js'
import { testHost } from '../test-host.js'
import { SLOW, quietFor } from '../../../../tooling/test-timing.js'
import { trustedProject } from './trusted-project.test-helpers.js'

vi.setConfig({ testTimeout: 30_000 * SLOW })
const os = realOs()
const GONE_MS = 8_000 * SLOW

const PROGRAM = [
  "const { spawn } = require('node:child_process')",
  'const say = (o) => process.stdout.write(JSON.stringify(o) + "\\n")',
  "const own = (command, args) => spawn(command, args, { stdio: ['pipe', 'pipe', 'ignore'], detached: process.platform !== 'win32' })",
  "const node = (script) => own(process.execPath, ['-e', script])",
  "const IDLE = 'setInterval(() => {}, 1000)'",
  'const startsAnother = () => node(`const h = require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(IDLE)}], { stdio: "ignore", detached: true }); console.log(h.pid); process.stdin.on("end", () => process.exit(0)).resume()`)',
  "const commands = () => [own('/bin/sh', ['-c', 'sleep 60 & echo $!; read done']), startsAnother()]",
  "const pidSaid = (c) => new Promise((resolve) => c.stdout.once('data', (d) => resolve(String(d).trim())))",
  'const starts = (programs, then) => Promise.all(programs.map(pidSaid)).then((said) => {',
  "  process.stderr.write([...said, ...programs.map((c) => c.pid)].join(' '))",
  '  then()',
  '})',
  "process.stdin.on('end', () => process.exit(0))",
  "require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => hears(JSON.parse(line)))",
].join('\n')

const LETS_GO = `
const running = [startsAnother(), ...commands()]
process.on('SIGUSR2', () => running.slice(1).forEach((c) => c.stdin.end()))
`

const acp = (programs: string) => `${PROGRAM}
function hears(m) {
  const answer = (result) => say({ jsonrpc: '2.0', id: m.id, result })
  if (m.method === 'initialize') answer({ protocolVersion: 1, agentCapabilities: {}, authMethods: [] })
  else if (m.method === 'session/new') starts(${programs}, () => answer({ sessionId: 'ses-1' }))
  else if (m.method === 'session/prompt') answer({ stopReason: 'end_turn' })
  else if (m.id !== undefined) answer({})
}`

const codex = (programs: string) => `${PROGRAM}
function hears(m) {
  const answer = (result) => say({ id: m.id, result })
  if (m.method === 'thread/start') starts(${programs}, () => answer({ thread: { id: 'thread-1' } }))
  else if (m.id !== undefined) answer({})
}`

const IN_BACKGROUND = "say({ type: 'system', subtype: 'background_tasks_changed', session_id, uuid: m.uuid, tasks: [{ task_id: 'b1', task_type: 'local_bash', description: 'a server' }] })"
const AT_REST = "(say({ type: 'result', subtype: 'success', is_error: false, result: 'done', session_id, uuid: m.uuid, usage: {} }), say({ type: 'system', subtype: 'session_state_changed', state: 'idle', session_id, uuid: m.uuid }))"
const ASKING = "say({ type: 'control_request', request_id: 'q1', request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', tool_use_id: 'toolu_1', input: { questions: [{ question: 'Which one?', header: 'One', multiSelect: false, options: [{ label: 'A', description: '' }, { label: 'B', description: '' }] }] } } })"
const TALKING = "setInterval(() => say({ type: 'system', subtype: 'status', status: null, session_id, uuid: m.uuid }), 1)"

const claude = (programs: string, then: string) => `${PROGRAM}
const session_id = '00000003-0000-4000-8000-000000000002'
function hears(m) {
  if (m.type === 'control_request') return say({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { commands: [], models: [], account: {} } } })
  if (m.type !== 'user') return
  say({ type: 'system', subtype: 'init', session_id, uuid: m.uuid, claude_code_version: '2.1.296', slash_commands: [] })
  starts(${programs}, () => ${then})
}`

let store: Store
const started: number[] = []
beforeEach(() => {
  store = new Store()
})
afterEach(() => {
  store.close()
  killLeftovers(started)
})

async function running(tool: ToolName, real: AgentAdapter, script: string) {
  let agent!: LocalAgentProcess
  let pids!: Promise<number[]>
  let looks!: MockInstance<LocalAgentProcess['noteTree']>
  let handle!: SessionHandle
  const spawn = (spec: LocalSpawnSpec) => {
    agent = spawnLocalAgent({ ...spec, command: os.env.execPath, args: ['-e', script], env: process.env })
    pids = new Promise((resolve) => agent.stderr!.once('data', (d) => resolve(String(d).trim().split(' ').map(Number))))
    void pids.then((all) => started.push(...all))
    looks = vi.spyOn(agent, 'noteTree')
    started.push(ownCli(agent))
    return agent
  }
  const createSession = async (opts: CreateSessionOpts, emit: EventSink) => (handle = await real.createSession({ ...opts, spawn }, emit))
  const adapter = new Proxy(real, { get: (target, key) => (key === 'createSession' ? createSession : Reflect.get(target, key, target)) })
  const mgr = testHost(store, new Map([[tool, adapter]]), () => {}, undefined, { worktreeRoot: os.env.temp })
  const project = await trustedProject(mgr, os.env.temp)
  const { id } = await mgr.starts.createSession({ projectId: project.id, cwd: os.env.temp, tool })
  return { mgr, id, handle: () => handle, agent: () => agent, looks: () => looks.mock.results, pids: () => pids }
}

class Installed extends AcpAdapter {
  constructor(readonly tool: ToolName, profile: AcpProfile, version: string) {
    super({ ...profile, launch: async () => ({ command: os.env.execPath, args: [] }), installedVersion: async () => version })
  }
}

const startsAcp = (tool: ToolName, profile: () => AcpProfile, version: string) => (programs = '[startsAnother()]', extra = '') => running(tool, new Installed(tool, profile(), version), acp(programs) + extra)
const startOpenCode = startsAcp('opencode', () => openCodeProfile({ version: async () => '2.7.0' }), '2.7.0')
const startGrok = startsAcp('grok', grokProfile, '1.0.0')
const startAntigravity = startsAcp('antigravity', antigravityProfile, '1.0.0')
const startCodex = (programs = '[startsAnother()]', extra = '') => running('codex', new CodexAdapter(), codex(programs) + extra)

async function asksClaude(then: string, programs = '[startsAnother()]', extra = '') {
  const s = await running('claude', new ClaudeAdapter({ executable: () => os.env.execPath, startGapMs: 0 }), claude(programs, then) + extra)
  await s.mgr.inputs.send(s.id, 'start the server')
  await s.pids()
  return s
}

async function claudeAtRest(programs?: string, extra?: string) {
  const s = await asksClaude(AT_REST, programs, extra)
  await vi.waitFor(() => expect(s.mgr.table.listSessions()[0]?.state).toBe('waiting_input'), 10_000 * SLOW)
  return s
}

const claudeTalking = () => asksClaude(TALKING)

async function startClaude(programs?: string, extra?: string) {
  const s = await asksClaude(IN_BACKGROUND, programs, extra)
  await vi.waitFor(() => expect(s.mgr.table.listSessions()[0]?.backgroundTasks).toHaveLength(1), 10_000 * SLOW)
  await Promise.all(s.looks().map((l) => l.value))
  return s
}

type Running = Awaited<ReturnType<typeof running>>
const ends = {
  archived: (s: Running) => s.mgr.archive.trash.trashSession(s.id),
  crashed: async (s: Running) => os.processes.signal(s.agent().pid!, 'SIGKILL'),
}

describe.skipIf(process.platform === 'win32')('the programs an agent started, once its process has ended', () => {
  it.each([
    ['OpenCode', startOpenCode],
    ['Claude Code at rest', claudeAtRest],
    ['Claude Code in the middle of a turn', claudeTalking],
  ] as const)('ends the MCP server of an archived session of %s that ran no command, though the server ignores the end of its input', async (_agent, start) => {
    const s = await start()
    const [server] = (await s.pids()) as [number]
    expect(alive(server)).toBe(true)
    await ends.archived(s)
    expect(await goneWithin(server, GONE_MS)).toBe(true)
  })

  it('ends the MCP server of a Claude Code that gets a message while it closes', async () => {
    const s = await claudeAtRest()
    const [server] = (await s.pids()) as [number]
    const closing = s.handle().dispose()
    s.handle().send('too late', { quiet: true })
    await closing
    expect(await goneWithin(server, GONE_MS)).toBe(true)
  })

  it('tells a Claude Code that is closed nothing about the question it still asks', async () => {
    const s = await asksClaude(ASKING, undefined, "process.stdin.on('data', (d) => String(d).includes('\"q1\"') && process.stderr.write('told'))")
    await vi.waitFor(() => expect(s.mgr.table.listSessions()[0]?.state).toBe('waiting_approval'), 10_000 * SLOW)
    const agent = s.agent()
    await ends.archived(s)
    expect(await goneWithin(agent.pid!, GONE_MS)).toBe(true)
    expect(agent.stderrTail()).not.toContain('told')
  })

  it('ends the background command of a Claude Code that crashed', async () => {
    const s = await startClaude()
    const [command] = (await s.pids()) as [number]
    await ends.crashed(s)
    expect(await goneWithin(command, GONE_MS)).toBe(true)
  })

  it.each([
    ['OpenCode', 'archived', startOpenCode],
    ['OpenCode', 'crashed', startOpenCode],
    ['Codex', 'archived', startCodex],
    ['Grok Build', 'archived', startGrok],
    ['Antigravity', 'archived', startAntigravity],
    ['Claude Code', 'archived', startClaude],
    ['Claude Code at rest', 'archived', claudeAtRest],
    ['Claude Code', 'crashed', startClaude],
  ] as const)('leaves alone, when %s is %s, a server a command let go of with & or in a group of its own, though a look came while the command still ran', async (_agent, end, start) => {
    const s = await start('running', LETS_GO)
    const [held, withAmpersand, inOwnGroup, , shell, command] = (await s.pids()) as [number, number, number, number, number, number]
    await s.agent().noteTree()
    os.processes.signal(s.agent().pid!, 'SIGUSR2')
    await vi.waitFor(() => expect([parentOf(withAmpersand) === shell, parentOf(inOwnGroup) === command]).toEqual([false, false]), GONE_MS)
    if (end === 'crashed') await s.agent().noteTree()
    await ends[end](s)
    expect(await goneWithin(held, GONE_MS)).toBe(true)
    await quietFor(KILL_GRACE_MS)
    expect([withAmpersand, inOwnGroup].map(alive)).toEqual([true, true])
  })
})
