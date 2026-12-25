import { describe, expect, it } from 'vitest'
import type { ReportEntry } from '@cc/protocol/client'
import { createMockPlatform } from '@cc/platform/mock'
import { images } from '../../store/images.js'
import { ReportPreviews, reportPostOf, shotKey } from './previews.js'
import { matchesSearch, withLeaving } from './ReportView.jsx'

const entry = (id: string, modifiedAt: number): ReportEntry => ({ id, title: id, modifiedAt, path: `/r/${id}`, sessionId: null, projectId: null, machine: null })

const shown = (r: ReportEntry) => images.shown(shotKey(r))
const drawn = { ok: true, url: expect.stringMatching(/^blob:/) }

describe('a post from a report frame', () => {
  it('is a link, or a preview with a string or with none when it failed, and anything else is nothing', () => {
    expect(reportPostOf({ centraluReport: { kind: 'link', href: 'https://a.example' } })).toEqual({ kind: 'link', href: 'https://a.example' })
    expect(reportPostOf({ centraluReport: { kind: 'preview', png: 'AAAA' } })).toEqual({ kind: 'preview', png: 'AAAA' })
    expect(reportPostOf({ centraluReport: { kind: 'preview', png: null } })).toEqual({ kind: 'preview', png: null })
    for (const bad of [null, 'x', {}, { centraluReport: null }, { centraluReport: { kind: 'link', href: 1 } }, { centraluReport: { kind: 'preview' } }, { centraluReport: { kind: 'run', href: 'x' } }]) {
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
    await expect.poll(() => shown(kept)).toMatchObject(drawn)
    await expect.poll(() => previews.next()).toEqual(fresh)
    expect(shown(fresh)).toBeNull()
    previews.put(fresh, 'RlJFU0g=')
    expect(shown(fresh)).toMatchObject(drawn)
    expect(shown({ ...fresh, modifiedAt: 3 })).toBeNull()
    expect(previews.next()).toBeNull()
  })
})

describe('a report whose capture failed', () => {
  it('is not captured again, and a preview let go to make room is asked for again', async () => {
    const platform = createMockPlatform()
    const previews = new ReportPreviews()
    const failed = entry('2026-12-15-failed', 1)
    const again = entry('2026-12-15-again', 1)
    previews.want(platform, failed)
    await expect.poll(() => previews.next()).toEqual(failed)
    previews.done(failed)
    previews.want(platform, failed)
    previews.want(platform, again)
    await expect.poll(() => previews.next()).toEqual(again)
    previews.put(again, 'QUdBSU4=')
    platform.mockReports.previews.set(again.id, 'QUdBSU4=')
    images.put('something larger', { ok: true, mime: 'image/png', data: 'A'.repeat(48 * 1024 * 1024) })
    expect(shown(again)).toBeNull()
    previews.want(platform, again)
    await expect.poll(() => shown(again)).toMatchObject(drawn)
    expect(previews.next()).toBeNull()
  })
})

describe('a preview that could not be asked for', () => {
  it('is asked for again when its card comes back, though its capture failed too', async () => {
    const platform = createMockPlatform()
    const away = entry('2026-12-15-away', 1)
    platform.mockReports.previews.set(away.id, 'S0VQVA==')
    const ask = platform.reports.preview
    platform.reports.preview = () => Promise.reject(new Error('Studio is not reachable right now'))
    const previews = new ReportPreviews()
    previews.want(platform, away)
    await expect.poll(() => previews.next()).toEqual(away)
    previews.done(away)
    platform.reports.preview = ask
    previews.want(platform, away)
    await expect.poll(() => shown(away)).toMatchObject(drawn)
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

  it('finds a report whose title and project hold every typed word, however they are written', () => {
    const found = (typed: string, project: string | null = 'Atlas') => matchesSearch('GPU memory, 한글 보고서', project, typed)
    for (const typed of ['', '  ', 'memory', 'atlas', 'ATLAS  gpu ', '한글', '한글'.normalize('NFD'), 'ㅎ', '하']) expect(found(typed), typed).toBe(true)
    for (const typed of ['disk', 'gpu disk', 'memoryatlas', '한국']) expect(found(typed), typed).toBe(false)
    expect(matchesSearch('Plan', '한글'.normalize('NFD'), '한글')).toBe(true)
    expect([found('gpu', null), found('atlas', null), found('null', null)]).toEqual([true, false, false])
  })

  it('keeps a Korean name found through every step of typing it', () => {
    for (const steps of ['ㅎ 하 한 하느 하늘', 'ㅎ 호 회 횡 회으 회의', 'ㄷ 다 달 닭 달갸 달걀', 'ㅇ 우 워 원 원이 원인']) {
      const typed = steps.split(' ')
      for (const step of typed) expect(matchesSearch(typed.at(-1)!, null, step), step).toBe(true)
    }
    expect(matchesSearch('하늘', null, '학')).toBe(false)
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
    await expect.poll(() => shown(onBox)).toMatchObject(drawn)
    await expect.poll(() => previews.next()).toEqual(here)
    expect(shown(here)).toBeNull()
    previews.put(here, 'SEVSRQ==')
    expect(shown(here)).toMatchObject(drawn)
    expect(shown(here)).not.toEqual(shown(onBox))
    expect(withLeaving([here, onBox], [onBox]).map((r) => r.leaving)).toEqual([false, false])
    expect(withLeaving([here], [onBox]).map((r) => [r.report.machine, r.leaving])).toEqual([[null, false], ['box', true]])
  })
})
