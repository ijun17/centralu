import { describe, expect, it } from 'vitest'
import { MiniappCalls, type CallsHost } from './miniapp-calls.js'
import type { OpenRun } from './miniapp-entry.js'
import type { MiniappCaller } from './runtime-types.js'

const calls = () => new MiniappCalls({} as unknown as CallsHost)
const open = (c: MiniappCalls, id: string, projectId: string | null, appId: string, caller: MiniappCaller) =>
  c.openRuns.set(id, { entry: { ref: { projectId, appId } }, caller } as unknown as OpenRun)

describe('who started the calls open into an app', () => {
  it('an app of the user folder and a project’s app of the same id are two apps in the chain', () => {
    const c = calls()
    open(c, 'r1', 'p1', 'notes', { kind: 'session', sessionId: 's1' })
    open(c, 'r2', null, 'notes', { kind: 'app', parentRunId: 'r1' })
    open(c, 'r3', null, 'notes', { kind: 'session', sessionId: 's2' })
    expect(c.agentCallers({ projectId: null, appId: 'notes' })).toEqual([
      { kind: 'session', sessionId: 's1' },
      { kind: 'session', sessionId: 's2' },
    ])
  })

  it('an app that calls itself back is followed once', () => {
    const c = calls()
    open(c, 'r1', 'p1', 'loop', { kind: 'app', parentRunId: 'r2' })
    open(c, 'r2', 'p1', 'loop', { kind: 'app', parentRunId: 'r1' })
    expect(c.agentCallers({ projectId: 'p1', appId: 'loop' })).toEqual([])
  })
})
