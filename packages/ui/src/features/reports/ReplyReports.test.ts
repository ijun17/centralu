import { describe, expect, it, vi } from 'vitest'
import { MockPlatform } from '@cc/platform/mock'
import type { ReportEntry } from '@cc/protocol/client'
import { knownLinks, linkedOnce, linksWorthAsking, resolveLinks, stillListed } from './ReplyReports.jsx'

const entry = (id: string): ReportEntry => ({ id, title: id, modifiedAt: 1, path: `/r/${id}`, sessionId: 's1', projectId: null, machine: null })

describe('the reports under a reply', () => {
  it('are one card per report, in the order the reply names them, without the links the host refused', () => {
    expect(linkedOnce([entry('b'), null, entry('a'), entry('b')]).map((r) => r.id)).toEqual(['b', 'a'])
  })

  it("show the listed copy of each linked report, a linked machine's apart from this one's of the same name, and none that went (#2919)", () => {
    const here = entry('a')
    const onBox = { ...entry('a'), title: 'on box', machine: 'box' }
    expect(stillListed([onBox], [here, onBox]).map((r) => r.title)).toEqual(['on box'])
    expect(stillListed([onBox], [here])).toEqual([])
    expect(stillListed([onBox], null)).toEqual([onBox])
  })

  it('are asked for only while the list may show them: all before it is read, then those it holds, a file address by the name it stands for', () => {
    const [a, gone] = ['/r/reports/2026-12-24-a/index.html', 'reports/2026-12-24-gone/index.html']
    const encoded = 'file:///C:/r/reports/2026-12-24-%EA%B0%80%20b/index.html'
    expect(linksWorthAsking([a, gone, encoded], null)).toEqual([a, gone, encoded])
    expect(linksWorthAsking([a, gone, encoded], [entry('2026-12-24-a'), entry('2026-12-24-가 b')])).toEqual([a, encoded])
    expect(linksWorthAsking(['file:///r/reports/2026-12-24-%zz/index.html'], [entry('2026-12-24-a')])).toEqual([])
  })

  it('ask the host once per link a reply shown again names, and again for a link it refused, whose report may come later', async () => {
    const platform = new MockPlatform()
    const resolve = vi.spyOn(platform.reports, 'resolve').mockImplementation(async ({ path }) => (path === '/r/a/index.html' ? entry('a') : null))
    const written = ['/r/a/index.html', '/r/later/index.html']
    expect(knownLinks('s-cache', written)).toBeNull()
    expect((await resolveLinks(platform, 's-cache', written)).map((r) => r.id)).toEqual(['a'])
    expect((await resolveLinks(platform, 's-cache', written)).map((r) => r.id)).toEqual(['a'])
    expect(resolve.mock.calls.map(([{ path }]) => path)).toEqual([...written, '/r/later/index.html'])
    expect(knownLinks('s-cache', ['/r/a/index.html'])?.map((r) => r.id)).toEqual(['a'])
    expect(knownLinks('another', ['/r/a/index.html'])).toBeNull()
  })

  it('are known once one way to write each of them opened, though the host refused another', async () => {
    const platform = new MockPlatform()
    vi.spyOn(platform.reports, 'resolve').mockImplementation(async ({ path }) => (path === '/r/reports/2026-12-24-a/index.html' ? entry('a') : null))
    const [opens, dead, other] = ['/r/reports/2026-12-24-a/index.html', 'reports/2026-12-24-a/index.html', '/r/reports/2026-12-24-b/index.html']
    await resolveLinks(platform, 's-dead', [opens, dead, other])
    expect(knownLinks('s-dead', [opens, dead])?.map((r) => r.id)).toEqual(['a'])
    expect(knownLinks('s-dead', [opens, dead, other])).toBeNull()
  })
})
