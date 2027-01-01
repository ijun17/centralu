import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import type { ToolName } from '@cc/protocol'
import { AcpAdapter } from '../adapters/acp/adapter.js'
import { ClaudeAdapter } from '../adapters/claude/index.js'
import type { AgentAdapter, CreateSessionOpts, EventSink } from '../adapters/contract.js'
import { alive, goneWithin, killLeftovers, ownCli } from '../adapters/fake-agent-cli.test-helpers.js'
import { spawnLocalAgent, type LocalAgentProcess, type LocalSpawnSpec } from '../adapters/local-process.js'
import { openCodeProfile } from '../adapters/opencode/index.js'
import { Store } from '../dev-services/store.js'
import { KILL_GRACE_MS } from '../os/kill-tree.js'
import { realOs } from '../os/real.js'
import { createRpcHandler } from '../rpc.js'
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

const opencode = (programs: string) => `${PROGRAM}
function hears(m) {
  const answer = (result) => say({ jsonrpc: '2.0', id: m.id, result })
  if (m.method === 'initialize') answer({ protocolVersion: 1, agentCapabilities: {}, authMethods: [] })
  else if (m.method === 'session/new') starts(${programs}, () => answer({ sessionId: 'ses-1' }))
  else if (m.method === 'session/prompt') answer({ stopReason: 'end_turn' })
  else if (m.id !== undefined) answer({})
}`

const claude = (programs: string) => `${PROGRAM}
const session_id = '00000003-0000-4000-8000-000000000002'
function hears(m) {
  if (m.type === 'control_request') return say({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { commands: [], models: [], account: {} } } })
  if (m.type !== 'user') return
  say({ type: 'system', subtype: 'init', session_id, uuid: m.uuid, claude_code_version: '2.1.296', slash_commands: [] })
  starts(${programs}, () => say({ type: 'system', subtype: 'background_tasks_changed', session_id, uuid: m.uuid, tasks: [{ task_id: 'b1', task_type: 'local_bash', description: 'a server' }] }))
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
  const spawn = (spec: LocalSpawnSpec) => {
    agent = spawnLocalAgent({ ...spec, command: os.env.execPath, args: ['-e', script], env: process.env })
    pids = new Promise((resolve) => agent.stderr!.once('data', (d) => resolve(String(d).trim().split(' ').map(Number))))
    void pids.then((all) => started.push(...all))
    looks = vi.spyOn(agent, 'noteTree')
    started.push(ownCli(agent))
    return agent
  }
  const createSession = (opts: CreateSessionOpts, emit: EventSink) => real.createSession({ ...opts, spawn }, emit)
  const adapter = new Proxy(real, { get: (target, key) => (key === 'createSession' ? createSession : Reflect.get(target, key, target)) })
  const adapters = new Map([[tool, adapter]])
  const mgr = testHost(store, adapters, () => {}, undefined, { worktreeRoot: os.env.temp })
  const rpc = createRpcHandler(mgr, adapters)
  const project = (await trustedProject(rpc, os.env.temp)) as { id: string }
  const { id } = (await rpc('agents.createSession', { projectId: project.id, cwd: os.env.temp, tool })) as { id: string }
  return { mgr, rpc, id, agent: () => agent, looks: () => looks.mock.results, pids: () => pids }
}

class InstalledOpenCode extends AcpAdapter {
  readonly tool = 'opencode'
  constructor() {
    super({ ...openCodeProfile({ version: async () => '2.7.0' }), launch: async () => ({ command: os.env.execPath, args: [] }), installedVersion: async () => '2.7.0' })
  }
}

const startOpenCode = (programs = '[startsAnother()]', extra = '') => running('opencode', new InstalledOpenCode(), opencode(programs) + extra)

async function startClaude(programs = '[startsAnother()]', extra = '') {
  const s = await running('claude', new ClaudeAdapter({ executable: () => os.env.execPath, startGapMs: 0 }), claude(programs) + extra)
  await s.rpc('agents.send', { sessionId: s.id, text: 'start the server' })
  await vi.waitFor(() => expect(s.mgr.table.listSessions()[0]?.backgroundTasks).toHaveLength(1), 10_000 * SLOW)
  await Promise.all(s.looks().map((l) => l.value))
  return s
}

type Running = Awaited<ReturnType<typeof running>>
const ends = {
  archived: (s: Running) => s.rpc('agents.deleteSession', { sessionId: s.id }),
  crashed: async (s: Running) => {
    await s.agent().noteTree()
    os.processes.signal(s.agent().pid!, 'SIGKILL')
  },
}

describe.skipIf(process.platform === 'win32')('the programs an agent started, once its process has ended', () => {
  it('ends the MCP server of an archived OpenCode session that ran no command, though the server ignores the end of its input', async () => {
    const s = await startOpenCode()
    const [server] = (await s.pids()) as [number]
    expect(alive(server)).toBe(true)
    await ends.archived(s)
    expect(await goneWithin(server, GONE_MS)).toBe(true)
  })

  it('ends the background command of a Claude Code that crashed', async () => {
    const s = await startClaude()
    const [command] = (await s.pids()) as [number]
    os.processes.signal(s.agent().pid!, 'SIGKILL')
    expect(await goneWithin(command, GONE_MS)).toBe(true)
  })

  it.each([
    ['OpenCode', 'archived', startOpenCode],
    ['OpenCode', 'crashed', startOpenCode],
    ['Claude Code', 'archived', startClaude],
    ['Claude Code', 'crashed', startClaude],
  ] as const)('leaves alone, when %s is %s, a server a command let go of with & or in a group of its own, though a look came while the command still ran', async (_agent, end, start) => {
    const s = await start('running', LETS_GO)
    const [held, withAmpersand, inOwnGroup, , ...commands] = (await s.pids()) as [number, number, number, number, number, number]
    await s.agent().noteTree()
    os.processes.signal(s.agent().pid!, 'SIGUSR2')
    for (const command of commands) expect(await goneWithin(command, GONE_MS)).toBe(true)
    await ends[end](s)
    expect(await goneWithin(held, GONE_MS)).toBe(true)
    await quietFor(KILL_GRACE_MS)
    expect([withAmpersand, inOwnGroup].map(alive)).toEqual([true, true])
  })
})
