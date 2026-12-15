import { describe, expect, it } from 'vitest'
import type { ReportEntry } from '@cc/protocol/client'
import { createMockPlatform } from '@cc/platform/mock'
import { ReportPreviews, reportPostOf } from './previews.js'
import { withLeaving } from './ReportView.jsx'

const entry = (id: string, modifiedAt: number): ReportEntry => ({ id, title: id, modifiedAt, path: `/r/${id}`, sessionId: null, projectId: null, machine: null })

describe('a post from a report frame', () => {
  it('is a link or a preview with a string, and anything else is nothing', () => {
    expect(reportPostOf({ centraluReport: { kind: 'link', href: 'https://a.example' } })).toEqual({ kind: 'link', href: 'https://a.example' })
    expect(reportPostOf({ centraluReport: { kind: 'preview', png: 'AAAA' } })).toEqual({ kind: 'preview', png: 'AAAA' })
    for (const bad of [null, 'x', {}, { centraluReport: null }, { centraluReport: { kind: 'link', href: 1 } }, { centraluReport: { kind: 'run', href: 'x' } }]) {
      expect(reportPostOf(bad)).toBeNull()
    }
  })
})

describe('report previews', () => {
  it('shows a kept preview, queues a report without one for a capture, and shows the capture once it comes', async () => {
    const platform = createMockPlatform()
    platform.mockReports.previews.set('2026-12-15-kept', 'S0VQVA==')
    const previews = new ReportPreviews()
    const kept = entry('2026-12-15-kept', 1)
    const fresh = entry('2026-12-15-fresh', 2)
    const told: number[] = []
    previews.subscribe(() => told.push(told.length))
    previews.want(platform, kept)
    previews.want(platform, fresh)
    previews.want(platform, fresh)
    await expect.poll(() => previews.urlOf(kept)).toBe('data:image/png;base64,S0VQVA==')
    await expect.poll(() => previews.next()).toEqual(fresh)
    expect(previews.urlOf(fresh)).toBeNull()
    previews.put(fresh, 'RlJFU0g=')
    expect(previews.urlOf(fresh)).toBe('data:image/png;base64,RlJFU0g=')
    expect(previews.urlOf({ ...fresh, modifiedAt: 3 })).toBeNull()
    expect(previews.next()).toBeNull()
  })
})

describe('the capture host', () => {
  it('is the first of the screens that can capture, and the next one once it goes', () => {
    const previews = new ReportPreviews()
    const grid = Symbol('grid')
    const reply = Symbol('reply')
    const leaveGrid = previews.host(grid)
    previews.host(reply)
    expect([previews.capturing(grid), previews.capturing(reply)]).toEqual([true, false])
    leaveGrid()
    expect(previews.capturing(reply)).toBe(true)
  })
})

describe('the report grid', () => {
  it('keeps a report that went in its place, leaving, newest first', () => {
    const a = entry('2026-12-15-a', 3)
    const b = entry('2026-12-15-b', 2)
    const c = entry('2026-12-15-c', 1)
    expect(withLeaving([a, c], [b]).map((x) => [x.report.id, x.leaving])).toEqual([
      ['2026-12-15-a', false],
      ['2026-12-15-b', true],
      ['2026-12-15-c', false],
    ])
    expect(withLeaving([a], [a]).map((x) => x.leaving)).toEqual([false])
  })

  it("keeps a linked machine's report's preview apart from this one's of the same name, asks that machine for it, and keeps both cards through a re-list (#2919)", async () => {
    const platform = createMockPlatform()
    platform.mockReports.write({ ...entry('2026-12-15-gpu', 1), html: '' })
    platform.mockReports.write({ ...entry('2026-12-15-gpu', 1), machine: 'box', html: '' })
    platform.mockReports.previews.set('box/2026-12-15-gpu', 'Qk9Y')
    const previews = new ReportPreviews()
    const here = entry('2026-12-15-gpu', 1)
    const onBox = { ...here, machine: 'box' }
    previews.want(platform, onBox)
    previews.want(platform, here)
    await expect.poll(() => previews.urlOf(onBox)).toBe('data:image/png;base64,Qk9Y')
    await expect.poll(() => previews.next()).toEqual(here)
    expect(previews.urlOf(here)).toBeNull()
    previews.put(here, 'SEVSRQ==')
    expect([previews.urlOf(here), previews.urlOf(onBox)]).toEqual(['data:image/png;base64,SEVSRQ==', 'data:image/png;base64,Qk9Y'])
    expect(withLeaving([here, onBox], [onBox]).map((r) => r.leaving)).toEqual([false, false])
    expect(withLeaving([here], [onBox]).map((r) => [r.report.machine, r.leaving])).toEqual([[null, false], ['box', true]])
  })
})
