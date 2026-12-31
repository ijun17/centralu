import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MiniappInfo, NormalizedEvent, ToolName } from '@cc/protocol'
import type { AgentAdapter } from './adapters/contract.js'
import { onMiniappListChanged, storeRunLedger, Miniapps, SECRETS_FILE } from './miniapps/miniapps.test-helpers.js'
import type { MiniappRef } from './miniapps/port.js'
import { PROJECT_MINIAPPS, plantMiniapp, until } from './miniapps/runtime/test-helpers.js'
import { Store } from './dev-services/store.js'
import { createRpcHandler } from './rpc.js'
import { testHost } from './test-host.js'
import { seedSession } from './links/links-world.test-helpers.js'

const APP = fileURLToPath(new URL('./miniapps/runtime/test-fixtures/env-app.mjs', import.meta.url))
const VALUE = 'sk-live-6f1d2c9a8b7e'

let root = ''
let dataRoot = ''
let projRoot = ''
let store: Store
let rt: Miniapps
let rpc: ReturnType<typeof createRpcHandler>
let events: NormalizedEvent[] = []
let broadcasts = 0
let changedRefs: MiniappRef[] = []
let consoleText: string[] = []

const ref: MiniappRef = { projectId: 'p1', appId: 'keys' }
const info = () => (rt.list() as MiniappInfo[]).find((a) => a.appId === 'keys')!
const setSecret = (name: string, value: string | null) => rpc('miniapps.setSecret', { appId: 'keys', projectId: 'p1', name, value })
const envSeen = async () => {
  const out = await rt.call(ref, 'env', {}, { kind: 'session', sessionId: 's1' })
  const text = out.result?.content.map((c) => (c.type === 'text' ? c.text : '')).join('') ?? ''
  return { text, pid: Number(/pid=(\d+)/.exec(text)?.[1] ?? 0) }
}

function plant(args: string[], secrets = ['API_KEY']) {
  plantMiniapp(join(projRoot, ...PROJECT_MINIAPPS), 'keys', {
    server: { command: process.execPath, args: [APP, '--env', 'API_KEY', ...args] },
    secrets,
  })
}

function make(timing: Record<string, number> = {}) {
  store = new Store()
  const adapters = new Map<ToolName, AgentAdapter>()
  const mgr = testHost(store, adapters, (e) => events.push(e))
  rt = new Miniapps({
    projects: () => [{ id: 'p1', path: projRoot, trusted: true }],
    dataRoot,
    reservedIds: [],
    runs: storeRunLedger(store),
    timing: { idleMs: 60_000, graceMs: 500, backoffBaseMs: 10, probeTimeoutMs: 3_000, connectTimeoutMs: 10_000, ...timing },
    emitChanged: (r) => changedRefs.push(r),
  })
  rt.refresh()
  onMiniappListChanged(rt, () => {
    broadcasts++
    events.push({ type: 'miniapps_changed' })
  })
  rpc = createRpcHandler(mgr, adapters, { externalApps: rt })
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'cc-app-secrets-')))
  dataRoot = join(root, 'data')
  projRoot = join(root, 'proj')
  mkdirSync(dataRoot)
  mkdirSync(projRoot)
  events = []
  broadcasts = 0
  changedRefs = []
  consoleText = []
  for (const m of ['error', 'log', 'warn'] as const) {
    vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void consoleText.push(a.map(String).join(' ')))
  }
})

afterEach(async () => {
  vi.restoreAllMocks()
  await rt?.dispose()
  store?.close()
  rmSync(root, { recursive: true, force: true })
})

describe('set or unset is visible, but the value is not', () => {
  it('the list says "not set" while a declared secret is empty, and says "set" once entered, broadcasting the change — the value is nowhere in the list', async () => {
    plant([], ['API_KEY', 'OTHER_TOKEN'])
    make()
    expect(info().secrets).toEqual([
      { name: 'API_KEY', set: false },
      { name: 'OTHER_TOKEN', set: false },
    ])
    const before = broadcasts
    await expect(setSecret('API_KEY', VALUE)).resolves.toEqual({ ok: true })
    expect(info().secrets).toEqual([
      { name: 'API_KEY', set: true },
      { name: 'OTHER_TOKEN', set: false },
    ])
    await until(() => broadcasts, (n) => n > before)
    expect(JSON.stringify(rt.list())).not.toContain(VALUE)
    await setSecret('API_KEY', null)
    expect(info().secrets?.[0]).toEqual({ name: 'API_KEY', set: false })
  })

  it('the list says the saved secrets could not be read, on an app that declares any, until that app has a value', async () => {
    writeFileSync(join(dataRoot, 'app-secrets.json'), '{"p1/keys": {"API_KEY": "sk-')
    plant([], ['API_KEY'])
    make()
    expect(info().secrets).toEqual([{ name: 'API_KEY', set: false }])
    expect(info().secretsUnreadable).toEqual({ movedTo: expect.stringMatching(/^app-secrets\.json\.unreadable-\d+$/), at: expect.any(Number), reason: 'it is not valid JSON' })
    await setSecret('API_KEY', VALUE)
    expect(info().secretsUnreadable).toBeUndefined()
  })

  it('the list says why the saved secrets could not be read: damaged, or not readable at all', async () => {
    writeFileSync(join(dataRoot, 'app-secrets.json'), `{"p1/keys": {"API_KEY": "${VALUE}`)
    plant([], ['API_KEY'])
    make()
    expect(info().secretsUnreadable).toMatchObject({ reason: 'it is not valid JSON' })
    expect(JSON.stringify(rt.list())).not.toContain(VALUE)
    await rt.dispose()
    store.close()
    rmSync(dataRoot, { recursive: true, force: true })
    mkdirSync(join(dataRoot, 'app-secrets.json'), { recursive: true })
    make()
    expect(info().secretsUnreadable).toEqual({ movedTo: null, at: expect.any(Number), reason: 'it is a folder (EISDIR)' })
  })

  it('an app that declares no secrets has no field for it', () => {
    plant([], [])
    make()
    expect(info().secrets).toBeUndefined()
  })
})

describe("an entered value becomes the app's environment on its next startup", () => {
  it('a running app shuts down, and the next call starts it with the new value — changing it and clearing it behave the same way', async () => {
    plant([])
    make()
    const first = await envSeen()
    expect(first.text).toContain('API_KEY=(none)')

    await setSecret('API_KEY', VALUE)
    const second = await envSeen()
    expect(second.text).toContain(`API_KEY=${VALUE}`)
    expect(second.pid).not.toBe(first.pid)

    await setSecret('API_KEY', 'sk-live-replaced-0000')
    expect((await envSeen()).text).toContain('API_KEY=sk-live-replaced-0000')

    await setSecret('API_KEY', null)
    expect((await envSeen()).text).toContain('API_KEY=(none)')
  })

  it('an app stopped after repeated failures to start for lack of a key also starts up again once the value is entered', async () => {
    plant(['--require-env'])
    make({ maxFailures: 1 })
    const refused = await rt.call(ref, 'env', {}, { kind: 'session', sessionId: 's1' })
    expect(refused.status).toBe('error')
    expect(info().status).toBe('failed')

    await setSecret('API_KEY', VALUE)
    expect(info().status).toBe('stopped')
    expect((await envSeen()).text).toContain(`API_KEY=${VALUE}`)
  })

  it('rejects an undeclared name and an empty value — the rejection message carries no value either', async () => {
    plant([])
    make()
    await expect(setSecret('NOT_DECLARED', VALUE)).rejects.toThrow('This mini app does not declare a secret named NOT_DECLARED')
    await expect(setSecret('API_KEY', '')).rejects.toThrow('Enter a value, or clear the secret instead')
    await expect(setSecret('API_KEY', 'abc')).rejects.toThrow('A secret needs at least 4 characters')
    await setSecret('API_KEY', 'abcd')
    await setSecret('API_KEY', null)
    const long = VALUE.repeat(1000)
    const err = await setSecret('API_KEY', long).then(
      () => null,
      (e: Error) => e,
    )
    expect(err).toBeInstanceOf(Error)
    expect(err!.message).not.toContain(VALUE)
    for (const e of [
      await setSecret('NOT_DECLARED', VALUE).catch((x: Error) => x),
      await setSecret('API_KEY', `${VALUE}\0`).catch((x: Error) => x),
    ]) {
      expect((e as Error).message).not.toContain(VALUE)
    }
    expect(info().secrets?.[0]?.set).toBe(false)
  })
})

describe('the value is left nowhere inside the host', () => {
  it('even when the app leaks the value into stderr, a failure message, or an argument, only the name remains in the log, run record, error bundles, list, broadcasts, console, and RPC answer', async () => {
    plant(['--leak'])
    make()
    const reply = await setSecret('API_KEY', VALUE)
    expect((await envSeen()).text).toContain(VALUE)
    await rt.call(ref, 'echo', { text: `the key is ${VALUE}` }, { kind: 'view' })
    await rt.call(ref, 'leak_fail', {}, { kind: 'session', sessionId: 's1' })
    const logFile = join(dataRoot, 'app-logs', 'p1', 'keys.log')
    await until(() => (existsSync(logFile) ? readFileSync(logFile, 'utf8') : ''), (t) => t.includes('about to fail'))
    const bundles = await until(() => rt.errors(ref).latest, (b) => !!b && b.stderr.some((l) => l.includes('about to fail')))

    const places: Record<string, string> = {
      'mini app log': readFileSync(logFile, 'utf8'),
      'run records': JSON.stringify(await rpc('miniapps.runs', { appId: 'keys', projectId: 'p1', limit: 100 })),
      'error bundles': JSON.stringify(await rpc('miniapps.errors', { appId: 'keys', projectId: 'p1' })) + JSON.stringify(bundles),
      'mini app list': JSON.stringify(await rpc('miniapps.list', {})),
      broadcasts: JSON.stringify(events) + JSON.stringify(changedRefs),
      'host console': consoleText.join('\n'),
      'setSecret reply': JSON.stringify(reply),
    }
    for (const [where, text] of Object.entries(places)) expect(text, where).not.toContain(VALUE)
    expect(places['mini app log']).toContain('[redacted:API_KEY]')
    expect(places['run records']).toContain('[redacted:API_KEY]')
    expect(places['error bundles']).toContain('[redacted:API_KEY]')

    const file = join(dataRoot, SECRETS_FILE)
    expect(readFileSync(file, 'utf8')).toContain(VALUE)
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)
  })
  it('an app that fails to start with the value in its error leaves only the name in the list, the bundles, the check and the refusal', async () => {
    plant(['--leak-list'])
    make({ maxFailures: 1 })
    await setSecret('API_KEY', VALUE)
    const refused = await rt.call(ref, 'env', {}, { kind: 'session', sessionId: 's1' })
    expect(refused.status).toBe('error')
    const bundles = await until(() => rt.errors(ref).latest, (b) => !!b && b.kind === 'start')
    const check = await rt.check(ref)

    const places: Record<string, string> = {
      refusal: JSON.stringify(refused),
      'error bundles': JSON.stringify(await rpc('miniapps.errors', { appId: 'keys', projectId: 'p1' })) + JSON.stringify(bundles),
      'mini app list': JSON.stringify(await rpc('miniapps.list', {})),
      check: check.text,
      broadcasts: JSON.stringify(events),
      'host console': consoleText.join('\n'),
    }
    for (const [where, text] of Object.entries(places)) expect(text, where).not.toContain(VALUE)
    expect(places['error bundles']).toContain('could not list tools with API_KEY=[redacted:API_KEY]')
    expect(places['mini app list']).toContain('[redacted:API_KEY]')
    expect(places.check).toContain('[redacted:API_KEY]')
  })
  it('a check report quotes a failed screen read with the name of a secret, not its value', async () => {
    plant(['--leak-read'])
    make()
    await setSecret('API_KEY', VALUE)
    const read = await rt.check(ref)
    expect(read.text).toContain('upstream refused API_KEY=[redacted:API_KEY]')
    expect(JSON.stringify(read)).not.toContain(VALUE)
  })
  it('a check report quotes a failed tool list with the name of a secret, not its value', async () => {
    plant(['--leak-list-later'])
    make()
    await setSecret('API_KEY', VALUE)
    const listed = await rt.check(ref)
    expect(listed.text).toContain('could not list tools again with API_KEY=[redacted:API_KEY]')
    expect(JSON.stringify(listed)).not.toContain(VALUE)
  })
  it('a resource read that fails with the value in its error reaches the caller with the name of the secret', async () => {
    plant(['--leak-read'])
    make()
    await setSecret('API_KEY', VALUE)
    const failure = await rt.readResource(ref, 'ui://keys/index.html').then(
      () => null,
      (e: unknown) => e as Error,
    )
    expect(failure?.message).toContain('upstream refused API_KEY=[redacted:API_KEY]')
    expect(failure?.message).not.toContain(VALUE)
    expect(failure?.stack).not.toContain(VALUE)
  })
  it('a value straddling the cut of a long stderr line does not reach the app log', async () => {
    plant(['--leak-straddle'])
    make()
    await setSecret('API_KEY', VALUE)
    await envSeen()
    const logFile = join(dataRoot, 'app-logs', 'p1', 'keys.log')
    const half = Math.floor(VALUE.length / 2)
    const text = await until(
      () => (existsSync(logFile) ? readFileSync(logFile, 'utf8') : ''),
      (t) => t.includes('[redacted:API_KEY]') || t.includes(VALUE.slice(half)),
    )
    expect(text).not.toContain(VALUE.slice(0, half))
    expect(text).not.toContain(VALUE.slice(half))
  })
})

describe('messages.toolInput (#1129)', () => {
  const SESSION = '00000000-0000-4000-8000-000000000001'
  const inputOf = async (input: unknown) => {
    store.messages.appendMessages([{ sessionId: SESSION, seq: 1, role: 'system', kind: 'tool_call', payload: { type: 'tool_call', callId: 'c1', input }, ts: 1 }])
    return ((await rpc('messages.toolInput', { sessionId: SESSION, callId: 'c1' })) as { input: string | null }).input
  }

  beforeEach(async () => {
    plant([])
    make()
    store.projects.addProject({ id: 'p1', path: projRoot, name: 'p1', trusted: true })
    seedSession(store, 'p1', SESSION, 'worker', 'ext-1', { name: 'worker' })
    await setSecret('API_KEY', VALUE)
  })

  it('answers the whole input with every saved value masked, and nothing for a call without one', async () => {
    expect(JSON.parse((await inputOf({ title: 'Fix it', auth: { header: `Bearer ${VALUE}` } }))!)).toEqual({ title: 'Fix it', auth: { header: 'Bearer [redacted:API_KEY]' } })
    expect(await inputOf({})).toBeNull()
    expect(await inputOf(undefined)).toBeNull()
  })

  it("answers a sub-agent's step from its own run, masked too", async () => {
    const step = (run: string, key: string) => store.messages.appendSubagentMessage(SESSION, run, { role: 'system', kind: 'tool_call', payload: { type: 'tool_call', callId: 'c1', input: { run, key } }, ts: 1 })
    step('run-1', VALUE)
    step('run-2', 'none')
    expect(await rpc('messages.toolInput', { sessionId: SESSION, callId: 'c1', parentCallId: 'run-1' })).toEqual({ input: '{"run":"run-1","key":"[redacted:API_KEY]"}' })
    expect(await rpc('messages.toolInput', { sessionId: SESSION, callId: 'c1' })).toEqual({ input: null })
  })

  it('cuts a long input after masking, so no part of a value across the cut is left', async () => {
    const before = 8192 - '{"body":"'.length - VALUE.length / 2
    const shown = (await inputOf({ body: `${'x'.repeat(before)}${VALUE}${'y'.repeat(500)}` }))!
    expect(shown.length).toBeLessThan(8300)
    expect(shown).toContain('more characters cut')
    expect(shown).not.toContain(VALUE.slice(0, 6))
  })
})
