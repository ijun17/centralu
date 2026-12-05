import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { APP_CALL, type PermissionPreset, type SessionInfo } from '@cc/protocol'
import { PROJECT_APPS, plantApp } from '../apps/external/test-helpers.js'
import { brokerSaid, brokerWorld, type BrokerWorld } from './app-broker.test-helpers.js'

/**
 * Capability approval (M4 D-4, #2237, owner 12-06 Q4) with a real manager, runtime, app process and store: what an app
 * declares runs with no card, whatever the caller's preset; a remembered deny, or a word this build does not know,
 * refuses until forgotten.
 */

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
/** Cards other than the risky app tool's own (`ask_broker` is a write: its card is the app call's, answered by the world) */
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
    for (const preset of ['safe', 'auto'] as const) {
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

  it('a remembered deny still refuses a session under the default preset, without a card', async () => {
    w.plant('project', 'notes', { agent: true })
    w.rt.refresh()
    w.store.permissions.putAppPermission(`${w.projectId}/notes`, w.projectId, { capability: 'agent:claude', text: 'run an agent (Claude Code) in a new session', decision: 'deny', stamp: 'from an older build', decidedAt: 1 })
    const caller = await session()
    expect(brokerSaid(await w.callFromSession(caller, 'app-notes', { args: { task: 'x' } })).text).toContain('run_agent refused: the person did not allow App notes')
    expect(capabilityCards()).toEqual([])
    expect(w.agentSessions()).toEqual([])
  })

  /*
   * A decision a newer build recorded in a word this one does not know (#384) is a permission this build cannot read:
   * it refuses, as it does for anything but `allow`, whoever calls and whatever the uses, and the record stays as it is
   * for the build that wrote it.
   */
  it('a stored decision this build does not know refuses, without asking, and is left as it was', async () => {
    w.plant('project', 'notes', { agent: true })
    w.rt.refresh()
    answerAgent()
    const key = `${w.projectId}/notes`
    // The type holds this build's words only; a newer build's row holds another
    w.store.permissions.putAppPermission(key, w.projectId, { capability: 'agent:claude', text: 'run an agent (Claude Code) in a new session', decision: 'allow-this-week' as 'allow', stamp: 'any', decidedAt: 1 })
    for (const preset of ['safe', 'auto'] as const) {
      expect(brokerSaid(await w.callFromSession(await session(preset), 'app-notes', { args: { task: 'x' } }))).toMatchObject({
        isError: true,
        text: expect.stringContaining('run_agent refused: the person did not allow'),
      })
    }
    expect(capabilityCards()).toEqual([])
    expect(w.store.permissions.getAppPermission(key, 'agent:claude')).toMatchObject({ decision: 'allow-this-week' })
  })
})
