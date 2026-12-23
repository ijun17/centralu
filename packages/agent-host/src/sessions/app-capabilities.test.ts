import type Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { APP_CALL, type PermissionPreset, type SessionInfo } from '@cc/protocol'
import { PROJECT_APPS, plantApp } from '../apps/external/test-helpers.js'
import { brokerSaid, brokerWorld, type BrokerWorld } from './app-broker.test-helpers.js'

let w: BrokerWorld

const APP = () => ({ projectId: w.projectId, appId: 'notes' })
const answerAgent = () => {
  w.claude.onSend = (h) => {
    h.say('done by the agent')
    h.done()
  }
}
const session = async (permissionPreset?: PermissionPreset) =>
  (await w.rpc('agents.createSession', { projectId: w.projectId, cwd: w.repo, tool: 'claude', ...(permissionPreset ? { permissionPreset } : {}) })) as SessionInfo
const capabilityCards = () => w.events.filter((e) => e.type === 'approval_request' && !(e.detail.kind === 'other' && e.detail.about === APP_CALL))
const viewAsksForAgent = () => w.rt.call(APP(), 'ask_broker', { mode: 'run', tool: 'run_agent', args: { task: 'x' } }, { kind: 'view' })

beforeEach(async () => {
  w = await brokerWorld({ plantApp, PROJECT_APPS })
})

afterEach(async () => {
  await w.dispose()
})

describe('the declaration is the consent: no card asks (#2237, owner 12-06 Q4)', () => {
  it('a session under any preset: the app runs its agent with no card, and nothing is remembered', async () => {
    w.plant('project', 'notes', { agent: true })
    w.rt.refresh()
    answerAgent()
    for (const preset of ['ask', 'auto'] as const) {
      expect(brokerSaid(await w.callFromSession(await session(preset), 'app-notes', { args: { task: 'x' } }))).toMatchObject({ isError: false })
    }
    expect(capabilityCards()).toEqual([])
    expect(await w.rpc('apps.permissions', { appId: 'notes', projectId: w.projectId })).toEqual([])
  })

  it('a screen the person opened, with no session calling in: no question', async () => {
    w.plant('project', 'notes', { agent: true })
    w.rt.refresh()
    answerAgent()
    expect((await viewAsksForAgent()).status).toBe('ok')
    expect(await w.rpc('apps.permissions', { appId: 'notes', projectId: w.projectId })).toEqual([])
  })

  it('a deny an earlier build remembered refuses nothing, is not listed, and its row stays (#2868)', async () => {
    w.plant('project', 'notes', { agent: true })
    w.rt.refresh()
    answerAgent()
    const { db } = w.store as unknown as { db: Database.Database }
    db.prepare(`INSERT INTO app_permissions (app_key, project_id, capability, text, decision, uses_stamp, decided_at) VALUES (?, ?, 'agent:claude', 'run an agent', 'deny', 's', 1)`).run(`${w.projectId}/notes`, w.projectId)
    expect(brokerSaid(await w.callFromSession(await session(), 'app-notes', { args: { task: 'x' } }))).toMatchObject({ isError: false })
    expect(await w.rpc('apps.permissions', { appId: 'notes', projectId: w.projectId })).toEqual([])
    expect(await w.rpc('apps.forgetPermission', { appId: 'notes', projectId: w.projectId, capability: 'agent:claude' })).toEqual({ ok: true })
    expect(db.prepare('SELECT decision FROM app_permissions').all()).toEqual([{ decision: 'deny' }])
  })
})
