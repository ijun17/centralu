import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { RpcMethods, type SessionInfo } from '@cc/protocol'
import { PROJECT_APPS, plantApp, until } from '../apps/external/test-helpers.js'
import { brokerWorld, type BrokerWorld } from './app-broker.test-helpers.js'

let w: BrokerWorld

beforeEach(async () => {
  w = await brokerWorld({ plantApp, PROJECT_APPS })
})

afterEach(async () => {
  await w.dispose()
})

describe('the record for a chain', () => {
  it('every row of the chain is linked to its parent, down to the session the last app started, which a stop of the caller leaves running', async () => {
    w.plant('project', 'notes', { apps: ['helper'] })
    w.plant('project', 'helper', { agent: true })
    w.rt.refresh()
    w.claude.onSend = () => {}
    const caller = (await w.rpc('agents.createSession', { projectId: w.projectId, cwd: w.repo, tool: 'claude', permissionPreset: 'auto' })) as SessionInfo
    const out = await w.callFromSession(caller, 'app-notes', {
      tool: 'call_app',
      args: { app: 'helper', tool: 'ask_broker', args: { mode: 'run', tool: 'run_agent', args: { task: 'dig into the logs' } } },
    })
    expect(out.isError).toBeFalsy()
    const [agent] = await until(() => w.agentSessions(), (l) => l.length === 1)
    const handle = await until(() => w.claude.handles.get(agent!.id), (h) => h !== undefined && h.sent.length === 1)

    w.mgr.inputs.interrupt(caller.id)
    expect(handle!.interrupted).toBe(false)

    const runs = RpcMethods['apps.runs'].result.parse(await w.rpc('apps.runs', { appId: 'notes', projectId: w.projectId }))
    const notesRun = runs.find((r) => r.appId === 'notes')!
    const helperRun = runs.find((r) => r.appId === 'helper' && r.kind === 'tool')!
    const agentRun = runs.find((r) => r.kind === 'broker')!
    expect(runs).toHaveLength(3)
    expect(notesRun).toMatchObject({ kind: 'tool', tool: 'ask_broker', callerKind: 'session', callerSessionId: caller.id, parentRunId: null, status: 'ok' })
    expect(helperRun).toMatchObject({ tool: 'ask_broker', callerKind: 'app', parentRunId: notesRun.id, status: 'ok' })
    expect(agentRun).toMatchObject({ appId: 'helper', tool: 'run_agent', parentRunId: helperRun.id, status: 'ok', sessionId: agent!.id })
  })
})
