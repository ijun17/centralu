import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ExternalApps, type AppCaller, type AppRef } from './runtime.js'
import { memoryCapabilityBook, type CapabilityBook } from './capabilities.js'
import { MANIFEST_FILE } from './manifest.js'
import { PROJECT_APPS, fakeBrokerHost, memoryLedger, plantApp, until } from './test-helpers.js'
import { removeTree, tempRoot } from '../../temp-dir.test-helpers.js'

/**
 * Capability approval (M4 D-4, #2237, owner 12-06 Q4): what an app declares is the consent. A declared capability
 * (agent, another app, host data) runs with no card and nothing remembered; a remembered deny refuses whoever calls, at
 * any `uses`, until it is forgotten. No card asks any more.
 */

const FIXTURE = fileURLToPath(new URL('./test-fixtures/app.mjs', import.meta.url))

let root = ''
let rt: ExternalApps
let book: CapabilityBook

const dir = (id: string) => join(root, 'p1', ...PROJECT_APPS, id)
const plant = (id: string, uses: Record<string, unknown>) =>
  plantApp(join(root, 'p1', ...PROJECT_APPS), id, { server: { command: process.execPath, args: [FIXTURE, '--mode', 'mediation'] }, uses })
const ref = (appId: string): AppRef => ({ projectId: 'p1', appId })
const SESSION: AppCaller = { kind: 'session', sessionId: 's1' }

/** Calls the broker from inside a call the app is handling — returns the broker's answer */
const ask = async (appId: string, tool: string, args: Record<string, unknown>, caller: AppCaller = SESSION, extra: Record<string, unknown> = {}) => {
  const out = await rt.call(ref(appId), 'ask_broker', { mode: 'run', tool, args, ...extra }, caller)
  return out.result!.structuredContent as { isError: boolean; text: string; structured: unknown }
}

const make = () => {
  rt = new ExternalApps({
    projects: () => [{ id: 'p1', path: join(root, 'p1'), trusted: true }],
    dataRoot: join(root, 'data'),
    reservedIds: [],
    runs: memoryLedger(),
    permissions: book,
    timing: { idleMs: 60_000, graceMs: 500, probeTimeoutMs: 3_000, connectTimeoutMs: 10_000 },
  })
  rt.refresh()
  rt.attachBrokerHost(fakeBrokerHost({ startAgent: async (req) => ({ sessionId: 's-agent', mailId: `m-${req.tool}` }), hostData: async () => ({ sessions: [] }) }))
}

beforeEach(() => {
  root = tempRoot('cc-capabilities-')
  mkdirSync(join(root, 'p1'))
  mkdirSync(join(root, 'data'))
  book = memoryCapabilityBook()
})

afterEach(async () => {
  await rt.dispose()
  await removeTree(root)
})

/** The app's builder restates what it uses — waits until the host reads the new declaration */
const usesBecome = async (appId: string, uses: Record<string, unknown>) => {
  const manifest = JSON.parse(readFileSync(join(dir(appId), MANIFEST_FILE), 'utf8'))
  writeFileSync(join(dir(appId), MANIFEST_FILE), JSON.stringify({ ...manifest, uses }))
  rt.refresh()
  await until(() => rt.list().find((a) => a.appId === appId)?.uses, (u) => JSON.stringify(u) === JSON.stringify(uses))
}

describe('what is declared runs with no card (#2237, owner 12-06 Q4)', () => {
  it('run_agent, call_app and host_data each run unasked and nothing is remembered; what is not declared is refused', async () => {
    plant('notes', { agent: true, apps: ['other'], host: ['sessions.list'] })
    plant('other', {})
    make()
    expect(await ask('notes', 'run_agent', { task: 'x' })).toMatchObject({ isError: false, text: '{"sessionId":"s-agent","mailId":"m-claude"}' })
    expect((await ask('notes', 'host_data', { name: 'sessions.list' })).isError).toBe(false)
    expect((await ask('notes', 'call_app', { app: 'other', tool: 'echo', args: { text: 'x' } })).isError).toBe(false)
    expect(rt.permissions(ref('notes'))).toEqual([])
    expect((await ask('notes', 'host_data', { name: 'git.status' })).isError).toBe(true)
  })

  it('a remembered allow decides nothing and is not listed', async () => {
    plant('notes', { agent: true })
    book = memoryCapabilityBook([{ app: ref('notes'), decision: { capability: 'agent:claude', text: 'run an agent', decision: 'allow', decidedAt: 1 } }])
    make()
    expect((await ask('notes', 'run_agent', { task: 'x' })).isError).toBe(false)
    expect(rt.permissions(ref('notes'))).toEqual([])
  })

  it('a remembered deny refuses whoever calls, at any uses — until it is forgotten', async () => {
    plant('notes', { agent: true })
    book = memoryCapabilityBook([{ app: ref('notes'), decision: { capability: 'agent:claude', text: 'run an agent', decision: 'deny', decidedAt: 1 } }])
    make()
    expect((await ask('notes', 'run_agent', { task: 'x' })).text).toContain('run_agent refused: the person did not allow App notes')
    await usesBecome('notes', { agent: true, host: ['git.status'] })
    expect(rt.permissions(ref('notes'))).toMatchObject([{ decision: 'deny', current: true }])
    expect((await ask('notes', 'run_agent', { task: 'x' }, { kind: 'view' })).isError).toBe(true)
    rt.forgetPermission(ref('notes'), 'agent:claude')
    expect((await ask('notes', 'run_agent', { task: 'x' })).isError).toBe(false)
  })
})
