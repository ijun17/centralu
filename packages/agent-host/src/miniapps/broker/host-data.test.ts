import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Miniapps } from '../runtime/runtime.js'
import { PROJECT_MINIAPPS, fakeResources, memoryLedger, plantMiniapp } from '../runtime/test-helpers.js'
import type { ResourceData } from '../resources/port.js'
import { realOs } from '../../os/real.js'
import { removeTree, tempRoot } from '../../temp-dir.test-helpers.js'

const { env, files, paths } = realOs()
const { join } = paths.path

const FIXTURE = paths.fromFileUrl(new URL('../runtime/test-fixtures/app.mjs', import.meta.url))

let root = ''
let rt: Miniapps
let ledger: ReturnType<typeof memoryLedger>
let asked: string[] = []
let git: (projectId: string) => Promise<ResourceData | null>

const plant = (id: string, uses: Record<string, unknown>) =>
  plantMiniapp(join(root, 'p1', ...PROJECT_MINIAPPS), id, { server: { command: env.execPath, args: [FIXTURE, '--mode', 'mediation'] }, uses })
const ask = async (appId: string, args: Record<string, unknown>, run: { mode: 'run' | 'none' | 'given'; runId?: string } = { mode: 'run' }) => {
  const out = await rt.call({ projectId: 'p1', appId }, 'ask_broker', { ...run, tool: 'host_data', args }, { kind: 'session', sessionId: 's1' })
  return out.result!.structuredContent as { isError: boolean; text: string; structured: unknown }
}

beforeEach(() => {
  root = tempRoot('cc-host-data-')
  files.mkdirSync(join(root, 'p1'))
  files.mkdirSync(join(root, 'data'))
  asked = []
  ledger = memoryLedger()
  git = async () => ({ branch: 'main' })
  rt = new Miniapps({
    projects: () => [{ id: 'p1', path: join(root, 'p1'), trusted: true }],
    dataRoot: join(root, 'data'),
    reservedIds: [],
    runs: ledger,
    resources: fakeResources({
      sessions: () => {
        asked.push('sessions')
        return { sessions: [{ id: 's1', name: 'first' }] }
      },
      git: (projectId) => {
        asked.push(`git of ${projectId}`)
        return git(projectId)
      },
    }),
    timing: { idleMs: 60_000, graceMs: 500, probeTimeoutMs: 3_000, connectTimeoutMs: 10_000 },
  })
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
      text: 'host_data refused: "sessions.list" is not in this mini app\'s "uses.host" — declare it in its manifest: "uses": { "host": ["sessions.list"] }',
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

  it('a declared name gets answered from the resources, and the answer comes through as plain JSON; git.status of a project the mini app is not used in says what to do', async () => {
    plant('notes', { host: ['sessions.list', 'git.status'] })
    rt.refresh()
    expect(await ask('notes', { name: 'sessions.list' })).toEqual({
      isError: false,
      text: '{"sessions":[{"id":"s1","name":"first"}]}',
      structured: { sessions: [{ id: 's1', name: 'first' }] },
    })
    expect(await ask('notes', { name: 'git.status' })).toMatchObject({ isError: false, structured: { branch: 'main' } })
    git = async () => null
    expect(await ask('notes', { name: 'git.status' })).toMatchObject({
      isError: true,
      text: 'git.status refused: this mini app is not used in the project it is in. Add that project under "Used in" on the mini app in Settings',
    })
    git = async () => {
      throw new Error('git did not answer')
    }
    expect(await ask('notes', { name: 'git.status' })).toMatchObject({ isError: true, text: 'host_data failed: git did not answer' })
    expect(asked).toEqual(['sessions', 'git of p1', 'git of p1', 'git of p1'])
  })

  it('needs no run id: reading borrows nothing from a caller, and like the resources it leaves no run of its own, so a mini app that reads on a timer does not push its real runs out of the list', async () => {
    plant('notes', { host: ['sessions.list'] })
    rt.refresh()
    const records = () => ledger.rows.filter((r) => r.kind === 'broker').map((r) => [r.tool, r.status, r.parentRunId])
    expect(await ask('notes', { name: 'sessions.list' }, { mode: 'none' })).toMatchObject({ isError: false })
    expect(await ask('notes', { name: 'sessions.list' }, { mode: 'given', runId: 'run_gone' })).toMatchObject({ isError: false })
    expect(await ask('notes', { name: 'sessions.list' })).toMatchObject({ isError: false })
    const carried = ledger.rows.filter((r) => r.kind === 'tool').at(-1)!.id
    expect(records()).toEqual([['host_data', 'ok', carried]])
  })
})
