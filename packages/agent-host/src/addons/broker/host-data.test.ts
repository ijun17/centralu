import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ExternalApps } from '../runtime/runtime.js'
import { PROJECT_APPS, fakeBrokerHost, plantApp } from '../runtime/test-helpers.js'
import type { ResourceDoor } from '../resources/port.js'
import { removeTree, tempRoot } from '../../temp-dir.test-helpers.js'

const FIXTURE = fileURLToPath(new URL('../runtime/test-fixtures/app.mjs', import.meta.url))

let root = ''
let rt: ExternalApps
let asked: string[] = []
let used = true

const plant = (id: string, uses: Record<string, unknown>) =>
  plantApp(join(root, 'p1', ...PROJECT_APPS), id, { server: { command: process.execPath, args: [FIXTURE, '--mode', 'mediation'] }, uses })
const ask = async (appId: string, args: Record<string, unknown>) => {
  const out = await rt.call({ projectId: 'p1', appId }, 'ask_broker', { mode: 'run', tool: 'host_data', args }, { kind: 'session', sessionId: 's1' })
  return out.result!.structuredContent as { isError: boolean; text: string; structured: unknown }
}

const door: ResourceDoor = {
  projects: () => [],
  sessions: () => {
    asked.push('sessions')
    return { sessions: [{ id: 's1', name: 'first' }] }
  },
  transcript: () => null,
  git: async (projectId) => {
    asked.push(`git of ${projectId}`)
    return used ? { branch: 'main' } : null
  },
  listen: () => () => {},
}

beforeEach(() => {
  root = tempRoot('cc-host-data-')
  mkdirSync(join(root, 'p1'))
  mkdirSync(join(root, 'data'))
  asked = []
  used = true
  rt = new ExternalApps({
    projects: () => [{ id: 'p1', path: join(root, 'p1'), trusted: true }],
    dataRoot: join(root, 'data'),
    reservedIds: [],
    resources: { open: () => door },
    timing: { idleMs: 60_000, graceMs: 500, probeTimeoutMs: 3_000, connectTimeoutMs: 10_000 },
  })
  rt.attachBrokerHost(fakeBrokerHost())
})

afterEach(async () => {
  await rt.dispose()
  await removeTree(root)
})

describe('host_data — closed list, default is refusal', () => {
  it('does not even ask the host for a name that was not declared', async () => {
    plant('notes', {})
    rt.refresh()
    expect(await ask('notes', { name: 'sessions.list' })).toMatchObject({
      isError: true,
      text: 'host_data refused: "sessions.list" is not in this add-on\'s "uses.host" — declare it in its manifest: "uses": { "host": ["sessions.list"] }',
    })
    expect(asked).toEqual([])
  })

  it('a name outside the list is a capability that does not exist even if declared — it names what it can give', async () => {
    plant('notes', { host: ['sessions.list', 'files.read'] })
    rt.refresh()
    expect(await ask('notes', { name: 'files.read' })).toMatchObject({
      isError: true,
      text: 'host_data: Centralu has no host capability "files.read" — it can give: sessions.list, git.status',
    })
    expect(asked).toEqual([])
  })

  it('names the resource for the conversations, which host_data does not give', async () => {
    plant('notes', { host: ['sessions.transcript'] })
    rt.refresh()
    expect(await ask('notes', { name: 'sessions.transcript', args: { sessionId: 's1' } })).toMatchObject({
      isError: true,
      text: 'host_data does not give "sessions.transcript" — read the resource centralu://sessions/{id}/transcript instead',
    })
    expect(asked).toEqual([])
  })

  it('a declared name gets answered from the resources, and the answer comes through as plain JSON; git.status of a project the add-on is not used in says what to do', async () => {
    plant('notes', { host: ['sessions.list', 'git.status'] })
    rt.refresh()
    expect(await ask('notes', { name: 'sessions.list' })).toEqual({
      isError: false,
      text: '{"sessions":[{"id":"s1","name":"first"}]}',
      structured: { sessions: [{ id: 's1', name: 'first' }] },
    })
    expect(await ask('notes', { name: 'git.status' })).toMatchObject({ isError: false, structured: { branch: 'main' } })
    used = false
    expect(await ask('notes', { name: 'git.status' })).toMatchObject({
      isError: true,
      text: 'git.status refused: this add-on is not used in the project it is in. Add that project under "Used in" on the add-on in Settings',
    })
    expect(asked).toEqual(['sessions', 'git of p1', 'git of p1'])
  })
})
