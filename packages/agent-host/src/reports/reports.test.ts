import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Store } from '../dev-services/store.js'
import { memoryOs, type MemoryOs } from '../os/memory.js'
import type { OsFamily } from '../os/rules.js'
import { REPORT_MAX_BYTES, reportTitle } from './report-files.js'
import { DECLARATIONS } from './rpc.js'
import { forPrint } from './print-script.js'
import { linkedReports } from './linked-reports.js'
import { Reports } from './reports.js'
import { isPreviewPng, ReportPreviews } from './report-previews.js'
import { CAPTURE_SCRIPT, LINK_RELAY_SCRIPT, SETTLED_STYLE, withLinkRelay } from './report-scripts.js'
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

type Rig = { os: MemoryOs; store: Store; reports: Reports; root: string; changes: number[]; named: Set<string>; mailed: Set<string>; live: Set<string>; linkedDocs: Map<string, string>; linkedAsked: unknown[]; linkAway: { reason: string } }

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
  const mailed = new Set<string>()
  const live = new Set(['s1', 's2'])
  const changes: number[] = []
  const linkedDocs = new Map<string, string>()
  const linkedAsked: unknown[] = []
  const linkAway = { reason: '' }
  const call = async (method: string, params: unknown) => {
    if (linkAway.reason) throw new Error(linkAway.reason)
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
    mailsLink: (id, written) => mailed.has(`${id} ${written}`),
    writtenPath: (id, written) => (live.has(id) ? writtenAt(os, written) : null),
    page: (documentUrl, hostOrigin) => ({ csp: 'frames the document', body: JSON.stringify({ documentUrl, hostOrigin }), documentCsp: 'isolated' }),
    printPage: (documentUrl, title) => ({ csp: 'frames the printed document', body: JSON.stringify({ documentUrl, title }), documentCsp: 'isolated, with dialogs' }),
    allowedOrigins: [ORIGIN],
    hostPort: () => 4100,
    changed: () => changes.push(os.clock.now()),
    linked: linkedReports(call),
  })
  return { os, store, reports, root, changes, named, mailed, live, linkedDocs, linkedAsked, linkAway }
}

async function answerAt(r: Rig, url: string) {
  const [key = '', ...rest] = new URL(url).pathname.slice(1).split('/')
  return r.reports.page(key, `/${rest.join('/')}`)
}

async function served(r: Rig, url: string | null) {
  const page = await answerAt(r, url ?? '')
  return page && answerAt(r, (JSON.parse(String(page.body)) as { documentUrl: string }).documentUrl)
}

function write(r: Rig, id: string, html: string): string {
  const folder = r.os.paths.path.join(r.root, id)
  r.os.files.mkdirSync(folder, { recursive: true })
  const file = r.os.paths.path.join(folder, 'index.html')
  r.os.files.writeFileSync(file, html)
  return file
}

describe.each(['posix', 'windows'] as const)('reports on %s', (as) => {
  const REPORT = '2026-12-15-plan'

  const put = (r: Rig, name: string, data: string | Uint8Array) => {
    const file = r.os.paths.path.join(r.root, REPORT, ...name.split('/'))
    r.os.files.mkdirSync(r.os.paths.path.dirname(file), { recursive: true })
    r.os.files.writeFileSync(file, data)
    return file
  }

  const shown = async (r: Rig, html: string) => {
    write(r, REPORT, html)
    return (await r.reports.documentHtml(REPORT)).html
  }

  const uri = (data: string, mime = 'image/png') => `data:${mime};base64,${Buffer.from(data).toString('base64')}`

  it('shows an image kept beside the report, however its name is written, and leaves the file on disk as it is (#3066)', async () => {
    const r = rig(as)
    put(r, 'a.png', 'A')
    put(r, 'img/큰 그림.JPG', 'B')
    put(r, 'c&d.svg', '<svg/>')
    const html = `<img src="a.png"><IMG alt='src="x"' data-src="a.png" SRC = './a.png?v=2#x' /><img src=a.png><img\nsrc="img/%ED%81%B0%20그림.JPG"><img src="c&amp;d.svg">`
    expect(await shown(r, html)).toBe(
      `<img src="${uri('A')}"><IMG alt='src="x"' data-src="a.png" SRC = '${uri('A')}' /><img src=${uri('A')}><img\nsrc="${uri('B', 'image/jpeg')}"><img src="${uri('<svg/>', 'image/svg+xml')}">`,
    )
    expect(r.os.files.readFileSync(r.os.paths.path.join(r.root, REPORT, 'index.html'), 'utf8')).toBe(html)
  })

  it('reads nothing outside the report folder, through a link, or of another file type (#3066)', async () => {
    const r = rig(as)
    const outside = r.os.paths.path.join(r.root, 'outside')
    r.os.files.mkdirSync(outside, { recursive: true })
    const secret = r.os.paths.path.join(outside, 'secret.png')
    r.os.files.writeFileSync(secret, 'S')
    put(r, 'notes.txt', 'T')
    put(r, 'real/in.png', 'I')
    r.os.files.mkdirSync(r.os.paths.path.join(r.root, REPORT, 'folder.png'))
    r.os.files.symlinkSync(secret, r.os.paths.path.join(r.root, REPORT, 'link.png'))
    r.os.files.symlinkSync(outside, r.os.paths.path.join(r.root, REPORT, 'dir'), 'dir')
    const names = ['../outside/secret.png', '..%2foutside%2fsecret.png', 'real/../../outside/secret.png', secret, r.os.paths.toFileUrl(secret).href, 'link.png', 'dir/secret.png', 'notes.txt', 'folder.png', 'index.html', 'https://example.com/in.png', '//example.com/real/in.png', '/real/in.png', '']
    const html = names.map((n) => `<img src="${n}">`).join('')
    expect(await shown(r, `${html}<img src="real/in.png">`)).toBe(`${html}<img src="${uri('I')}">`)
  })

  it('reads no image that became a link itself, or whose folder cannot be looked at, and shows the rest (#3066)', async () => {
    const r = rig(as)
    const secret = r.os.paths.path.join(r.root, 'secret.png')
    write(r, REPORT, '')
    r.os.files.writeFileSync(secret, 'S')
    const swapped = put(r, 'a.png', 'A')
    put(r, 'img/in.png', 'I')
    put(r, 'z.png', 'Z')
    const { constants } = r.os.files
    const open = r.os.files.promises.open.bind(r.os.files.promises)
    const lstat = r.os.files.lstatSync.bind(r.os.files) as (path: string, options?: object) => never
    r.os.files.promises.open = async (path, flags) => {
      if (path === swapped) {
        r.os.files.unlinkSync(swapped)
        r.os.files.symlinkSync(secret, swapped)
      }
      if (path.endsWith('in.png'))
        r.os.files.lstatSync = (at: string, options?: object) => {
          if (at.endsWith('img')) throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
          return lstat(at, options)
        }
      return open(path, typeof flags === 'number' ? flags & ~constants.O_NOFOLLOW : flags)
    }
    const html = '<img src="a.png"><img src="img/in.png">'
    expect(await shown(r, `${html}<img src="z.png">`)).toBe(`${html}<img src="${uri('Z')}">`)
  })

  it('reads no image whose folder became a link after it was found (#3066)', async () => {
    const r = rig(as)
    const outside = r.os.paths.path.join(r.root, 'outside')
    r.os.files.mkdirSync(outside, { recursive: true })
    r.os.files.writeFileSync(r.os.paths.path.join(outside, 'in.png'), 'S')
    put(r, 'img/in.png', 'I')
    const img = r.os.paths.path.join(r.root, REPORT, 'img')
    const open = r.os.files.promises.open.bind(r.os.files.promises)
    r.os.files.promises.open = async (path, flags) => {
      if (path.endsWith('in.png')) {
        r.os.files.rmSync(img, { recursive: true })
        r.os.files.symlinkSync(outside, img, 'dir')
      }
      return open(path, flags)
    }
    put(r, 'a.png', 'A')
    expect(await shown(r, '<img src="img/in.png"><img src="a.png">')).toBe(`<img src="img/in.png"><img src="${uri('A')}">`)
  })

  it('reads no image of a folder that became a link while the report was listed (#3066)', async () => {
    const r = rig(as)
    const outside = r.os.paths.path.join(r.root, 'outside')
    r.os.files.mkdirSync(outside, { recursive: true })
    r.os.files.writeFileSync(r.os.paths.path.join(outside, 'in.png'), 'S')
    put(r, 'img/in.png', 'I')
    const img = r.os.paths.path.join(r.root, REPORT, 'img')
    const list = r.os.files.promises.readdir.bind(r.os.files.promises) as (path: string, options?: object) => Promise<never>
    r.os.files.promises.readdir = (path: string, options?: object) => {
      if (path === img && r.os.files.lstatSync(img).isDirectory()) {
        r.os.files.rmSync(img, { recursive: true })
        r.os.files.symlinkSync(outside, img, 'dir')
      }
      return list(path, options)
    }
    put(r, 'a.png', 'A')
    expect(await shown(r, '<img src="img/in.png"><img src="a.png">')).toBe(`<img src="img/in.png"><img src="${uri('A')}">`)
  })

  it('changes nothing but the source of an image tag, and still shows the images after text that looks like markup (#3066)', async () => {
    const r = rig(as)
    put(r, 'a.png', 'A')
    const texts = [`<p title="<img src='a.png?">KEEP <b title="'>">z</b>`, '<p title="use <style > here">x</p>', '<img src="none.png" alt="<!-- <img src=a.png>">', '<!-->', '<!-- x --!>', '<!---->', '<scripted>', '<img src>', '</p title="<style>">']
    for (const text of texts) expect(await shown(r, `${text}<img src="a.png">`)).toBe(`${text}<img src="${uri('A')}">`)
  })

  it('finds an image by its name in either Unicode form, and by a name with a bare percent sign (#3066)', async () => {
    const r = rig(as)
    put(r, 'e\u0301.png', 'E')
    put(r, '100%.png', 'P')
    expect(await shown(r, '<img src="\u00e9.png"><img src="100%.png">')).toBe(`<img src="${uri('E')}"><img src="${uri('P')}">`)
  })

  it('lists at most 2000 images and folders of a report, however many other files stand before them (#3066)', async () => {
    const r = rig(as)
    for (let i = 0; i < 2100; i++) put(r, `data/${String(i).padStart(4, '0')}.csv`, '')
    put(r, 'data/z.png', 'Z')
    expect(await shown(r, '<img src="data/z.png">')).toBe(`<img src="${uri('Z')}">`)
    for (let i = 0; i < 2100; i++) put(r, `data/${String(i).padStart(4, '0')}.png`, '')
    expect(await shown(r, '<img src="data/z.png">')).toBe('<img src="data/z.png">')
  })

  it('reads an image once for a page that shows it many times (#3066)', async () => {
    const r = rig(as)
    put(r, 'a.png', 'A')
    const open = r.os.files.promises.open.bind(r.os.files.promises)
    const opened: string[] = []
    r.os.files.promises.open = async (path, flags) => (opened.push(path), open(path, flags))
    expect(await shown(r, '<img src="a.png">'.repeat(3))).toBe(`<img src="${uri('A')}">`.repeat(3))
    expect(opened).toHaveLength(2)
  })

  it('leaves text in a comment, a script, a style or a text field alone, and shows the image after it (#3066)', async () => {
    const r = rig(as)
    put(r, 'a.png', 'A')
    const img = '<img src="a.png">'
    const text = `<!-- ${img} --><script type="x">const s = '${img}'</script><style>/* ${img} */</style><textarea>${img}</textarea><title>${img}</title>`
    expect(await shown(r, `${text}${img}`)).toBe(`${text}<img src="${uri('A')}">`)
    for (const open of ['<!-- ', '<script>', '<script ']) expect(await shown(r, `${open}${img}`)).toBe(`${open}${img}`)
  })

  it('does not use a preview an older build kept, which may show the images broken (#3066)', async () => {
    const r = rig(as)
    write(r, REPORT, '<img src="a.png">')
    put(r, 'a.png', 'A')
    const kept = r.os.paths.path.join(r.os.env.home, '.centralu', 'report-previews')
    const { modifiedAt } = (await r.reports.list())[0]!
    r.os.files.mkdirSync(kept, { recursive: true })
    r.os.files.writeFileSync(r.os.paths.path.join(kept, `${createHash('sha256').update(REPORT).digest('hex').slice(0, 32)}-${Math.round(modifiedAt)}.png`), Buffer.from(png(640, 400), 'base64'))
    expect(await r.reports.preview(REPORT)).toEqual({ png: null })
    expect(await r.reports.savePreview(REPORT, modifiedAt, png(640, 400))).toEqual({ saved: true })
    expect(r.os.files.readdirSync(kept)).toHaveLength(1)
  })

  it('does not use a preview kept without the images of its report, and keeps one of the two (#3131)', async () => {
    const r = rig(as)
    write(r, REPORT, '<title>Plan</title>')
    const kept = r.os.paths.path.join(r.os.env.home, '.centralu', 'report-previews')
    const { modifiedAt } = (await r.reports.list())[0]!
    const old = `${createHash('sha256').update(REPORT).digest('hex').slice(0, 32)}-${modifiedAt}.png`
    r.os.files.mkdirSync(kept, { recursive: true })
    r.os.files.writeFileSync(r.os.paths.path.join(kept, old), Buffer.from(png(640, 400), 'base64'))
    expect(await r.reports.preview(REPORT)).toEqual({ png: null })
    expect(await r.reports.savePreview(REPORT, modifiedAt, png(640, 400))).toEqual({ saved: true })
    expect(await r.reports.preview(REPORT)).toEqual({ png: png(640, 400) })
    expect(r.os.files.readdirSync(kept)).toHaveLength(1)
    expect(r.os.files.readdirSync(kept)).not.toContain(old)
  })

  it('reads a report of unclosed image tags once, not once per tag (#3066)', async () => {
    const r = rig(as)
    put(r, 'a.png', 'A')
    const open = '<img '.repeat(10_000)
    expect(await shown(r, `<img src="a.png">${open}`)).toBe(`<img src="${uri('A')}">${open}`)
  })

  it('stays within the size cap: leaves out an image that would pass it and shows the rest (#3066)', async () => {
    const r = rig(as)
    put(r, 'big.png', Buffer.alloc(REPORT_MAX_BYTES / 2))
    put(r, 'small.png', 'S')
    const html = await shown(r, '<img src="big.png"><img src="big.png"><img src="small.png">')
    expect(html?.slice(0, 32)).toBe('<img src="data:image/png;base64,')
    expect(html?.endsWith(`<img src="big.png"><img src="${uri('S')}">`)).toBe(true)
    expect(Buffer.byteLength(html ?? '')).toBeLessThanOrEqual(REPORT_MAX_BYTES)
    const room = '<img src="small.png">'.length + uri('S').length
    const filled = 'x'.repeat(REPORT_MAX_BYTES - room)
    expect((await shown(r, `${filled}<img src="small.png">`)) === `${filled}<img src="${uri('S')}">`).toBe(true)
    expect((await shown(r, `x${filled}<img src="small.png">`)) === `x${filled}<img src="small.png">`).toBe(true)
  })

  it('counts an image copied in with its old file times, replaced so, or deleted as a change, and the HTML edited after it, without moving the report (#3066)', async () => {
    const r = rig(as)
    const file = write(r, REPORT, '<img src="a.png">')
    const written = (await r.reports.list())[0]!.modifiedAt
    const at = (path: string, data: string, time: number) => {
      r.os.files.writeFileSync(path, data)
      r.os.files.utimesSync(path, time, time)
    }
    const image = put(r, 'a.png', '')
    const steps = [() => at(image, 'A', 1), () => at(image, 'B', 1), () => at(file, '<img src="a.png">!', written / 1000), () => at(put(r, 'b.png', ''), '', 1), () => r.os.files.unlinkSync(image)]
    const seen: number[] = []
    for (const step of steps) {
      await r.os.clock.advance(10)
      step()
      seen.push((await r.reports.list())[0]!.modifiedAt)
    }
    expect(new Set([written, ...seen]).size).toBe(6)
    expect(seen.map(Math.floor)).toEqual(Array(5).fill(written))
  })

  it('counts a changed image as a change of the report, so its kept preview is not used again (#3066)', async () => {
    const r = rig(as)
    write(r, REPORT, '<img src="img/a.png">')
    put(r, 'img/a.png', 'A')
    const before = (await r.reports.list())[0]!.modifiedAt
    expect(await r.reports.savePreview(REPORT, before, png(640, 400))).toEqual({ saved: true })
    await r.os.clock.advance(5000)
    put(r, 'img/a.png', 'B')
    await r.os.clock.advance(1000)
    expect(r.changes.length).toBeGreaterThan(0)
    expect((await r.reports.list())[0]!.modifiedAt).toBeGreaterThan(before)
    expect(await r.reports.preview(REPORT)).toEqual({ png: null })
  })

  it('lists each dated folder holding an index.html, newest first, titled by its <title>, and nothing else in the folder', async () => {
    const r = rig(as)
    write(r, '2026-12-14-older', '<title>Older &amp; wiser</title>')
    await r.os.clock.advance(1000)
    write(r, '2026-12-15-gpu-memory', '<html><head><title>\n GPU   memory </title></head></html>')
    write(r, 'not-a-report', '<title>x</title>')
    r.os.files.mkdirSync(r.os.paths.path.join(r.root, '2026-12-15-empty'), { recursive: true })
    r.os.files.writeFileSync(r.os.paths.path.join(r.root, '2026-12-15-a-file'), 'x')
    const listed = await r.reports.list()
    expect(listed.map((e) => [e.id, e.title])).toEqual([
      ['2026-12-15-gpu-memory', 'GPU memory'],
      ['2026-12-14-older', 'Older & wiser'],
    ])
    expect(listed[0]!.path).toBe(r.os.paths.path.join(r.root, '2026-12-15-gpu-memory'))
  })

  it('skips a report folder or an index.html that is a link', async () => {
    const r = rig(as)
    const real = write(r, '2026-12-15-real', '<title>Real</title>')
    r.os.files.mkdirSync(r.os.paths.path.join(r.root, '2026-12-15-file-link'))
    r.os.files.symlinkSync(real, r.os.paths.path.join(r.root, '2026-12-15-file-link', 'index.html'))
    r.os.files.symlinkSync(r.os.paths.path.join(r.root, '2026-12-15-real'), r.os.paths.path.join(r.root, '2026-12-15-folder-link'), 'dir')
    expect((await r.reports.list()).map((e) => e.id)).toEqual(['2026-12-15-real'])
    expect(r.reports.frame('2026-12-15-folder-link', ORIGIN)).toEqual({ url: null, refused: 'gone' })
    expect(() => r.reports.folder('2026-12-15-file-link')).toThrow('This report is gone')
  })

  it('records the session whose reply links a report, first one only, and keeps its project once the session is gone', async () => {
    const r = rig(as)
    const file = write(r, '2026-12-15-plan', '<h1>The <em>plan</em></h1>')
    r.reports.noteLinks('s1', `Done: [the plan](${file}) and again ${file}.`)
    r.reports.noteLinks('s2', `See ${file}`)
    expect((await r.reports.list())[0]).toMatchObject({ id: '2026-12-15-plan', title: 'The plan', sessionId: 's1', projectId: 'p1' })
    r.live.delete('s1')
    expect((await r.reports.list())[0]).toMatchObject({ sessionId: null, projectId: 'p1' })
  })

  it('takes a link only when it names this machine\'s reports folder, as ~, a relative path or a file URL', async () => {
    const r = rig(as)
    write(r, '2026-12-15-a', '')
    write(r, '2026-12-15-b', '')
    write(r, '2026-12-15-c', '')
    const elsewhere = r.os.paths.path.join(r.os.env.home, 'other', 'reports', '2026-12-15-a', 'index.html')
    r.reports.noteLinks('s2', `[x](${elsewhere})`)
    expect((await r.reports.list()).every((e) => e.sessionId === null)).toBe(true)
    const url = r.os.paths.toFileUrl(r.os.paths.path.join(r.root, '2026-12-15-c', 'index.html')).href
    r.reports.noteLinks('s2', `[a](~/Centralu/reports/2026-12-15-a/index.html) [b](../Centralu/reports/2026-12-15-b/index.html) [c](${url})`)
    expect((await r.reports.list()).map((e) => e.sessionId)).toEqual(['s2', 's2', 's2'])
  })

  it('resolves a report a reply names only when that reply names it, and links it then', async () => {
    const r = rig(as)
    const file = write(r, '2026-12-15-plan', '<title>Plan</title>')
    expect(await r.reports.resolve('s1', file)).toBeNull()
    r.named.add(file)
    expect(await r.reports.resolve('s1', file)).toMatchObject({ id: '2026-12-15-plan', title: 'Plan', sessionId: 's1', projectId: 'p1' })
    const other = r.os.paths.path.join(r.os.env.home, 'notes', 'index.html')
    r.named.add(other)
    expect(await r.reports.resolve('s1', other)).toBeNull()
    expect(await r.reports.resolve('gone', file)).toBeNull()
  })

  it('resolves a report a mail of that session links, for no other session, and keeps the first link (#3093)', async () => {
    const r = rig(as)
    const file = write(r, '2026-12-15-plan', '<title>Plan</title>')
    r.mailed.add(`s1 ${file}`)
    expect(await r.reports.resolve('s2', file)).toBeNull()
    const askedOfReplies = vi.spyOn(r.named, 'has')
    expect(await r.reports.resolve('s1', file)).toMatchObject({ id: '2026-12-15-plan', sessionId: 's1', projectId: 'p1' })
    expect(askedOfReplies, 'the mails answered, so no reply is read').not.toHaveBeenCalled()
    r.mailed.add(`s2 ${file}`)
    expect(await r.reports.resolve('s2', file)).toMatchObject({ sessionId: 's1', projectId: 'p1' })
  })

  it('says the list changed when a report gets its session, and only then (#3093)', async () => {
    const r = rig(as)
    const [plan, costs] = ['2026-12-15-plan', '2026-12-15-costs'].map((id) => write(r, id, ''))
    r.reports.noteLinks('s1', `See ${plan}`)
    expect(r.changes).toHaveLength(1)
    r.reports.noteLinks('s2', `See ${plan}`)
    expect(r.changes).toHaveLength(1)
    r.mailed.add(`s1 ${costs}`)
    await r.reports.resolve('s1', costs!)
    expect(r.changes).toHaveLength(2)
  })

  it('gives a page only to an allowed window origin, and serves the report as an isolated document of its own, never kept on a disk (#3200)', async () => {
    const r = rig(as)
    write(r, '2026-12-15-plan', '<script>parent.postMessage(1, "*")</script><p>hi</p>')
    expect(() => r.reports.frame('2026-12-15-plan', 'http://evil.example')).toThrow('cannot be shown from origin')
    const url = r.reports.frame('2026-12-15-plan', ORIGIN).url ?? ''
    expect(await answerAt(r, url)).toMatchObject({
      headers: { 'Content-Security-Policy': 'frames the document', 'Cache-Control': 'no-store' },
      body: JSON.stringify({ documentUrl: `${url}document`, hostOrigin: ORIGIN }),
    })
    expect(await served(r, url)).toMatchObject({
      headers: { 'Content-Security-Policy': 'isolated', 'Cache-Control': 'no-store' },
      body: withLinkRelay('<script>parent.postMessage(1, "*")</script><p>hi</p>'),
    })
  })

  it('gives each page an address of its own, which opens that page and nothing else, until 100 later ones were given', async () => {
    const r = rig(as)
    write(r, '2026-12-15-plan', '<p>plan</p>')
    write(r, '2026-12-15-costs', '<p>costs</p>')
    const { url } = r.reports.frame('2026-12-15-plan', ORIGIN)
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:4100\/[\w-]{43}\/$/)
    const again = r.reports.frame('2026-12-15-plan', ORIGIN).url
    expect(again).not.toBe(url)
    expect(String((await served(r, url))?.body)).toContain('plan')
    expect(await answerAt(r, `${url}2026-12-15-costs`)).toBeNull()
    expect(await answerAt(r, `http://127.0.0.1:4100/${'S'.repeat(43)}/`)).toBeNull()
    for (let i = 0; i < 99; i++) r.reports.frame('2026-12-15-costs', ORIGIN)
    expect(await served(r, url)).toBeNull()
    expect(String((await served(r, again))?.body)).toContain('plan')
  })

  it("serves a linked machine's report from this host's own isolated page, fetched once for the frame and its load, and says when it is gone (#2919)", async () => {
    const r = rig(as)
    r.linkedDocs.set('m1/2026-12-15-plan', '<p>from m1</p>')
    await expect(r.reports.linkedFrame('m1', '2026-12-15-plan', 'http://evil.example')).rejects.toThrow('cannot be shown from origin')
    const { url } = await r.reports.linkedFrame('m1', '2026-12-15-plan', ORIGIN)
    expect((await served(r, url))?.body).toBe(withLinkRelay('<p>from m1</p>'))
    expect(r.linkedAsked).toHaveLength(1)
    r.linkedDocs.delete('m1/2026-12-15-plan')
    expect(await r.reports.linkedFrame('m1', '2026-12-15-plan', ORIGIN)).toEqual({ url: null, refused: 'gone' })
    expect(await served(r, url)).toBeNull()
    expect(r.linkedAsked).toHaveLength(3)
  })

  it('keeps nothing of a linked report once its document was served: asked again, it comes from its machine (#2792)', async () => {
    const r = rig(as)
    r.linkedDocs.set('m1/2026-12-15-plan', '<p>first</p>')
    const { url } = await r.reports.linkedFrame('m1', '2026-12-15-plan', ORIGIN)
    expect((await served(r, url))?.body).toBe(withLinkRelay('<p>first</p>'))
    r.linkedDocs.set('m1/2026-12-15-plan', '<p>second</p>')
    expect((await served(r, url))?.body).toBe(withLinkRelay('<p>second</p>'))
    expect(r.linkedAsked).toHaveLength(2)
  })

  it('fetches a linked report once to print it, for its title and its document (#2792)', async () => {
    const r = rig(as)
    r.linkedDocs.set('m1/2026-12-15-plan', '<title>Plans</title>')
    const { url } = await r.reports.linkedFrame('m1', '2026-12-15-plan', ORIGIN, false, { print: true })
    expect((await served(r, url))?.body).toBe(forPrint('<title>Plans</title>'))
    expect(r.linkedAsked).toHaveLength(1)
  })

  it('shows two linked reports opened one after the other each at its own address, and holds the later one alone (#2792)', async () => {
    const r = rig(as)
    const open = async (id: string) => {
      r.linkedDocs.set(`m1/${id}`, `<p>${id}</p>`)
      return (await r.reports.linkedFrame('m1', id, ORIGIN)).url
    }
    const plan = await open('2026-12-15-plan')
    const costs = await open('2026-12-15-costs')
    expect((await served(r, plan))?.body).toBe(withLinkRelay('<p>2026-12-15-plan</p>'))
    expect(r.linkedAsked).toHaveLength(3)
    expect((await served(r, costs))?.body).toBe(withLinkRelay('<p>2026-12-15-costs</p>'))
    expect(r.linkedAsked).toHaveLength(3)
  })

  it('shows one linked report in two windows, neither with what was fetched for the other (#3200)', async () => {
    const r = rig(as)
    const open = async (html: string) => {
      r.linkedDocs.set('m1/2026-12-15-plan', html)
      return (await r.reports.linkedFrame('m1', '2026-12-15-plan', ORIGIN)).url
    }
    const one = await open('<p>now</p>')
    const other = await open('<p>an answer from before</p>')
    r.linkedDocs.set('m1/2026-12-15-plan', '<p>now</p>')
    expect((await served(r, one))?.body).toBe(withLinkRelay('<p>now</p>'))
    expect(r.linkedAsked).toHaveLength(3)
    expect((await served(r, other))?.body).toBe(withLinkRelay('<p>an answer from before</p>'))
    expect(r.linkedAsked).toHaveLength(3)
  })

  it('says why a linked report cannot be read once its machine went away before the page was loaded (#3200)', async () => {
    const r = rig(as)
    r.linkedDocs.set('m1/2026-12-15-plan', '<p>from m1</p>')
    const { url } = await r.reports.linkedFrame('m1', '2026-12-15-plan', ORIGIN)
    await r.reports.linkedFrame('m1', '2026-12-15-plan', ORIGIN)
    r.linkAway.reason = 'm1 is not reachable right now'
    await expect(served(r, url)).rejects.toThrow('m1 is not reachable right now')
  })

  it('answers reports.frame with a machine from that machine, and without one from this computer (#2919)', async () => {
    const r = rig(as)
    write(r, '2026-12-15-plan', '<p>here</p>')
    r.linkedDocs.set('m1/2026-12-15-plan', '<p>from m1</p>')
    const frame = DECLARATIONS.find((d) => d.method === 'reports.frame')!
    const shownFor = async (params: object) => {
      const { url } = (await frame.handler(params as never, { reports: r.reports })) as { url: string }
      return String((await served(r, url))?.body)
    }
    expect(await shownFor({ id: '2026-12-15-plan', hostOrigin: ORIGIN, machine: 'm1' })).toContain('from m1')
    expect(r.linkedAsked).toHaveLength(1)
    expect(await shownFor({ id: '2026-12-15-plan', hostOrigin: ORIGIN })).toContain('here')
    expect(r.linkedAsked).toHaveLength(1)
  })

  it('serves a report in the mode its window shows, as a preview and from a linked machine too, and as it is written when no mode is named, but for a preview (#3213)', async () => {
    const r = rig(as)
    const html = '<style>:root{color-scheme:light dark}</style><p>both</p>'
    write(r, '2026-12-15-plan', html)
    r.linkedDocs.set('m1/2026-12-15-plan', html)
    const frame = DECLARATIONS.find((d) => d.method === 'reports.frame')!
    const shownFor = async (params: object) => {
      const { url } = (await frame.handler({ id: '2026-12-15-plan', hostOrigin: ORIGIN, ...params } as never, { reports: r.reports })) as { url: string }
      return String((await served(r, url))?.body)
    }
    for (const from of [{}, { capture: true }, { machine: 'm1' }]) {
      expect(await shownFor({ ...from, mode: 'light' })).toContain('<style>:root{color-scheme:light}</style><p>both</p>')
      expect(await shownFor({ ...from, mode: 'dark' })).toContain('<style>:root{color-scheme:dark}</style><p>both</p>')
    }
    for (const from of [{}, { machine: 'm1' }]) expect(await shownFor(from)).toContain(html)
    expect(await shownFor({ capture: true })).toContain('<style>:root{color-scheme:dark}</style><p>both</p>')
    for (const from of [{}, { machine: 'm1' }]) {
      expect(await shownFor({ ...from, print: true })).toBe(forPrint(html))
      expect(await frame.handler({ id: '2026-12-15-plan', hostOrigin: ORIGIN, ...from, print: true } as never, { reports: r.reports })).toMatchObject({ prints: true })
    }
  })

  it("serves a page that prints the report, titled as it is, in the mode shown, and from a linked machine too (#3201)", async () => {
    const r = rig(as)
    const html = '<title>Costs &amp; plans</title><style>:root{color-scheme:light dark}main{min-height:50vh}</style>'
    write(r, '2026-12-15-plan', html)
    r.linkedDocs.set('m1/2026-12-15-plan', html)
    const look = { mode: 'light', print: true } as const
    for (const { url } of [r.reports.frame('2026-12-15-plan', ORIGIN, false, look), await r.reports.linkedFrame('m1', '2026-12-15-plan', ORIGIN, false, look)]) {
      const page = await answerAt(r, url ?? '')
      expect(page?.headers).toMatchObject({ 'Content-Security-Policy': 'frames the printed document', 'Cache-Control': 'no-store' })
      expect(JSON.parse(String(page?.body))).toEqual({ documentUrl: `${url}document`, title: 'Costs & plans' })
      const document = await answerAt(r, `${url}document`)
      expect(document?.headers).toMatchObject({ 'Content-Security-Policy': 'isolated, with dialogs' })
      expect(document?.body).toBe(forPrint('<title>Costs &amp; plans</title><style>:root{color-scheme:light}main{min-height:50vh}</style>'))
      expect(await answerAt(r, `${url}other`)).toBeNull()
    }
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
    write(r, '2026-12-15-big', '<p>hi</p>')
    const { url } = r.reports.frame('2026-12-15-big', ORIGIN)
    write(r, '2026-12-15-big', 'x'.repeat(REPORT_MAX_BYTES + 1))
    expect(await served(r, url)).toBeNull()
    expect(r.reports.frame('2026-12-15-big', ORIGIN)).toEqual({ url: null, refused: 'too_large' })
  })

  it('says once that reports changed after a burst of writes, also when the folder is made after the first look', async () => {
    const r = rig(as)
    r.os.files.mkdirSync(r.os.paths.path.join(r.os.env.home, 'Centralu'), { recursive: true })
    expect(await r.reports.list()).toEqual([])
    write(r, '2026-12-15-a', '<title>A</title>')
    await r.os.clock.advance(1000)
    write(r, '2026-12-15-b', '<title>B</title>')
    write(r, '2026-12-15-b', '<title>B2</title>')
    await r.os.clock.advance(1000)
    expect(r.changes.length).toBe(2)
    expect((await r.reports.list()).map((e) => e.title)).toEqual(['B2', 'A'])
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
    expect(await r.reports.list()).toHaveLength(1)
    r.os.files.rmSync(r.root, { recursive: true })
    const spinning = listeners.get(r.root)
    for (let i = 0; i < 20; i++) {
      spinning?.('rename', null)
      await r.os.clock.advance(100)
    }
    expect(r.changes.length).toBe(1)
  })

  it('takes a report that names no file, from the folder above the reports, for a change (#3292)', async () => {
    const r = rig(as)
    const above = r.os.paths.path.join(r.os.env.home, 'Centralu')
    r.os.files.mkdirSync(above, { recursive: true })
    const watch = vi.spyOn(r.os.files, 'watch')
    await r.reports.list()
    expect(watch.mock.calls.map(([path]) => path)).toEqual([above])
    watch.mock.calls[0]![2]('rename', null)
    await r.os.clock.advance(1000)
    expect(r.changes).toHaveLength(1)
  })

  it('takes no notice of other files written beside the folder it waits for', async () => {
    const r = rig(as)
    expect(await r.reports.list()).toEqual([])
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
    expect(await r.reports.list()).toEqual([])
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
    const [entry] = await r.reports.list()
    expect(await r.reports.preview('2026-12-15-plan')).toEqual({ png: null })
    expect(await r.reports.savePreview('2026-12-15-plan', entry!.modifiedAt, png(640, 400))).toEqual({ saved: true })
    expect(await r.reports.preview('2026-12-15-plan')).toEqual({ png: png(640, 400) })
    expect(await r.reports.savePreview('2026-12-15-plan', entry!.modifiedAt, png(640, 401))).toEqual({ saved: false })
    expect(await r.reports.savePreview('2026-12-15-plan', entry!.modifiedAt, Buffer.from('<svg/>').toString('base64'))).toEqual({ saved: false })
    expect(await r.reports.savePreview('2026-12-15-plan', entry!.modifiedAt - 1, png(640, 400))).toEqual({ saved: false })
    await r.os.clock.advance(1000)
    write(r, '2026-12-15-plan', '<title>Plan, again</title>')
    expect(await r.reports.preview('2026-12-15-plan')).toEqual({ png: null })
    r.os.files.rmSync(r.os.paths.path.join(r.root, '2026-12-15-plan'), { recursive: true })
    await r.reports.list()
    expect(r.os.files.readdirSync(r.os.paths.path.join(r.os.env.home, '.centralu', 'report-previews'))).toEqual([])
  })

  it('adds the link relay to a report page, and for a preview runs only the capture, under a policy no script of the report passes', async () => {
    const r = rig(as)
    write(r, '2026-12-15-plan', '<!DOCTYPE html><script>draw()</script><p onclick="x()">hi</p>')
    const page = async (capture: boolean) => String((await served(r, r.reports.frame('2026-12-15-plan', ORIGIN, capture).url))?.body)
    expect(await page(false)).toBe(`<!doctype html><script>${LINK_RELAY_SCRIPT}</script><!DOCTYPE html><script>draw()</script><p onclick="x()">hi</p>`)
    const captured = await page(true)
    const nonce = /script-src 'nonce-([0-9a-f]{32})'/.exec(captured)?.[1]
    expect(captured).toBe(
      `<!doctype html><meta http-equiv="Content-Security-Policy" content="script-src 'nonce-${nonce}'"><style>${SETTLED_STYLE}</style><!DOCTYPE html><script>draw()</script><p onclick="x()">hi</p><script nonce="${nonce}">${CAPTURE_SCRIPT}</script>`,
    )
    expect(await page(true)).not.toContain(nonce)
  })

  it('links a report only once it exists, and forgets the link when the report goes', async () => {
    const r = rig(as)
    const file = r.os.paths.path.join(r.root, '2026-12-16-future', 'index.html')
    r.reports.noteLinks('s2', `Soon: ${file}`)
    write(r, '2026-12-16-future', '<title>Future</title>')
    r.reports.noteLinks('s1', `Here: ${file}`)
    expect((await r.reports.list())[0]).toMatchObject({ sessionId: 's1' })
    r.os.files.rmSync(r.os.paths.path.join(r.root, '2026-12-16-future'), { recursive: true })
    expect(await r.reports.list()).toEqual([])
    write(r, '2026-12-16-future', '<title>Future</title>')
    r.reports.noteLinks('s2', `Again: ${file}`)
    expect((await r.reports.list())[0]).toMatchObject({ sessionId: 's2', projectId: null })
  })

  it('keeps the link of a report written while the list is read, and lists it for everyone who asks from then on, in one more look (#3164)', async () => {
    const r = rig(as)
    write(r, REPORT, '<title>Plan</title>')
    const { promises } = r.os.files
    const readdir = promises.readdir.bind(promises) as (path: string, options?: object) => Promise<never>
    const later: ReturnType<Reports['list']>[] = []
    promises.readdir = (path: string, options?: object) => {
      promises.readdir = readdir
      r.reports.noteLinks('s1', `See ${write(r, '2026-12-16-new', '<title>New</title>')}`)
      later.push(r.reports.list(), r.reports.list())
      return readdir(path, options)
    }
    expect((await r.reports.list()).map((e) => e.id)).toEqual([REPORT])
    expect(later[0]).toBe(later[1])
    expect((await later[0])?.map((e) => [e.title, e.sessionId])).toEqual([
      ['Plan', null],
      ['New', 's1'],
    ])
  })

  it('looks at nothing in a report folder on the thread but its index.html (#3164)', async () => {
    const r = rig(as)
    write(r, REPORT, '<title>Plan</title>')
    put(r, 'img/a.png', 'A')
    const held = new Set<string>()
    const readdir = r.os.files.readdirSync.bind(r.os.files) as (path: string, options?: object) => never
    const lstat = r.os.files.lstatSync.bind(r.os.files) as (path: string, options?: object) => never
    const open = r.os.files.openSync.bind(r.os.files)
    r.os.files.readdirSync = (path: string, options?: object) => (held.add(path), readdir(path, options))
    r.os.files.lstatSync = (path: string, options?: object) => (held.add(path), lstat(path, options))
    r.os.files.openSync = (path, flags, mode) => (held.add(path), open(path, flags, mode))
    expect((await r.reports.list()).map((e) => e.title)).toEqual(['Plan'])
    const folder = r.os.paths.path.join(r.root, REPORT)
    expect([...held].filter((path) => r.os.paths.inside(r.root, path))).toEqual([r.root, folder, r.os.paths.path.join(folder, 'index.html')])
  })

  it('lists the reports again after a look that failed (#3164)', async () => {
    const r = rig(as)
    write(r, REPORT, '<title>Plan</title>')
    const all = r.store.reportLinks.all.bind(r.store.reportLinks)
    r.store.reportLinks.all = () => {
      r.store.reportLinks.all = all
      throw new Error('busy')
    }
    await expect(r.reports.list()).rejects.toThrow('busy')
    expect(await r.reports.list()).toHaveLength(1)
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
