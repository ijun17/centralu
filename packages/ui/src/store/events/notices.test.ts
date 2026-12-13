import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppState } from '../state.js'

const claim = vi.hoisted(() => ({ firstToRaise: vi.fn<(key: string) => Promise<boolean>>() }))
vi.mock('../../app/notice-claim.js', () => claim)

const { alertPerson } = await import('./notices.js')

const notice = { kind: 'mail', title: 'Done', body: 'Finished' } as const

function fixture() {
  const notify = vi.fn(() => Promise.resolve())
  const alert = vi.fn(() => Promise.resolve())
  const state = { platform: { system: { notify, alert } }, prefs: {} } as unknown as AppState
  const set = vi.fn()
  return { notify, alert, set, run: (event: string | undefined) => alertPerson(notice, event, set, () => state) }
}

beforeEach(() => {
  claim.firstToRaise.mockReset()
})

describe('alertPerson', () => {
  it('raises nothing in a window that lost the claim on the host-named event, so two windows do not alert twice (#2168)', async () => {
    claim.firstToRaise.mockResolvedValue(false)
    const f = fixture()
    f.run('done:s1:7')
    await vi.waitFor(() => expect(claim.firstToRaise).toHaveBeenCalledWith('done:s1:7'))
    await Promise.resolve()
    expect(f.notify).not.toHaveBeenCalled()
    expect(f.alert).not.toHaveBeenCalled()
  })

  it('raises in every window, without a claim, for an event with no shared name: twice rather than none', async () => {
    const f = fixture()
    f.run(undefined)
    await vi.waitFor(() => expect(f.notify).toHaveBeenCalledTimes(1))
    expect(f.alert).toHaveBeenCalledTimes(1)
    expect(claim.firstToRaise).not.toHaveBeenCalled()
  })
})
