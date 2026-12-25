import { beforeEach, describe, expect, it } from 'vitest'
import { reportKey, type MachineInfo, type ReportEntry } from '@cc/protocol/client'
import { MockPlatform } from '@cc/platform/mock'
import { useStore } from './store.js'
import { reportOpen } from './navigation.js'
import { screenExists, screenOf } from './screens.js'
import { sameScreen } from './navHistory.js'
import { machineEvent } from './events/machines.js'
import { rereadFor } from './events/rereads.js'
import { resetStore } from './store.test-helpers.js'

beforeEach(resetStore)

const report = (id: string, modifiedAt: number) => ({ id, title: id, modifiedAt, path: `/home/you/Centralu/reports/${id}`, sessionId: null, projectId: null, machine: null, html: '<p>hi</p>' })

const box = (status: string) => ({ id: 'box', name: 'Box', status }) as unknown as MachineInfo

function withReports(): MockPlatform {
  const platform = new MockPlatform()
  platform.mockReports.write(report('2026-12-14-old', 1))
  platform.mockReports.write(report('2026-12-15-new', 2))
  useStore.setState({ platform })
  return platform
}

describe('the Report view', () => {
  it('opens on every report, newest first, and on one of them full size, each a screen of its own', async () => {
    withReports()
    useStore.getState().openReport(null)
    await expect.poll(() => useStore.getState().reports?.map((r) => r.id)).toEqual(['2026-12-15-new', '2026-12-14-old'])
    expect(screenOf(useStore.getState())).toEqual({ kind: 'report', id: null })
    useStore.getState().openReport('2026-12-14-old')
    expect(screenOf(useStore.getState())).toEqual({ kind: 'report', id: '2026-12-14-old' })
    expect(sameScreen({ kind: 'report', id: null }, { kind: 'report', id: '2026-12-14-old' })).toBe(false)
  })

  it('opens a report it knows, from its card or from the list, without asking for the list first (#3200)', async () => {
    const platform = withReports()
    const [entry] = await platform.reports.list()
    let asked = 0
    const list = platform.mockReports.reports.list
    platform.mockReports.reports.list = () => (asked++, list())
    useStore.getState().openReport('2026-12-15-new', entry)
    expect(reportOpen(useStore.getState())).toEqual(entry)
    useStore.getState().openReport('2026-12-14-old', entry)
    expect(reportOpen(useStore.getState())).toBeUndefined()
    expect(asked).toBe(1)
    await expect.poll(() => reportOpen(useStore.getState())?.id).toBe('2026-12-14-old')
    useStore.getState().openReport('2026-12-15-new')
    expect(asked).toBe(1)
    platform.mockReports.reportFiles.delete('2026-12-15-new')
    await useStore.getState().refreshReports()
    expect(useStore.getState().openReportId).toBeNull()
  })

  it('lists again when reports change once it has listed, and leaves a report that went for the grid', async () => {
    const platform = withReports()
    expect(rereadFor({ type: 'reports_changed' }, useStore.setState, useStore.getState)).toBe(true)
    expect(useStore.getState().reports).toBeNull()
    useStore.getState().openReport('2026-12-15-new')
    await expect.poll(() => useStore.getState().reports?.length).toBe(2)
    platform.mockReports.reportFiles.delete('2026-12-15-new')
    rereadFor({ type: 'reports_changed' }, useStore.setState, useStore.getState)
    await expect.poll(() => useStore.getState().reports?.length).toBe(1)
    expect(useStore.getState().openReportId).toBeNull()
  })

  it.each([
    ['reports change', () => rereadFor({ type: 'reports_changed' }, useStore.setState, useStore.getState)],
    ['a machine comes', () => machineEvent({ type: 'machine_status', machine: { id: 'box', name: 'Box', status: 'unreachable' } as unknown as MachineInfo }, useStore.setState, useStore.getState)],
  ])('lists again when %s while the first list is on its way (#3164)', async (_what, happens) => {
    const platform = withReports()
    const { reports } = platform.mockReports
    const list = reports.list
    const before = await list()
    let answer = (_: typeof before) => {}
    reports.list = () => new Promise((resolve) => (answer = resolve))
    useStore.getState().openReport(null)
    reports.list = list
    platform.mockReports.write(report('2026-12-16-late', 3))
    answer(before)
    happens()
    await expect.poll(() => useStore.getState().reports?.length).toBe(3)
  })

  it('takes a deleted report off at once, and keeps it with the reason when the Trash refuses', async () => {
    const platform = withReports()
    useStore.getState().openReport(null)
    await expect.poll(() => useStore.getState().reports?.length).toBe(2)
    expect(await useStore.getState().removeReport('2026-12-14-old')).toBeNull()
    expect(useStore.getState().reports?.map((r) => r.id)).toEqual(['2026-12-15-new'])
    platform.desktopFiles.removeReport = async () => ({ supported: false, reason: 'No trash here' })
    expect(await useStore.getState().removeReport('2026-12-15-new')).toBe('No trash here')
    expect(useStore.getState().reports?.map((r) => r.id)).toEqual(['2026-12-15-new'])
  })

  it('sees a report opened from its card change before the first list (#3200)', async () => {
    const platform = withReports()
    const [entry] = await platform.reports.list()
    useStore.getState().openReport('2026-12-15-new', entry)
    platform.mockReports.write(report('2026-12-15-new', 9))
    rereadFor({ type: 'reports_changed' }, useStore.setState, useStore.getState)
    await expect.poll(() => reportOpen(useStore.getState())?.modifiedAt).toBe(9)
  })

  it('keeps a report opened from its card while an older list comes in without it or as it was before, and leaves it once a later list has it no more (#3200)', async () => {
    const platform = withReports()
    const { reports } = platform.mockReports
    const answers: ((list: ReportEntry[]) => void)[] = []
    const before = await reports.list()
    platform.mockReports.write(report('2026-12-15-new', 9))
    const [entry] = await reports.list()
    reports.list = () => new Promise((resolve) => answers.push(resolve))
    const open = () => reportOpen(useStore.getState())?.modifiedAt
    const answer = async (n: number, list: ReportEntry[]) => {
      answers[n]!(list)
      await new Promise((done) => setImmediate(done))
    }

    useStore.getState().openReport(null)
    useStore.getState().openReport('2026-12-15-new', entry)
    await answer(0, before.slice(1))
    expect(open()).toBe(9)

    void useStore.getState().refreshReports()
    useStore.getState().openReport(null)
    useStore.getState().openReport('2026-12-15-new', { ...entry! })
    await answer(1, before)
    expect(open()).toBe(9)

    void useStore.getState().refreshReports()
    await answer(3, [entry!])
    await answer(2, before.slice(1))
    expect(open()).toBe(9)

    void useStore.getState().refreshReports()
    await answer(4, before.slice(1))
    expect(useStore.getState().openReportId).toBeNull()
  })

  it('opens a report from its card at once when the last list does not have it yet (#3200)', async () => {
    const platform = withReports()
    await useStore.getState().refreshReports()
    platform.mockReports.write(report('2026-12-16-late', 3))
    const [entry] = await platform.reports.list()
    platform.mockReports.reports.list = () => new Promise(() => {})
    useStore.getState().openReport('2026-12-16-late', entry)
    expect(reportOpen(useStore.getState())?.id).toBe('2026-12-16-late')
  })

  it('lists the reports left after one opened from its card is deleted before the first list (#3200)', async () => {
    const platform = withReports()
    const [entry] = await platform.reports.list()
    useStore.getState().openReport('2026-12-15-new', entry)
    expect(await useStore.getState().removeReport('2026-12-15-new')).toBeNull()
    await expect.poll(() => useStore.getState().reports?.map((r) => r.id)).toEqual(['2026-12-14-old'])
  })

  it('says the reports could not be read, never that there are none, and takes a report already gone as deleted', async () => {
    const platform = withReports()
    const list = platform.mockReports.reports.list
    platform.mockReports.reports.list = async () => {
      throw new Error('Not connected')
    }
    useStore.getState().openReport(null)
    await expect.poll(() => useStore.getState().reportsTrouble).toBe('Could not load the reports: Not connected')
    expect(useStore.getState().reports).toBeNull()
    platform.mockReports.reports.list = list
    await useStore.getState().refreshReports()
    expect(useStore.getState().reportsTrouble).toBeNull()
    platform.desktopFiles.removeReport = async () => {
      throw new Error('This report is gone')
    }
    expect(await useStore.getState().removeReport('2026-12-14-old')).toBeNull()
    expect(useStore.getState().reports?.map((r) => r.id)).toEqual(['2026-12-15-new'])
  })

  it("keeps a linked machine's report apart from this one's of the same name, and lists again when a machine comes or goes (#2919)", async () => {
    const platform = withReports()
    platform.mockReports.write({ ...report('2026-12-15-new', 3), machine: 'box' })
    useStore.getState().openReport(null)
    await expect.poll(() => useStore.getState().reports?.map(reportKey)).toEqual(['box/2026-12-15-new', '2026-12-15-new', '2026-12-14-old'])
    useStore.getState().openReport('box/2026-12-15-new')
    expect(screenOf(useStore.getState())).toEqual({ kind: 'report', id: 'box/2026-12-15-new' })
    expect(screenExists(useStore.getState(), { kind: 'report', id: 'box/2026-12-15-new' })).toBe(true)
    expect(screenExists(useStore.getState(), { kind: 'report', id: 'box/2026-12-14-old' })).toBe(false)
    await useStore.getState().refreshReports()
    expect(useStore.getState().openReportId).toBe('box/2026-12-15-new')
    platform.mockReports.reportFiles.delete('box/2026-12-15-new')
    machineEvent({ type: 'machine_status', machine: box('unreachable') }, useStore.setState, useStore.getState)
    await expect.poll(() => useStore.getState().reports?.map(reportKey)).toEqual(['2026-12-15-new', '2026-12-14-old'])
    expect(useStore.getState().openReportId).toBe('box/2026-12-15-new')
  })

  it("keeps a linked machine's report open while a list comes without it, and leaves it once the machine is no longer linked (#3220)", async () => {
    const platform = withReports()
    useStore.setState({ machines: { box: box('connected') } })
    const theirs = { ...report('2026-12-15-new', 3), machine: 'box' }
    useStore.getState().openReport(reportKey(theirs), theirs)
    const shown = () => reportOpen(useStore.getState())?.modifiedAt
    for (let read = 0; read < 2; read++) {
      await useStore.getState().refreshReports()
      expect(useStore.getState().reports?.map(reportKey)).toEqual(['2026-12-15-new', '2026-12-14-old'])
      expect(shown()).toBe(3)
    }
    platform.mockReports.write({ ...theirs, modifiedAt: 5 })
    await useStore.getState().refreshReports()
    expect(shown()).toBe(5)
    platform.mockReports.reportFiles.delete(reportKey(theirs))
    useStore.setState({ machines: {} })
    await useStore.getState().refreshReports()
    expect(useStore.getState().openReportId).toBeNull()
  })

  it('says to update when the host does not know reports', async () => {
    const platform = withReports()
    platform.mockReports.reports.list = async () => {
      throw new Error('Unknown method: reports.list')
    }
    useStore.getState().openReport(null)
    await expect.poll(() => useStore.getState().reportsTrouble).toBe('Update Centralu to see reports')
    expect(useStore.getState().reports).toBeNull()
  })
})
