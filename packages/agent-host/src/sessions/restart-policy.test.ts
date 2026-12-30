import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BackgroundTask, NormalizedEvent, RebuildCause, SessionInfo } from '@cc/protocol'
import type { SessionHandle } from '../adapters/contract.js'
import { RestartPolicy, type RestartOwn } from './restart-policy.js'

let meta: Map<string, SessionInfo>
let running: RestartOwn['processes']['running']
let restarts: { id: string; cause?: RebuildCause }[]
let policy: RestartPolicy
let queued: boolean
let heard: NormalizedEvent[]

const settings = { model: 'm1', effort: null, verbosity: null, serviceTier: null }
const shell: BackgroundTask = { id: 't1', kind: 'shell', description: 'dev server', status: 'running' }

beforeEach(() => {
  vi.useFakeTimers()
  meta = new Map([['s', { id: 's', state: 'idle', backgroundTasks: [], ...settings } as unknown as SessionInfo]])
  running = new Map([['s', { ...settings }]])
  restarts = []
  queued = false
  heard = []
  const own: RestartOwn = {
    events: { onEvent: (e) => void heard.push(e), closeHandle: async () => {} },
    processes: {
      running,
      inputQueued: () => queued,
      restartSession: async (id, cause) => {
        restarts.push({ id, ...(cause ? { cause } : {}) })
        return { session: meta.get(id)!, resumed: true }
      },
    },
    tenure: { lettingGo: () => false },
  }
  policy = new RestartPolicy({ meta, handles: new Map([['s', {} as SessionHandle]]) }, () => own)
})
afterEach(() => {
  policy.clearBackgroundHold('s')
  vi.useRealTimers()
})

const holds = () => (policy as unknown as { backgroundHolds: Map<string, unknown> }).backgroundHolds

const settle = async () => {
  await vi.advanceTimersByTimeAsync(0)
}

describe('a restart deferred to the end of a turn', () => {
  it('a model change restarts the process once the turn is over, naming the cause', async () => {
    meta.get('s')!.model = 'm2'
    policy.restartAfterTurn.add('s')
    meta.get('s')!.state = 'working'
    policy.applyDeferredRestart('s')
    await settle()
    expect(restarts).toEqual([])
    meta.get('s')!.state = 'idle'
    policy.applyDeferredRestart('s')
    expect(policy.deferredRestarts.has('s')).toBe(true)
    await settle()
    expect(restarts).toEqual([{ id: 's', cause: 'model_change' }])
    expect(policy.deferredRestarts.has('s')).toBe(false)
    expect(policy.restartAfterTurn.has('s')).toBe(false)
  })

  const afterTurn = async () => {
    policy.applyDeferredRestart('s')
    await settle()
    return restarts
  }

  it('a change of the model waits while an input is queued, and restarts once none is', async () => {
    meta.get('s')!.model = 'm2'
    queued = true
    policy.restartAfterTurn.add('s')
    expect(await afterTurn()).toEqual([])
    queued = false
    expect(await afterTurn()).toHaveLength(1)
  })

  it('a restart that waits for a queued input waits no longer once the project trust changes', async () => {
    queued = true
    policy.restartAfterTurn.add('s')
    policy.launchSettingsRestartAfterTurn.add('s')
    expect(await afterTurn()).toEqual([])
    policy.trustRestartNotice.add('s')
    expect(await afterTurn()).toEqual([{ id: 's', cause: 'launch_settings' }])
  })

  it('nothing drifted, nothing to restart', async () => {
    policy.restartAfterTurn.add('s')
    policy.applyDeferredRestart('s')
    await settle()
    expect(restarts).toEqual([])
    expect(policy.restartAfterTurn.has('s')).toBe(false)
  })
})

describe('background work (#648)', () => {
  it('the notice of a restart names what stops, and not a goal, which goes on by itself (#3417)', async () => {
    const goal: BackgroundTask = { id: 'goal', kind: 'other', description: 'Goal: all tests green', status: 'running' }
    meta.get('s')!.backgroundTasks = [goal]
    await policy.disposeForRestart('s', {} as SessionHandle, 'model_change')
    expect(heard).toEqual([])
    meta.get('s')!.backgroundTasks = [shell, goal]
    await policy.disposeForRestart('s', {} as SessionHandle, 'model_change')
    expect(heard).toEqual([expect.objectContaining({ type: 'notice', text: expect.stringContaining('stops with it: dev server. Ask') })])
  })

  it('a model change waits while background work runs, and is applied anyway after an hour', async () => {
    meta.get('s')!.model = 'm2'
    meta.get('s')!.backgroundTasks = [shell]
    policy.restartAfterTurn.add('s')
    policy.applyDeferredRestart('s')
    await settle()
    expect(restarts).toEqual([])
    expect(holds().has('s')).toBe(true)
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000)
    expect(restarts).toEqual([{ id: 's', cause: 'model_change' }])
    expect(holds().has('s')).toBe(false)
  })

  it('a change of the project trust does not wait for it', async () => {
    meta.get('s')!.model = 'm2'
    policy.trustRestartNotice.add('s')
    meta.get('s')!.backgroundTasks = [shell]
    policy.restartAfterTurn.add('s')
    policy.applyDeferredRestart('s')
    await settle()
    expect(restarts).toEqual([{ id: 's', cause: 'model_change' }])
  })
})
