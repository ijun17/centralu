import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MockPlatform } from '@cc/platform/mock'
import type { MachineInfo } from '@cc/protocol/client'
import { scheduleRows, startByThemselves } from './schedules.js'
import { useStore } from './store.js'
import { resetStore, sessionInfo } from './store.test-helpers.js'

beforeEach(resetStore)

const state = () => useStore.getState()
const texts = () => scheduleRows(state()).map((row) => row.text)

async function attached(): Promise<MockPlatform> {
  const mock = new MockPlatform()
  mock.heldSessions.set('s1', sessionInfo('s1', { name: 'Parser' }))
  await state().attach(mock)
  return mock
}

const timer = (description: string, part: object = {}) => ({ id: description, kind: 'other' as const, description, timer: true, stoppable: false, status: 'running' as const, ...part })

describe('what starts by itself', () => {
  it('is one list: the next first, then the timers of agents, which say no time, then what is paused', async () => {
    const mock = await attached()
    mock.mockSchedules.seed({ text: 'paused', paused: true })
    mock.mockSchedules.seed({ text: 'later', next: 2_000 })
    mock.mockSchedules.seed({ text: 'soon', next: 1_000 })
    mock.emit({ type: 'background_tasks', sessionId: 's1', live: [timer('a timer'), timer('a build', { timer: false })], ended: [timer('an ended timer', { status: 'completed' })] })
    await vi.waitFor(() => expect(texts()).toEqual(['soon', 'later', 'a timer', 'paused']))
    expect(startByThemselves(state())).toBe(3)
    expect(scheduleRows(state())[2]).toMatchObject({ to: { kind: 'session', sessionId: 's1', name: 'Parser' }, next: null, can: [] })
  })

  it('follows a pause, a resume and a delete', async () => {
    const mock = await attached()
    const id = mock.mockSchedules.seed({ text: 'daily' })
    await vi.waitFor(() => expect(startByThemselves(state())).toBe(1))
    await state().actOnSchedule(id, 'pause')
    await vi.waitFor(() => expect(startByThemselves(state())).toBe(0))
    expect(texts()).toEqual(['daily'])
    await state().actOnSchedule(id, 'resume')
    await vi.waitFor(() => expect(startByThemselves(state())).toBe(1))
    await state().actOnSchedule(id, 'delete')
    await vi.waitFor(() => expect(texts()).toEqual([]))
  })

  it('no longer counts one whose time has passed for good', async () => {
    const mock = await attached()
    mock.mockSchedules.seed({ text: 'once', every: undefined, at: '2027-01-02 09:00', next: null })
    await vi.waitFor(() => expect(texts()).toEqual(['once']))
    expect(startByThemselves(state())).toBe(0)
  })
})

describe('the list is read', () => {
  const reads = (mock: MockPlatform) => {
    const list = mock.schedules.list
    let n = 0
    mock.schedules.list = () => (n++, list())
    return () => n
  }

  it('as the window comes up', async () => {
    const mock = new MockPlatform()
    mock.mockSchedules.seed({ text: 'daily' })
    await state().attach(mock)
    await vi.waitFor(() => expect(texts()).toEqual(['daily']))
  })

  it('again when a linked computer comes, goes, or is unlinked, as its schedules do', async () => {
    const mock = await attached()
    const box = { id: 'box', name: 'Box', status: 'connected', reach: { reachable: true } } as MachineInfo
    const read = reads(mock)
    let before = read()
    const heard = async () => {
      await vi.waitFor(() => expect(read()).toBeGreaterThan(before))
      before = read()
    }
    mock.emit({ type: 'machine_status', machine: { ...box, status: 'unreachable' } })
    await heard()
    mock.emit({ type: 'machine_status', machine: box })
    await heard()
    mock.emit({ type: 'machine_resync', machineId: 'box' })
    await heard()
  })

  it('but what was saved or deleted stands in it at once, however long that takes', async () => {
    const mock = await attached()
    const id = mock.mockSchedules.seed({ text: 'daily' })
    await vi.waitFor(() => expect(texts()).toEqual(['daily']))
    mock.schedules.list = () => new Promise(() => {})
    await state().saveSchedule({ text: 'weekly', projectId: 'p1', every: '0 9 * * 1' })
    expect(texts().sort()).toEqual(['daily', 'weekly'])
    await state().saveSchedule({ id, text: 'every day' })
    expect(texts().sort()).toEqual(['every day', 'weekly'])
    await state().actOnSchedule(id, 'delete')
    expect(texts()).toEqual(['weekly'])
  })
})

it('a read that began before a save or a delete does not undo it', async () => {
  const mock = await attached()
  const id = mock.mockSchedules.seed({ text: 'daily' })
  await vi.waitFor(() => expect(texts()).toEqual(['daily']))
  const list = mock.schedules.list
  const release: (() => void)[] = []
  mock.schedules.list = async () => {
    const then = await list()
    await new Promise<void>((done) => release.push(done))
    return then
  }
  const read = state().refreshSchedules()
  await vi.waitFor(() => expect(release).toHaveLength(1))
  await state().saveSchedule({ text: 'weekly', projectId: 'p1', every: '0 9 * * 1' })
  await state().actOnSchedule(id, 'delete')
  release[0]!()
  await vi.waitFor(() => expect(release).toHaveLength(2))
  expect(texts()).toEqual(['weekly'])
  release[1]!()
  await read
  expect(texts()).toEqual(['weekly'])
})

describe('a list that cannot be read', () => {
  it('keeps the rows it had and says why, until the next read', async () => {
    const mock = await attached()
    mock.mockSchedules.seed({ text: 'daily' })
    await vi.waitFor(() => expect(texts()).toEqual(['daily']))
    const list = mock.schedules.list
    mock.schedules.list = async () => {
      throw new Error('the disk is full')
    }
    await state().refreshSchedules()
    expect(state().schedules).toMatchObject({ trouble: 'the disk is full' })
    expect(texts()).toEqual(['daily'])
    mock.schedules.list = list
    await state().refreshSchedules()
    expect(state().schedules?.trouble).toBeUndefined()
  })

  it('says so on a host without schedules, and the timers of agents still stand in it', async () => {
    const mock = await attached()
    mock.schedules.list = async () => {
      throw new Error('Unknown method: schedules.list')
    }
    await state().refreshSchedules()
    mock.emit({ type: 'background_tasks', sessionId: 's1', live: [timer('a timer')] })
    await vi.waitFor(() => expect(texts()).toEqual(['a timer']))
    expect(state().schedules?.trouble).toContain('Unknown method')
  })
})

it('an act the host refuses is said, and one it refuses to save is for the form to say', async () => {
  await attached()
  await state().actOnSchedule('gone', 'pause')
  expect(state().toast).toMatch(/^Could not pause the schedule: There is no schedule gone/)
  await expect(state().saveSchedule({ id: 'gone', text: 'x', every: '0 9 * * *' })).rejects.toThrow('There is no schedule gone')
})

it('opening the clock’s list closes the Inbox, and closing it leaves the Inbox alone', () => {
  const open = () => [state().schedulesOpen, state().inboxOpen]
  state().toggleInbox(true)
  state().toggleSchedules()
  expect(open()).toEqual([true, false])
  state().toggleInbox(true)
  state().toggleSchedules(false)
  expect(open()).toEqual([false, true])
  state().toggleSchedules(false)
  expect(open()).toEqual([false, true])
})
