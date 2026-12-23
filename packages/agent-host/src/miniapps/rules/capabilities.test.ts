import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Miniapps, type MiniappCaller, type MiniappRef } from '../runtime/runtime.js'
import { PROJECT_MINIAPPS, fakeBrokerHost, fakeResources, memoryLedger, plantMiniapp } from '../runtime/test-helpers.js'
import { realOs } from '../../os/real.js'
import { removeTree, tempRoot } from '../../temp-dir.test-helpers.js'

const { env, files, paths } = realOs()
const { join } = paths.path
const FIXTURE = paths.fromFileUrl(new URL('../runtime/test-fixtures/app.mjs', import.meta.url))

let root = ''
let rt: Miniapps

const plant = (id: string, uses: Record<string, unknown>) =>
  plantMiniapp(join(root, 'p1', ...PROJECT_MINIAPPS), id, { server: { command: env.execPath, args: [FIXTURE, '--mode', 'mediation'] }, uses })
const ref = (appId: string): MiniappRef => ({ projectId: 'p1', appId })
const SESSION: MiniappCaller = { kind: 'session', sessionId: 's1' }

const ask = async (appId: string, tool: string, args: Record<string, unknown>, caller: MiniappCaller = SESSION, extra: Record<string, unknown> = {}) => {
  const out = await rt.call(ref(appId), 'ask_broker', { mode: 'run', tool, args, ...extra }, caller)
  return out.result!.structuredContent as { isError: boolean; text: string; structured: unknown }
}

const make = () => {
  rt = new Miniapps({
    projects: () => [{ id: 'p1', path: join(root, 'p1'), trusted: true }],
    dataRoot: join(root, 'data'),
    reservedIds: [],
    runs: memoryLedger(),
    resources: fakeResources(),
    timing: { idleMs: 60_000, graceMs: 500, probeTimeoutMs: 3_000, connectTimeoutMs: 10_000 },
  })
  rt.refresh()
  rt.attachBrokerHost(fakeBrokerHost({ startAgent: async (req) => ({ sessionId: 's-agent', mailId: `m-${req.tool}` }) }))
}

beforeEach(() => {
  root = tempRoot('cc-capabilities-')
  files.mkdirSync(join(root, 'p1'))
  files.mkdirSync(join(root, 'data'))
})

afterEach(async () => {
  await rt.dispose()
  await removeTree(root)
})

describe('what is declared runs with no card (#2237, owner 12-06 Q4)', () => {
  it('run_agent, call_app and host_data each run unasked; what is not declared is refused', async () => {
    plant('notes', { agent: true, apps: ['other'], host: ['sessions.list'] })
    plant('other', {})
    make()
    expect(await ask('notes', 'run_agent', { task: 'x' })).toMatchObject({ isError: false, text: '{"sessionId":"s-agent","mailId":"m-claude"}' })
    expect((await ask('notes', 'host_data', { name: 'sessions.list' })).isError).toBe(false)
    expect((await ask('notes', 'call_app', { app: 'other', tool: 'echo', args: { text: 'x' } })).isError).toBe(false)
    expect((await ask('notes', 'host_data', { name: 'git.status' })).isError).toBe(true)
  })
})
