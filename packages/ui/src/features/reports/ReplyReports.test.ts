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

  it('are asked for only while the list may show them: all before it is read, then those it holds, again when another computer has one of the name', () => {
    const [a, gone] = ['/r/reports/2026-12-24-a/index.html', 'reports/2026-12-24-gone/index.html']
    const here = entry('2026-12-24-a')
    const other = entry('2026-12-24-other')
    expect(linksWorthAsking([a, gone], null).links).toEqual([a, gone])
    expect(linksWorthAsking([a, gone], [here]).links).toEqual([a])
    expect(linksWorthAsking([gone], [here, other])).toEqual(linksWorthAsking([gone], []))
    expect(linksWorthAsking([a], [here, other])).toEqual(linksWorthAsking([a], [here]))
    expect(linksWorthAsking([a], [here, { ...here, machine: 'box' }]).listedAs).not.toBe(linksWorthAsking([a], [here]).listedAs)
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
