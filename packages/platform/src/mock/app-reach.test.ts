import { describe, expect, it } from 'vitest'
import type { ExternalAppInfo, SessionInfo } from '@cc/protocol/client'
import { AppReachMock } from './app-reach.js'

describe("the mock's answer to whether a session can use a mini app", () => {
  it('gives the Assistant the root mini apps only, and a project session those of its project', async () => {
    const app = (appId: string, root: boolean) => ({ appId, projectId: 'p1', root, status: 'running' }) as ExternalAppInfo
    const sessions = new Map([
      ['assistant', { kind: 'orchestrator', projectId: null } as SessionInfo],
      ['worker', { kind: 'worker', projectId: 'p1' } as SessionInfo],
    ])
    const { apps } = new AppReachMock({ sessions } as never, { externalAppList: [app('board', true), app('inner', false)] } as never)
    const reach = async (sessionId: string, appId: string) => (await apps.reach({ sessionId, appId, projectId: 'p1' })).reachable
    expect([await reach('assistant', 'board'), await reach('assistant', 'inner')]).toEqual([true, false])
    expect([await reach('worker', 'board'), await reach('worker', 'inner')]).toEqual([true, true])
  })
})
