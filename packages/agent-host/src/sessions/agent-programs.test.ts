import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import type { ToolName } from '@cc/protocol'
import { AcpAdapter } from '../adapters/acp/adapter.js'
import { ClaudeAdapter } from '../adapters/claude/index.js'
import type { AgentAdapter, CreateSessionOpts, EventSink } from '../adapters/contract.js'
import { alive, goneWithin, helperPid, killLeftovers, ownCli } from '../adapters/fake-agent-cli.test-helpers.js'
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
  'const starts = (script, then) => {',
  "  const h = spawn(process.execPath, ['-e', script], { stdio: ['pipe', 'pipe', 'ignore'], detached: process.platform !== 'win32' })",
  "  h.stdout.once('data', (pids) => { process.stderr.write(pids); then() })",
  '}',
  "const HELD = 'console.log(process.pid); process.stdin.resume(); setInterval(() => {}, 1000)'",
  "process.stdin.on('end', () => process.exit(0))",
  "require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => hears(JSON.parse(line)))",
].join('\n')

const OPENCODE = `${PROGRAM}
function hears(m) {
  const answer = (result) => say({ jsonrpc: '2.0', id: m.id, result })
  if (m.method === 'initialize') answer({ protocolVersion: 1, agentCapabilities: {}, authMethods: [] })
  else if (m.method === 'session/new') starts(HELD, () => answer({ sessionId: 'ses-1' }))
  else if (m.method === 'session/prompt') answer({ stopReason: 'end_turn' })
  else if (m.id !== undefined) answer({})
}`

const CLAUDE = `${PROGRAM}
const session_id = '00000003-0000-4000-8000-000000000002'
function hears(m) {
  if (m.type === 'control_request') return say({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { commands: [], models: [], account: {} } } })
  if (m.type !== 'user') return
  say({ type: 'system', subtype: 'init', session_id, uuid: m.uuid, claude_code_version: '2.1.296', slash_commands: [] })
  starts(HELD, () => say({ type: 'system', subtype: 'background_tasks_changed', session_id, uuid: m.uuid, tasks: [{ task_id: 'b1', task_type: 'local_bash', description: 'a server' }] }))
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
  let program!: Promise<number>
  let looks!: MockInstance<LocalAgentProcess['noteTree']>
  const spawn = (spec: LocalSpawnSpec) => {
    agent = spawnLocalAgent({ ...spec, command: os.env.execPath, args: ['-e', script], env: process.env })
    program = helperPid(agent.stderr!)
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
  return { mgr, rpc, id, agent: () => agent, looks: () => looks.mock.results, program: async () => (started.push(await program), program) }
}

class InstalledOpenCode extends AcpAdapter {
  readonly tool = 'opencode'
  constructor() {
    super({ ...openCodeProfile({ version: async () => '2.7.0' }), launch: async () => ({ command: os.env.execPath, args: [] }), installedVersion: async () => '2.7.0' })
  }
}

describe.skipIf(process.platform === 'win32')('the programs an agent holds, once its process has ended', () => {
  it('ends the MCP server of an archived OpenCode session that ran no command, though the server ignores the end of its input', async () => {
    const s = await running('opencode', new InstalledOpenCode(), OPENCODE)
    const server = await s.program()
    expect(alive(server)).toBe(true)
    await s.rpc('agents.deleteSession', { sessionId: s.id })
    expect(await goneWithin(server, GONE_MS)).toBe(true)
  })

  it('ends the background command of a Claude Code that crashed', async () => {
    const s = await running('claude', new ClaudeAdapter({ executable: () => os.env.execPath, startGapMs: 0 }), CLAUDE)
    await s.rpc('agents.send', { sessionId: s.id, text: 'start the server' })
    const command = await s.program()
    await vi.waitFor(() => expect(s.mgr.table.listSessions()[0]?.backgroundTasks).toHaveLength(1), 10_000 * SLOW)
    await Promise.all(s.looks().map((l) => l.value))
    os.processes.signal(s.agent().pid!, 'SIGKILL')
    expect(await goneWithin(command, GONE_MS)).toBe(true)
  })

  it('leaves alone, when the agent crashes, a server its commands let go of with & or in a group of its own, though a look came while they ran', async () => {
    const script = [
      "const { spawn } = require('node:child_process')",
      "const own = (command, args) => spawn(command, args, { stdio: ['pipe', 'pipe', 'ignore'], detached: true })",
      "const idle = 'setInterval(() => {}, 1000)'",
      'const apart = `const h = require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(idle)}], { stdio: "ignore", detached: true }); console.log(h.pid); process.stdin.on("end", () => process.exit(0)).resume()`',
      "const commands = [own('/bin/sh', ['-c', 'sleep 60 & echo $!; read done']), own(process.execPath, ['-e', apart])]",
      "const held = own(process.execPath, ['-e', `console.log(process.pid); ${idle}`])",
      "const pidOf = (c) => new Promise((resolve) => c.stdout.once('data', (d) => resolve(String(d).trim())))",
      "Promise.all([...commands, held].map(pidOf)).then((pids) => console.log([...pids, ...commands.map((c) => c.pid)].join(' ')))",
      "process.stdin.on('data', () => commands.forEach((c) => c.stdin.end()))",
    ].join('\n')
    const agent = spawnLocalAgent({ command: os.env.execPath, args: ['-e', script], env: process.env, endsWithHost: true })
    started.push(ownCli(agent))
    const [withAmpersand, inOwnGroup, held, ...commands] = String(await new Promise((resolve) => agent.stdout.once('data', resolve))).trim().split(' ').map(Number) as [number, number, number, number, number]
    started.push(withAmpersand, inOwnGroup, held, ...commands)
    const told = vi.spyOn(Reflect.get(agent, 'child').stdio[3], 'write')
    await agent.noteTree(true)
    expect(told).not.toHaveBeenCalled()
    agent.stdin.write('the commands return')
    for (const command of commands) expect(await goneWithin(command, GONE_MS)).toBe(true)
    os.processes.signal(agent.pid!, 'SIGKILL')
    expect(await goneWithin(held, GONE_MS)).toBe(true)
    await quietFor(KILL_GRACE_MS)
    expect([withAmpersand, inOwnGroup].map(alive)).toEqual([true, true])
  })
})
