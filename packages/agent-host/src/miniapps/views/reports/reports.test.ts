import { afterEach, describe, expect, it } from 'vitest'
import { Store } from '../../../dev-services/store.js'
import { memoryOs, type MemoryOs } from '../../../os/memory.js'
import type { OsFamily } from '../../../os/rules.js'
import { REPORT_MAX_BYTES, reportTitle } from './report-files.js'
import { DECLARATIONS } from '../../rpc/rpc.js'
import { LinkedReportPages } from './linked-reports.js'
import { Reports } from './reports.js'
import { isPreviewPng, ReportPreviews } from './report-previews.js'
import { CAPTURE_SCRIPT, LINK_RELAY_SCRIPT } from './report-scripts.js'
import { isReportName, writtenReports } from '@cc/protocol'

const ORIGIN = 'tauri://localhost'

function writtenAt(os: MemoryOs, written: string): string {
  if (written.startsWith('file:')) return os.paths.fromFileUrl(written)
  if (written.startsWith('~/')) return os.paths.path.join(os.env.home, written.slice(2))
  return os.paths.path.resolve(os.paths.path.join(os.env.home, 'work'), written)
}

function png(width: number, height: number): string {
  const b = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0)
  b.writeUInt32BE(13, 8)
  b.write('IHDR', 12, 'latin1')
  b.writeUInt32BE(width, 16)
  b.writeUInt32BE(height, 20)
  return b.toString('base64')
}

type Rig = { os: MemoryOs; store: Store; reports: Reports; root: string; changes: number[]; named: Set<string>; live: Set<string>; linkedDocs: Map<string, string>; linkedAsked: unknown[] }

let stores: Store[] = []

afterEach(() => {
  for (const s of stores) s.close()
  stores = []
})

function rig(as: OsFamily): Rig {
  const os = memoryOs({ as })
  const store = new Store()
  stores.push(store)
  const root = os.paths.path.join(os.env.home, 'Centralu', 'reports')
  const named = new Set<string>()
  const live = new Set(['s1', 's2'])
  const changes: number[] = []
  const linkedDocs = new Map<string, string>()
  const linkedAsked: unknown[] = []
  const call = async (method: string, params: unknown) => {
    linkedAsked.push({ method, params })
    const { id, machine } = params as { id: string; machine: string }
    const html = linkedDocs.get(`${machine}/${id}`)
    return html === undefined ? { html: null, refused: 'gone' } : { html, refused: null }
  }
  const reports = new Reports({
    os,
    root,
    links: store.reportLinks,
    previews: new ReportPreviews(os, os.paths.path.join(os.env.home, '.centralu', 'report-previews')),
    liveSession: (id) => live.has(id),
    sessionProject: (id) => (live.has(id) ? { projectId: id === 's1' ? 'p1' : null } : null),
    repliesName: (_id, written) => named.has(written),
    writtenPath: (id, written) => (live.has(id) ? writtenAt(os, written) : null),
    page: (html, hostOrigin, scripts) => ({ csp: 'isolated', body: JSON.stringify({ html, hostOrigin, scripts }) }),
    allowedOrigins: [ORIGIN],
    hostPort: () => 4100,
    secret: 'S'.repeat(43),
    changed: () => changes.push(os.clock.now()),
    linked: new LinkedReportPages(call, () => os.clock.now()),
  })
  return { os, store, reports, root, changes, named, live, linkedDocs, linkedAsked }
}

function write(r: Rig, id: string, html: string): string {
  const folder = r.os.paths.path.join(r.root, id)
  r.os.files.mkdirSync(folder, { recursive: true })
  const file = r.os.paths.path.join(folder, 'index.html')
  r.os.files.writeFileSync(file, html)
  return file
}

describe.each(['posix', 'windows'] as const)('reports on %s', (as) => {
  it('lists each dated folder holding an index.html, newest first, titled by its <title>, and nothing else in the folder', async () => {
    const r = rig(as)
    write(r, '2026-12-14-older', '<title>Older &amp; wiser</title>')
    await r.os.clock.advance(1000)
    write(r, '2026-12-15-gpu-memory', '<html><head><title>\n GPU   memory </title></head></html>')
    write(r, 'not-a-report', '<title>x</title>')
    r.os.files.mkdirSync(r.os.paths.path.join(r.root, '2026-12-15-empty'), { recursive: true })
    r.os.files.writeFileSync(r.os.paths.path.join(r.root, '2026-12-15-a-file'), 'x')
    const listed = r.reports.list()
    expect(listed.map((e) => [e.id, e.title])).toEqual([
      ['2026-12-15-gpu-memory', 'GPU memory'],
      ['2026-12-14-older', 'Older & wiser'],
    ])
    expect(listed[0]!.path).toBe(r.os.paths.path.join(r.root, '2026-12-15-gpu-memory'))
  })

  it('skips a report folder or an index.html that is a link', () => {
    const r = rig(as)
    const real = write(r, '2026-12-15-real', '<title>Real</title>')
    r.os.files.mkdirSync(r.os.paths.path.join(r.root, '2026-12-15-file-link'))
    r.os.files.symlinkSync(real, r.os.paths.path.join(r.root, '2026-12-15-file-link', 'index.html'))
    r.os.files.symlinkSync(r.os.paths.path.join(r.root, '2026-12-15-real'), r.os.paths.path.join(r.root, '2026-12-15-folder-link'), 'dir')
    expect(r.reports.list().map((e) => e.id)).toEqual(['2026-12-15-real'])
    expect(r.reports.frame('2026-12-15-folder-link', ORIGIN)).toEqual({ url: null, refused: 'gone' })
    expect(() => r.reports.folder('2026-12-15-file-link')).toThrow('This report is gone')
  })

  it('records the session whose reply links a report, first one only, and keeps its project once the session is gone', () => {
    const r = rig(as)
    const file = write(r, '2026-12-15-plan', '<h1>The <em>plan</em></h1>')
    r.reports.noteReply('s1', `Done: [the plan](${file}) and again ${file}.`)
    r.reports.noteReply('s2', `See ${file}`)
    expect(r.reports.list()[0]).toMatchObject({ id: '2026-12-15-plan', title: 'The plan', sessionId: 's1', projectId: 'p1' })
    r.live.delete('s1')
    expect(r.reports.list()[0]).toMatchObject({ sessionId: null, projectId: 'p1' })
  })

  it('takes a link only when it names this machine\'s reports folder, as ~, a relative path or a file URL', () => {
    const r = rig(as)
    write(r, '2026-12-15-a', '')
    write(r, '2026-12-15-b', '')
    write(r, '2026-12-15-c', '')
    const elsewhere = r.os.paths.path.join(r.os.env.home, 'other', 'reports', '2026-12-15-a', 'index.html')
    r.reports.noteReply('s2', `[x](${elsewhere})`)
    expect(r.reports.list().every((e) => e.sessionId === null)).toBe(true)
    const url = r.os.paths.toFileUrl(r.os.paths.path.join(r.root, '2026-12-15-c', 'index.html')).href
    r.reports.noteReply('s2', `[a](~/Centralu/reports/2026-12-15-a/index.html) [b](../Centralu/reports/2026-12-15-b/index.html) [c](${url})`)
    expect(r.reports.list().map((e) => e.sessionId)).toEqual(['s2', 's2', 's2'])
  })

  it('resolves a report a reply names only when that reply names it, and links it then', () => {
    const r = rig(as)
    const file = write(r, '2026-12-15-plan', '<title>Plan</title>')
    expect(r.reports.resolve('s1', file)).toBeNull()
    r.named.add(file)
    expect(r.reports.resolve('s1', file)).toMatchObject({ id: '2026-12-15-plan', title: 'Plan', sessionId: 's1', projectId: 'p1' })
    const other = r.os.paths.path.join(r.os.env.home, 'notes', 'index.html')
    r.named.add(other)
    expect(r.reports.resolve('s1', other)).toBeNull()
    expect(r.reports.resolve('gone', file)).toBeNull()
  })

  it('gives a frame address only to an allowed window origin, behind the secret, and serves the report isolated', async () => {
    const r = rig(as)
    write(r, '2026-12-15-plan', '<script>parent.postMessage(1, "*")</script><p>hi</p>')
    expect(() => r.reports.frame('2026-12-15-plan', 'http://evil.example')).toThrow('cannot be shown from origin')
    const { url } = r.reports.frame('2026-12-15-plan', ORIGIN)
    expect(url).toBe(`http://127.0.0.1:4100/${'S'.repeat(43)}/reports/2026-12-15-plan/?host=${encodeURIComponent(ORIGIN)}`)
    const route = r.reports.routes[0]!
    const serve = (host: string | null, id = '2026-12-15-plan') =>
      route.handle({ method: 'GET', path: `/reports/${encodeURIComponent(id)}/`, query: new URLSearchParams(host ? { host } : {}), headers: {}, params: [encodeURIComponent(id)] })
    const page = await serve(ORIGIN)
    expect(page?.headers?.['Content-Security-Policy']).toBe('isolated')
    const body = String(page?.body)
    expect(JSON.parse(body)).toMatchObject({ html: '<script>parent.postMessage(1, "*")</script><p>hi</p>', hostOrigin: ORIGIN })
    expect(await serve('http://evil.example')).toBeNull()
    expect(await serve(null)).toBeNull()
    expect(await serve(ORIGIN, '../2026-12-15-plan')).toBeNull()
  })

  it("serves a linked machine's report from this host's own isolated page, fetched once for the frame and its load, and says when it is gone (#2919)", async () => {
    const r = rig(as)
    r.linkedDocs.set('m1/2026-12-15-plan', '<p>from m1</p>')
    await expect(r.reports.linkedFrame('m1', '2026-12-15-plan', 'http://evil.example')).rejects.toThrow('cannot be shown from origin')
    const { url } = await r.reports.linkedFrame('m1', '2026-12-15-plan', ORIGIN)
    expect(url).toBe(`http://127.0.0.1:4100/${'S'.repeat(43)}/reports/2026-12-15-plan/?host=${encodeURIComponent(ORIGIN)}&machine=m1`)
    const route = r.reports.routes[0]!
    const serve = () =>
      route.handle({ method: 'GET', path: '/reports/2026-12-15-plan/', query: new URLSearchParams({ host: ORIGIN, machine: 'm1' }), headers: {}, params: ['2026-12-15-plan'] })
    expect(JSON.parse(String((await serve())?.body))).toMatchObject({ html: '<p>from m1</p>', hostOrigin: ORIGIN })
    expect(r.linkedAsked).toHaveLength(1)
    await r.os.clock.advance(16_000)
    r.linkedDocs.delete('m1/2026-12-15-plan')
    expect(await serve()).toBeNull()
    expect(await r.reports.linkedFrame('m1', '2026-12-15-plan', ORIGIN)).toEqual({ url: null, refused: 'gone' })
    expect(r.linkedAsked).toHaveLength(3)
  })

  it('answers reports.frame with a machine from that machine, and without one from this computer (#2919)', async () => {
    const r = rig(as)
    write(r, '2026-12-15-plan', '<p>here</p>')
    r.linkedDocs.set('m1/2026-12-15-plan', '<p>from m1</p>')
    const frame = DECLARATIONS.find((d) => d.method === 'reports.frame')!
    const ask = (params: object) => frame.handler(params as never, { reports: r.reports } as never)
    expect(await ask({ id: '2026-12-15-plan', hostOrigin: ORIGIN, machine: 'm1' })).toMatchObject({ url: expect.stringContaining('&machine=m1') })
    expect(r.linkedAsked).toHaveLength(1)
    expect(await ask({ id: '2026-12-15-plan', hostOrigin: ORIGIN })).toMatchObject({ url: expect.not.stringContaining('machine') })
    expect(r.linkedAsked).toHaveLength(1)
  })

  it('hands its own report to the hub that asks, or why not', async () => {
    const r = rig(as)
    write(r, '2026-12-15-plan', '<p>hi</p>')
    write(r, '2026-12-15-big', 'x'.repeat(REPORT_MAX_BYTES + 1))
    expect(await r.reports.documentHtml('2026-12-15-plan')).toEqual({ html: '<p>hi</p>', refused: null })
    expect(await r.reports.documentHtml('2026-12-15-big')).toEqual({ html: null, refused: 'too_large' })
    expect(await r.reports.documentHtml('2026-12-15-none')).toEqual({ html: null, refused: 'gone' })
  })

  it('does not serve a report over the size cap', async () => {
    const r = rig(as)
    write(r, '2026-12-15-big', 'x'.repeat(REPORT_MAX_BYTES + 1))
    const route = r.reports.routes[0]!
    const page = await route.handle({ method: 'GET', path: '/reports/2026-12-15-big/', query: new URLSearchParams({ host: ORIGIN }), headers: {}, params: ['2026-12-15-big'] })
    expect(page).toBeNull()
    expect(r.reports.frame('2026-12-15-big', ORIGIN)).toEqual({ url: null, refused: 'too_large' })
  })

  it('says once that reports changed after a burst of writes, also when the folder is made after the first look', async () => {
    const r = rig(as)
    r.os.files.mkdirSync(r.os.paths.path.join(r.os.env.home, 'Centralu'), { recursive: true })
    expect(r.reports.list()).toEqual([])
    write(r, '2026-12-15-a', '<title>A</title>')
    await r.os.clock.advance(1000)
    write(r, '2026-12-15-b', '<title>B</title>')
    write(r, '2026-12-15-b', '<title>B2</title>')
    await r.os.clock.advance(1000)
    expect(r.changes.length).toBe(2)
    expect(r.reports.list().map((e) => e.title)).toEqual(['B2', 'A'])
  })

  it('lets go of the folder\'s watcher once the folder is deleted, so a watcher that keeps firing starves nothing', async () => {
    const r = rig(as)
    const listeners = new Map<string, (event: 'rename' | 'change', name: string | null) => void>()
    const watch = r.os.files.watch.bind(r.os.files)
    r.os.files.watch = (path, options, listener) => {
      listeners.set(path, listener)
      return watch(path, options, listener)
    }
    write(r, '2026-12-15-a', '<title>A</title>')
    expect(r.reports.list()).toHaveLength(1)
    r.os.files.rmSync(r.root, { recursive: true })
    const spinning = listeners.get(r.root)
    for (let i = 0; i < 20; i++) {
      spinning?.('rename', null)
      await r.os.clock.advance(100)
    }
    expect(r.changes.length).toBe(1)
  })

  it('takes no notice of other files written beside the folder it waits for', async () => {
    const r = rig(as)
    expect(r.reports.list()).toEqual([])
    r.os.files.writeFileSync(r.os.paths.path.join(r.os.env.home, '.tool.json'), '{}')
    await r.os.clock.advance(1000)
    expect(r.changes).toEqual([])
    r.os.files.mkdirSync(r.os.paths.path.join(r.os.env.home, 'Centralu'))
    r.os.files.writeFileSync(r.os.paths.path.join(r.os.env.home, 'Centralu', 'notes.txt'), 'x')
    await r.os.clock.advance(1000)
    expect(r.changes.length).toBe(1)
  })

  it('keeps saying when reports change after the folder is deleted and made again, and when even its parent is made later', async () => {
    const r = rig(as)
    expect(r.reports.list()).toEqual([])
    write(r, '2026-12-15-a', '<title>A</title>')
    await r.os.clock.advance(1000)
    expect(r.changes.length).toBe(1)
    r.os.files.rmSync(r.root, { recursive: true })
    await r.os.clock.advance(1000)
    expect(r.changes.length).toBe(2)
    write(r, '2026-12-15-b', '<title>B</title>')
    await r.os.clock.advance(1000)
    expect(r.changes.length).toBe(3)
    write(r, '2026-12-15-c', '<title>C</title>')
    await r.os.clock.advance(1000)
    expect(r.changes.length).toBe(4)
    r.reports.close()
    write(r, '2026-12-15-d', '<title>D</title>')
    await r.os.clock.advance(1000)
    expect(r.changes.length).toBe(4)
  })

  it('keeps a captured preview for the report as it is, and drops it once the report changes or goes', async () => {
    const r = rig(as)
    write(r, '2026-12-15-plan', '<title>Plan</title>')
    const [entry] = r.reports.list()
    expect(r.reports.preview('2026-12-15-plan')).toEqual({ png: null })
    expect(r.reports.savePreview('2026-12-15-plan', entry!.modifiedAt, png(640, 400))).toEqual({ saved: true })
    expect(r.reports.preview('2026-12-15-plan')).toEqual({ png: png(640, 400) })
    expect(r.reports.savePreview('2026-12-15-plan', entry!.modifiedAt, png(640, 401))).toEqual({ saved: false })
    expect(r.reports.savePreview('2026-12-15-plan', entry!.modifiedAt, Buffer.from('<svg/>').toString('base64'))).toEqual({ saved: false })
    expect(r.reports.savePreview('2026-12-15-plan', entry!.modifiedAt - 1, png(640, 400))).toEqual({ saved: false })
    await r.os.clock.advance(1000)
    write(r, '2026-12-15-plan', '<title>Plan, again</title>')
    expect(r.reports.preview('2026-12-15-plan')).toEqual({ png: null })
    r.os.files.rmSync(r.os.paths.path.join(r.root, '2026-12-15-plan'), { recursive: true })
    r.reports.list()
    expect(r.os.files.readdirSync(r.os.paths.path.join(r.os.env.home, '.centralu', 'report-previews'))).toEqual([])
  })

  it('adds the link relay to a report page, and for a preview runs only the capture, under a policy no script of the report passes', async () => {
    const r = rig(as)
    write(r, '2026-12-15-plan', '<!DOCTYPE html><script>draw()</script><p onclick="x()">hi</p>')
    const route = r.reports.routes[0]!
    const page = async (capture: boolean) => {
      const served = await route.handle({ method: 'GET', path: '/reports/2026-12-15-plan/', query: new URLSearchParams({ host: ORIGIN, ...(capture ? { capture: '1' } : {}) }), headers: {}, params: ['2026-12-15-plan'] })
      return JSON.parse(String(served?.body)) as { html: string; scripts: string[] }
    }
    expect(await page(false)).toMatchObject({ html: '<!DOCTYPE html><script>draw()</script><p onclick="x()">hi</p>', scripts: [LINK_RELAY_SCRIPT] })
    const captured = await page(true)
    expect(captured.scripts).toEqual([])
    const nonce = /script-src 'nonce-([0-9a-f]{32})'/.exec(captured.html)?.[1]
    expect(captured.html).toBe(
      `<!DOCTYPE html><meta http-equiv="Content-Security-Policy" content="script-src 'nonce-${nonce}'"><script>draw()</script><p onclick="x()">hi</p><script nonce="${nonce}">${CAPTURE_SCRIPT}</script>`,
    )
    expect((await page(true)).html).not.toContain(nonce)
    expect(r.reports.frame('2026-12-15-plan', ORIGIN, true).url).toContain('&capture=1')
  })

  it('links a report only once it exists, and forgets the link when the report goes', async () => {
    const r = rig(as)
    const file = r.os.paths.path.join(r.root, '2026-12-16-future', 'index.html')
    r.reports.noteReply('s2', `Soon: ${file}`)
    write(r, '2026-12-16-future', '<title>Future</title>')
    r.reports.noteReply('s1', `Here: ${file}`)
    expect(r.reports.list()[0]).toMatchObject({ sessionId: 's1' })
    r.os.files.rmSync(r.os.paths.path.join(r.root, '2026-12-16-future'), { recursive: true })
    expect(r.reports.list()).toEqual([])
    write(r, '2026-12-16-future', '<title>Future</title>')
    r.reports.noteReply('s2', `Again: ${file}`)
    expect(r.reports.list()[0]).toMatchObject({ sessionId: 's2', projectId: null })
  })

  it('names the folder for the Trash only for a report there', () => {
    const r = rig(as)
    write(r, '2026-12-15-plan', '')
    expect(r.reports.folder('2026-12-15-plan')).toEqual({ path: r.os.paths.path.join(r.root, '2026-12-15-plan') })
    expect(() => r.reports.folder('2026-12-15-missing')).toThrow('This report is gone')
  })
})

describe('the reports a reply writes', () => {
  it('are the paths ending in a report folder index.html, in prose, a link or code, each once', () => {
    const at = '~/Centralu/reports/2026-12-15-plan/index.html'
    expect(writtenReports(`Done: [plan](${at}), \`${at}\` and <${at}>. Also C:\\Users\\me\\Centralu\\reports\\2026-12-15-b\\index.html.`)).toEqual([
      at,
      'C:\\Users\\me\\Centralu\\reports\\2026-12-15-b\\index.html',
    ])
    expect(writtenReports('index.html ~/reports/notes/index.html ~/Centralu/reports/2026-12-15-x/page.html')).toEqual([])
  })

  it('skips a run of text too long to be a path, so a long reply costs one pass', () => {
    const long = `${'a'.repeat(5000)}/reports/2026-12-15-plan/index.html`
    expect(writtenReports(`${long} ~/reports/2026-12-15-plan/index.html`)).toEqual(['~/reports/2026-12-15-plan/index.html'])
  })
})

describe('a preview', () => {
  it('is a PNG of 640 by 400 and nothing else of that length', () => {
    const good = Buffer.from(png(640, 400), 'base64')
    expect(isPreviewPng(good)).toBe(true)
    const notPng = Buffer.from(good)
    notPng[1] = 0x51
    expect(isPreviewPng(notPng)).toBe(false)
  })
})

describe('the size cap', () => {
  it('is 20 MiB', () => {
    expect(REPORT_MAX_BYTES).toBe(20 * 1024 * 1024)
  })
})

describe('a report title', () => {
  it('is its <title>, else its first <h1>, else its folder name in words, at most 200 characters', () => {
    expect(reportTitle('<title> A &lt;b&gt; &#x1F4CA; </title><h1>H</h1>', '2026-12-15-x')).toBe('A <b> 📊')
    expect(reportTitle('<title></title><h1 class="t">Head <b>line</b></h1>', '2026-12-15-x')).toBe('Head line')
    expect(reportTitle('<p>nothing</p>', '2026-12-15-gpu-memory')).toBe('gpu memory')
    expect(reportTitle(`<title>${'a'.repeat(300)}</title>`, '2026-12-15-x')).toHaveLength(200)
  })
})

describe('a report folder name', () => {
  it('is a date and a short name of one folder, never a path, a device spelling or a trailing dot or space', () => {
    expect(['2026-12-15-gpu-memory', '2026-12-15-메모리', '2026-12-15-plan-2'].every(isReportName)).toBe(true)
    expect(['2026-12-15-', '2026-12-15', 'gpu-memory', '2026-12-15-a/b', '2026-12-15-a\\b','2026-12-15-a.', '2026-12-15-a ', '2026-12-15-a:b', '../2026-12-15-a'].some(isReportName)).toBe(false)
    expect(['2026-12-15-a\u0001b', '2026-12-15-a\tb', '2026-12-15-a\u001fb'].some(isReportName)).toBe(false)
  })
})
