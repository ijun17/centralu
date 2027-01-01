import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ToolName } from '@cc/protocol'
import type { AgentAdapter } from '../adapters/contract.js'
import { temporaryFolder } from '../adapters/frames/replay.test-helpers.js'
import { acpAdapter, claudeSdk, CodexServer, standing, tellsTo, tools } from './message-fate.test-helpers.js'

vi.mock('../dev-services/path-guard.js', async (original) => ({ ...(await original<typeof import('../dev-services/path-guard.js')>()), folderMissing: async () => false }))
vi.mock('@anthropic-ai/claude-agent-sdk', async (original) => ({ ...(await original<object>()), ...claudeSdk() }))
vi.mock('../adapters/codex/client.js', async () => ({ CodexClient: (await import('./message-fate.test-helpers.js')).CodexServer }))

const { ClaudeAdapter } = await import('../adapters/claude/index.js')
const { CLAUDE_CLI } = await import('../adapters/claude/recorded.test-helpers.js')
const { CodexAdapter } = await import('../adapters/codex/index.js')
const { grokProfile } = await import('../adapters/grok/index.js')
const { antigravityProfile } = await import('../adapters/antigravity/index.js')
const { openCodeProfile } = await import('../adapters/opencode/index.js')
const { Store } = await import('../dev-services/store.js')
const { testHost } = await import('../test-host.js')
const { trustedProject } = await import('./trusted-project.test-helpers.js')
const { addressOf, wireHostMail } = await import('./host-mail.test-helpers.js')

const ADAPTERS: [ToolName, () => AgentAdapter][] = [
  ['claude', () => new ClaudeAdapter({ ...CLAUDE_CLI, retryDelay: () => 0 })],
  ['codex', () => new CodexAdapter()],
  ['grok', () => acpAdapter(grokProfile())],
  ['antigravity', () => acpAdapter(antigravityProfile())],
  ['opencode', () => acpAdapter(openCodeProfile())],
]
const settle = async () => {
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r))
}

let place: ReturnType<typeof temporaryFolder>
const closes: (() => Promise<void>)[] = []
beforeEach(() => {
  place = temporaryFolder('cc-whose-')
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(async () => {
  for (const close of closes.splice(0)) await close()
  vi.restoreAllMocks()
  place.remove()
})

async function working(make: () => AgentAdapter) {
  const store = new Store()
  tellsTo({ took: () => {}, lost: () => {}, closing: new Map() })
  const adapter = standing(make())
  const host = testHost(store, new Map([[adapter.tool, adapter]]), () => {})
  const { mailbox, delivery } = wireHostMail(host, store)
  closes.push(async () => {
    delivery.stop()
    await host.tenure.disposeAll()
    store.close()
  })
  const project = await trustedProject(host, place.path)
  const session = async () => (await host.starts.createSession({ projectId: project.id, cwd: place.path, tool: adapter.tool })).id
  const [asker, id] = [await session(), await session()]
  await host.inputs.send(id, 'go', undefined, { fromPerson: true })
  await settle()
  tools.get(id)!.take()
  await settle()
  const ask = async (needsReply = true) => {
    mailbox.send(addressOf(asker), { to: addressOf(id), text: 'fix it', needsReply })
    await settle()
  }
  const outcome = async () => {
    await settle()
    await delivery.process(addressOf(id))
    await settle()
    const { held, running } = tools.get(id)!
    return {
      given: [...held.map((h) => h.text), ...running].some((t) => t.includes('fix it')),
      held: store.settings.appSetting(`mail_stopped:${id}`) !== null,
      told: store.mailbox.messages.feedOf(addressOf(asker), { limit: 50 }).some((m) => m.body.includes('was stopped (the person stopped it)')),
    }
  }
  return { host, id, ask, outcome, sweep: () => void delivery.process(addressOf(id), true) }
}

it.each(ADAPTERS)('%s: a restart in a turn is a Stop only if the person had pressed it; if not, the mail it had not read goes to the new process', async (_, make) => {
  for (const pressed of [false, true]) {
    const { host, id, ask, outcome } = await working(make)
    await ask()
    if (pressed) host.inputs.interrupt(id)
    await host.processes.restartSession(id)
    expect(await outcome()).toEqual({ given: !pressed, held: pressed, told: pressed })
  }
})

it('a mail that Codex refuses in a turn leaves the turn running, also for the host, and is given again when that turn is over', async () => {
  const { host, id, ask, outcome } = await working(() => new CodexAdapter())
  const codex = tools.get(id) as CodexServer
  const asked: string[] = []
  const request = codex.request.bind(codex)
  codex.request = (method, params) => {
    asked.push(method)
    return method === 'turn/start' ? Promise.reject(new Error('busy')) : request(method, params)
  }
  await ask()
  expect(asked).toContain('turn/start')
  expect(asked).not.toContain('turn/interrupt')
  expect(codex.running).toEqual(['go'])
  expect(host.table.sessionInfo(id)?.state).toBe('working')
  codex.request = request
  codex.end()
  expect(await outcome()).toEqual({ given: true, held: false, told: false })
})

const failsEveryTime = async (how: 'fails' | 'is refused', runs: boolean) => {
  const { id, ask, sweep } = await working(() => new CodexAdapter())
  const codex = tools.get(id) as CodexServer
  if (!runs) codex.end()
  await settle()
  const request = codex.request.bind(codex)
  let tries = 0
  codex.request = (method, params) => {
    if (method !== 'turn/start') return request(method, params)
    tries++
    return how === 'fails' ? request(method, params) : Promise.reject(new Error('busy'))
  }
  const failing = async () => {
    await settle()
    if (how === 'fails' && codex.running.length === 0 && codex.held.length > 0) codex.hookBlocks('failed')
    await settle()
    return tries
  }
  await ask(false)
  expect(await failing()).toBe(1)
  codex.held.splice(0)
  codex.fails()
  expect(await failing()).toBe(runs ? 2 : 1)
  for (let minute = 1; minute <= 3; minute++) {
    sweep()
    await failing()
    expect(await failing()).toBe((runs ? 2 : 1) + minute)
  }
}

it.each(['fails', 'is refused'] as const)('a mail whose turn %s every time goes again at the sweep only, and once more before it when the turn it was given in is over', async (how) => {
  await failsEveryTime(how, true)
  await failsEveryTime(how, false)
})
