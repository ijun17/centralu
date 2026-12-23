import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Miniapps, type MiniappCaller, type MiniappRef, type BrokerHost } from '../runtime/runtime.js'
import { PROJECT_MINIAPPS, fakeBrokerHost, memoryLedger, plantMiniapp } from '../runtime/test-helpers.js'
import { removeTree, tempRoot } from '../../temp-dir.test-helpers.js'

const FIXTURE = fileURLToPath(new URL('../runtime/test-fixtures/app.mjs', import.meta.url))

let root = ''
let rt: Miniapps
let ledger: ReturnType<typeof memoryLedger>

const plant = (id: string, uses: Record<string, unknown>) =>
  plantMiniapp(join(root, 'p1', ...PROJECT_MINIAPPS), id, { server: { command: process.execPath, args: [FIXTURE, '--mode', 'mediation'] }, uses })
const ref = (appId: string): MiniappRef => ({ projectId: 'p1', appId })
const VIEW: MiniappCaller = { kind: 'view' }

const make = (host: Partial<BrokerHost> = {}) => {
  rt = new Miniapps({
    projects: () => [{ id: 'p1', path: join(root, 'p1'), trusted: true }],
    dataRoot: join(root, 'data'),
    reservedIds: [],
    runs: ledger,
    timing: { idleMs: 60_000, graceMs: 500, probeTimeoutMs: 3_000, connectTimeoutMs: 10_000 },
  })
  rt.refresh()
  rt.attachBrokerHost(fakeBrokerHost(host))
}

const nest = (apps: string[], last: { tool: string; args: Record<string, unknown> }): Record<string, unknown> =>
  apps.slice(1).reduceRight<Record<string, unknown>>(
    (inner, app) => ({ mode: 'run', tool: 'call_app', args: { app, tool: 'ask_broker', args: inner } }),
    { mode: 'run', ...last },
  )

const innermost = (structured: unknown): { isError: boolean; text: string } => {
  let at = structured as { isError: boolean; text: string; structured?: unknown }
  while (at.structured && typeof at.structured === 'object' && 'text' in at.structured) at = at.structured as typeof at
  return at
}

const call = async (first: string, body: Record<string, unknown>) => {
  const out = await rt.call(ref(first), 'ask_broker', body, VIEW)
  return innermost(out.result!.structuredContent)
}

beforeEach(() => {
  root = tempRoot('cc-broker-limits-')
  mkdirSync(join(root, 'p1'))
  mkdirSync(join(root, 'data'))
  ledger = memoryLedger()
})

afterEach(async () => {
  await rt.dispose()
  await removeTree(root)
})

describe('chains', () => {
  it('an app call chain goes at most 3 hops deep — the fourth hop is never even started, and the person is never asked', async () => {
    plant('a', { apps: ['b'] })
    plant('b', { apps: ['c'] })
    plant('c', { apps: ['d'] })
    plant('d', {})
    make()
    expect(await call('a', nest(['a', 'b'], { tool: 'call_app', args: { app: 'c', tool: 'echo', args: { text: 'third' } } }))).toMatchObject({
      isError: false,
      text: 'echo: third',
    })
    const deep = await call('a', nest(['a', 'b', 'c'], { tool: 'call_app', args: { app: 'd', tool: 'echo', args: { text: 'fourth' } } }))
    expect(deep).toMatchObject({
      isError: true,
      text:
        'call_app refused: this chain would be 4 mini app calls deep (a.ask_broker → b.ask_broker → c.ask_broker → d.echo) — ' +
        'Centralu stops a chain at 3 so mini apps cannot call each other without end',
    })
    expect(ledger.rows.filter((r) => r.appId === 'd')).toEqual([])
    const refused = ledger.rows.find((r) => r.kind === 'broker' && r.status === 'rejected')!
    expect(refused).toMatchObject({ appId: 'c', tool: 'call_app' })
    expect(ledger.rows.find((r) => r.id === refused.parentRunId)).toMatchObject({ appId: 'c', tool: 'ask_broker' })
  })

  it('the same (app, tool) cannot be called again within one chain — a different tool on the same app can be', async () => {
    plant('a', { apps: ['b'] })
    plant('b', { apps: ['a'] })
    make()
    const loop = await call('a', nest(['a', 'b'], { tool: 'call_app', args: { app: 'a', tool: 'ask_broker', args: { mode: 'run', tool: 'host_data' } } }))
    expect(loop).toMatchObject({
      isError: true,
      text: 'call_app refused: a.ask_broker is already running in this chain (a.ask_broker → b.ask_broker → a.ask_broker) — calling it again would go round in a loop',
    })
    expect(await call('a', nest(['a', 'b'], { tool: 'call_app', args: { app: 'a', tool: 'echo', args: { text: 'back' } } }))).toMatchObject({
      isError: false,
      text: 'echo: back',
    })
  })
})
