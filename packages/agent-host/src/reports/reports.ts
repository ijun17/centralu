import { randomBytes } from 'node:crypto'
import { linkedReportName, REPORT_FILE, writtenReports, type ReportEntry, type RpcResult } from '@cc/protocol'
import type { ReportLinkRecords } from '../dev-services/store/messages.js'
import { rpcError } from '../kernel/rpc-error.js'
import type { Os, OsWatcher } from '../os/port.js'
import type { HttpResponse } from '../transport/http.js'
import { listReportFiles, readReport, readTitleOf, reportFileOf, servableReport, type ReportFile } from './report-files.js'
import type { LinkedReportPages, ReportDocument } from './linked-reports.js'
import type { ReportPreviews } from './report-previews.js'
import { captureOnly, withLinkRelay } from './report-scripts.js'

const SETTLE_MS = 300

const PAGES_MAX = 100

const DOCUMENT = 'document'

type ShownPage = { id: string; hostOrigin: string; capture: boolean; machine: string | null; modifiedAt?: number }

export type ReportFrame = RpcResult<'reports.frame'>

export type ReportsDeps = {
  os: Os
  root: string
  links: ReportLinkRecords
  previews: ReportPreviews
  liveSession: (sessionId: string) => boolean
  sessionProject: (sessionId: string) => { projectId: string | null } | null
  repliesName: (sessionId: string, written: string) => boolean
  mailsLink: (sessionId: string, written: string) => boolean
  writtenPath: (sessionId: string, written: string) => string | null
  page: (documentUrl: string, hostOrigin: string) => { csp: string; body: string; documentCsp: string }
  allowedOrigins: readonly string[]
  hostPort: () => number | null
  changed: () => void
  linked: LinkedReportPages
}

function htmlAnswer(body: string, csp: string): HttpResponse {
  return { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': csp, 'Cache-Control': 'no-store' }, body }
}

export class Reports {
  private readonly titles = new Map<string, { modifiedAt: number; size: number; title: string }>()
  private readonly allowed: ReadonlySet<string>
  private readonly watchers = new Map<string, { watcher: OsWatcher; ino: bigint | null }>()
  private readonly pages = new Map<string, ShownPage & { url: string }>()
  private timer: { cancel(): void } | null = null
  private closed = false

  constructor(private readonly deps: ReportsDeps) {
    this.allowed = new Set(deps.allowedOrigins.filter((o) => o !== '' && o !== 'null'))
  }

  list(): ReportEntry[] {
    this.watch()
    const files = listReportFiles(this.deps.os, this.deps.root)
    if (files) this.keepOnly(files.map((r) => r.id))
    const links = this.deps.links.all()
    return (files ?? []).map((r) => this.entry(r, links))
  }

  resolve(sessionId: string, written: string): ReportEntry | null {
    if (!this.deps.repliesName(sessionId, written) && !this.deps.mailsLink(sessionId, written)) return null
    const report = this.linkedFrom(sessionId, written)
    return report && this.entry(report, this.deps.links.all())
  }

  noteLinks(sessionId: string, text: string): void {
    if (!text.includes(REPORT_FILE)) return
    try {
      for (const written of writtenReports(text)) this.linkedFrom(sessionId, written)
    } catch {}
  }

  private linkedFrom(sessionId: string, written: string): ReportFile | null {
    const session = this.deps.sessionProject(sessionId)
    const report = session && this.reportAt(sessionId, written)
    if (report && this.deps.links.link(report.id, sessionId, session.projectId, this.deps.os.clock.now())) this.deps.changed()
    return report
  }

  preview(id: string): { png: string | null } {
    const report = reportFileOf(this.deps.os, this.deps.root, id)
    return { png: report ? this.deps.previews.read(id, report.modifiedAt) : null }
  }

  savePreview(id: string, modifiedAt: number, png: string): { saved: boolean } {
    const report = reportFileOf(this.deps.os, this.deps.root, id)
    return { saved: report?.modifiedAt === modifiedAt && this.deps.previews.save(id, modifiedAt, png) }
  }

  frame(id: string, hostOrigin: string, capture = false): ReportFrame {
    const port = this.portFor(hostOrigin)
    const refused = servableReport(this.deps.os, this.deps.root, id).refused
    return refused ? { url: null, refused } : { url: this.pageUrl(port, { id, hostOrigin, capture, machine: null }), refused: null }
  }

  frameOn(machine: string | undefined, id: string, hostOrigin: string, capture = false, modifiedAt?: number): ReportFrame | Promise<ReportFrame> {
    return machine === undefined ? this.frame(id, hostOrigin, capture) : this.linkedFrame(machine, id, hostOrigin, capture, modifiedAt)
  }

  async linkedFrame(machine: string, id: string, hostOrigin: string, capture = false, modifiedAt?: number): Promise<ReportFrame> {
    const port = this.portFor(hostOrigin)
    const refused = await this.deps.linked.load(machine, id, modifiedAt)
    return refused ? { url: null, refused } : { url: this.pageUrl(port, { id, hostOrigin, capture, machine, modifiedAt }), refused: null }
  }

  async documentHtml(id: string): Promise<ReportDocument> {
    const { refused, report } = servableReport(this.deps.os, this.deps.root, id)
    const html = report && (await readReport(this.deps.os, report))
    return html ? { html, refused: null } : { html: null, refused: refused ?? 'gone' }
  }

  folder(id: string): { path: string } {
    const report = reportFileOf(this.deps.os, this.deps.root, id)
    if (!report) throw rpcError('This report is gone')
    return { path: this.deps.os.paths.path.dirname(report.file) }
  }

  async page(key: string, path: string): Promise<HttpResponse | null> {
    const shown = this.pages.get(key)
    if (!shown) return null
    const { id, hostOrigin, capture, machine, modifiedAt, url } = shown
    const page = this.deps.page(`${url}${DOCUMENT}`, hostOrigin)
    if (path === '/') return htmlAnswer(page.body, page.csp)
    if (path !== `/${DOCUMENT}`) return null
    const html = machine === null ? (await this.documentHtml(id)).html : await this.deps.linked.html(machine, id, modifiedAt).catch(() => null)
    return html ? htmlAnswer(capture ? captureOnly(html, randomBytes(16).toString('hex')) : withLinkRelay(html), page.documentCsp) : null
  }

  close(): void {
    this.closed = true
    for (const path of [...this.watchers.keys()]) this.drop(path)
    this.timer?.cancel()
    this.timer = null
  }

  private pageUrl(port: number, page: ShownPage): string {
    const key = randomBytes(32).toString('base64url')
    const url = `http://127.0.0.1:${port}/${key}/`
    this.pages.set(key, { ...page, url })
    for (const oldest of this.pages.keys()) {
      if (this.pages.size <= PAGES_MAX) break
      this.pages.delete(oldest)
    }
    return url
  }

  private portFor(hostOrigin: string): number {
    if (!this.allowed.has(hostOrigin)) throw rpcError(`Reports cannot be shown from origin ${hostOrigin}`)
    const port = this.deps.hostPort()
    if (port === null) throw rpcError('The host is not listening yet')
    return port
  }

  private reportAt(sessionId: string, written: string): ReportFile | null {
    const abs = this.deps.writtenPath(sessionId, written)
    const id = abs === null ? null : linkedReportName(abs)
    if (abs === null || id === null) return null
    const report = reportFileOf(this.deps.os, this.deps.root, id)
    return report && this.deps.os.paths.same(abs, report.file) ? report : null
  }

  private keepOnly(ids: readonly string[]): void {
    const kept = new Set(ids)
    for (const id of this.titles.keys()) if (!kept.has(id)) this.titles.delete(id)
    this.deps.previews.keepOnly(ids)
    this.deps.links.keepOnly(ids)
  }

  private entry(r: ReportFile, links: ReturnType<ReportLinkRecords['all']>): ReportEntry {
    const link = links.get(r.id)
    const sessionId = link?.sessionId && this.deps.liveSession(link.sessionId) ? link.sessionId : null
    return { id: r.id, title: this.titleOf(r), modifiedAt: r.modifiedAt, path: this.deps.os.paths.path.dirname(r.file), sessionId, projectId: link?.projectId ?? null, machine: null }
  }

  private titleOf(r: ReportFile): string {
    const known = this.titles.get(r.id)
    if (known && known.modifiedAt === r.modifiedAt && known.size === r.size) return known.title
    const title = readTitleOf(this.deps.os, r)
    this.titles.set(r.id, { modifiedAt: r.modifiedAt, size: r.size, title })
    return title
  }

  private watch(): void {
    if (this.closed) return
    const { os, root } = this.deps
    const p = os.paths.path
    const wanted = new Map<string, string | null>()
    if (os.files.existsSync(root)) wanted.set(root, null)
    const parent = p.dirname(root)
    if (os.files.existsSync(parent)) wanted.set(parent, p.basename(root))
    else if (os.files.existsSync(p.dirname(parent))) wanted.set(p.dirname(parent), p.basename(parent))
    for (const [path, held] of this.watchers) {
      if (wanted.has(path) && held.ino === this.inoOf(path)) continue
      this.drop(path)
    }
    for (const [path, only] of wanted) if (!this.watchers.has(path)) this.watchAt(path, only)
  }

  private watchAt(path: string, only: string | null): void {
    const { os } = this.deps
    try {
      const watcher = os.files.watch(path, { recursive: only === null }, (_event, name) => {
        if (this.watchers.get(path)?.watcher !== watcher) return
        if (!os.files.existsSync(path)) this.drop(path)
        else if (only !== null && name !== only) return
        this.settle()
      })
      watcher.on('error', () => {
        this.drop(path)
        this.settle()
      })
      this.watchers.set(path, { watcher, ino: this.inoOf(path) })
    } catch {}
  }

  private drop(path: string): void {
    this.watchers.get(path)?.watcher.close()
    this.watchers.delete(path)
  }

  private inoOf(path: string): bigint | null {
    return this.deps.os.files.statSync(path, { throwIfNoEntry: false })?.ino ?? null
  }

  private settle(): void {
    if (this.closed) return
    this.timer?.cancel()
    this.timer = this.deps.os.clock.setTimeout(() => {
      this.timer = null
      this.watch()
      this.deps.changed()
    }, SETTLE_MS)
  }
}
