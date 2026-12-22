import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppState } from '../state.js'

const claim = vi.hoisted(() => ({ firstToRaise: vi.fn<(key: string) => Promise<boolean>>() }))
vi.mock('../../app/notice-claim.js', () => claim)

const { alertPerson } = await import('./notices.js')

const notice = { title: 'Mail from Planner', body: 'Finished' }

function fixture() {
  const notify = vi.fn(() => Promise.resolve())
  const alert = vi.fn(() => Promise.resolve())
  const stands = vi.fn(() => true)
  const state = { platform: { system: { notify, alert } }, prefs: {} } as unknown as AppState
  const set = vi.fn()
  return { notify, alert, stands, run: (event: string) => alertPerson(notice, 'done', event, set, () => state, stands) }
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

  it('raises nothing for a row that went while the claim was asked', async () => {
    claim.firstToRaise.mockResolvedValue(true)
    const f = fixture()
    f.stands.mockReturnValueOnce(false)
    f.run('card:r1')
    await vi.waitFor(() => expect(f.stands).toHaveBeenCalled())
    expect(f.notify).not.toHaveBeenCalled()
    f.run('card:r2')
    await vi.waitFor(() => expect(f.notify).toHaveBeenCalledTimes(1))
    expect(f.alert).toHaveBeenCalledWith('done', true)
  })
})
