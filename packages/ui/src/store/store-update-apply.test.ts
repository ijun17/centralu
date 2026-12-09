/**
 * An agent's "Apply now" with no card (#1509): the window the host picks waits out someone typing, as its own automatic
 * apply does. Ports go through `MockPlatform`; shared fixtures are in store.test-helpers.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
// eslint-disable-next-line no-restricted-imports -- tests are contractually required to use MockPlatform instead of ad-hoc mocking (see the header of platform/src/mock/index.ts)
import { MockPlatform } from '@cc/platform/mock'
import { APP_VERSION } from '@cc/protocol/client'
import { useStore } from './store.js'
import { resetStore } from './store.test-helpers.js'

const typing = vi.hoisted(() => ({ now: false }))
vi.mock('../features/settings/typing.js', async (importActual) => ({
  ...(await importActual<typeof import('../features/settings/typing.js')>()),
  typedWithin: () => typing.now,
}))

beforeEach(() => {
  resetStore()
  typing.now = false
})

/** An update installed and waiting for a relaunch, as the host and the window both have it unless a test says otherwise */
const INSTALLED = { current: '0.1.0', latest: '9999.0.0', newer: true, auto: true, autoApply: true, phase: 'restart_required', error: null, checkedAt: 1 } as const
const IDLE = { ...INSTALLED, latest: null, newer: false, phase: 'idle' } as const
/** The host still installing it */
const INSTALLING = { ...INSTALLED, phase: 'updating' } as const

async function goWith(requestId: string, unasked: boolean, o: { hosts?: typeof INSTALLED | typeof INSTALLING; windows?: typeof INSTALLED | typeof IDLE } = {}) {
  const platform = new MockPlatform()
  platform.relaunchCheck = { ready: true, version: '9999.0.0' }
  vi.spyOn(platform.updates, 'answerApply').mockResolvedValue({ ticket: `t-${requestId}` })
  vi.spyOn(platform.updates, 'status').mockResolvedValue({ ...(o.hosts ?? INSTALLED) })
  const reports = vi.spyOn(platform.updates, 'reportApply')
  useStore.setState({ platform, update: { ...(o.windows ?? INSTALLED) } })
  useStore.getState().dispatchEvent({ type: 'update_apply_request', requestId })
  await vi.waitFor(() => expect(platform.updates.answerApply).toHaveBeenCalled())
  await vi.waitFor(async () => {
    // The ticket is kept once the answer settled
    await Promise.resolve()
  })
  useStore.getState().dispatchEvent({ type: 'update_apply_go', requestId, ticket: `t-${requestId}`, ...(unasked ? { unasked } : {}) })
  return { platform, reports }
}

describe("the window's answer to an agent's request (#665)", () => {
  it('sends what its shell said and its own version with its verdict, a shell that failed as the reason', async () => {
    const platform = new MockPlatform()
    vi.spyOn(platform.relaunch, 'check').mockRejectedValue(new Error('shell gone'))
    const answer = vi.spyOn(platform.updates, 'answerApply').mockResolvedValue({ ticket: null })
    useStore.setState({
      platform,
      update: { current: '0.1.0', latest: '9999.0.0', newer: true, auto: true, autoApply: true, phase: 'restart_required', error: null, checkedAt: 1 },
    })
    useStore.getState().dispatchEvent({ type: 'update_apply_request', requestId: 'r' })
    await vi.waitFor(() => expect(answer).toHaveBeenCalled())
    expect(answer.mock.calls[0]?.[0]).toMatchObject({
      requestId: 'r',
      ready: false,
      reason: expect.stringContaining('shell gone'),
      relaunch: { ready: false, reason: 'Error: shell gone' },
      windowVersion: APP_VERSION,
    })
  })
})

describe('update_apply_go.unasked (#1509)', () => {
  it('relaunches an unasked go when nobody is typing', async () => {
    const { platform, reports } = await goWith('r1', true)
    await vi.waitFor(() => expect(platform.relaunches).toBe(1))
    expect(reports.mock.calls.some(([r]) => r.error)).toBe(false)
  })

  it('does not relaunch an unasked go while someone is typing, and says why', async () => {
    typing.now = true
    const { platform, reports } = await goWith('r2', true)
    await vi.waitFor(() => expect(reports).toHaveBeenCalledWith(expect.objectContaining({ ticket: 't-r2', error: expect.stringContaining('typing') })))
    expect(platform.relaunches).toBe(0)
  })

  it('relaunches a go the person allowed on a card even while they type', async () => {
    typing.now = true
    const { platform } = await goWith('r3', false)
    await vi.waitFor(() => expect(platform.relaunches).toBe(1))
  })
})

describe("the go, checked again by the host's update (L1)", () => {
  it("relaunches by the host's update when this window's copy still lags it", async () => {
    const { platform } = await goWith('r4', false, { windows: IDLE })
    await vi.waitFor(() => expect(platform.relaunches).toBe(1))
  })

  it("relaunches nothing while the host still installs the update, whatever this window's copy says", async () => {
    const { platform, reports } = await goWith('r5', false, { hosts: INSTALLING })
    await vi.waitFor(() => expect(reports).toHaveBeenCalledWith(expect.objectContaining({ ticket: 't-r5', error: expect.stringContaining('is still running') })))
    expect(platform.relaunches).toBe(0)
  })
})
