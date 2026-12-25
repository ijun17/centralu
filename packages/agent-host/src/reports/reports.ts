import { randomBytes } from 'node:crypto'
import { isReportName, linkedReportName, REPORT_FILE, writtenReports, type ReportEntry, type RpcResult } from '@cc/protocol'
import type { ReportLinkRecords } from '../dev-services/store/messages.js'
import { nextRun } from '../kernel/next-run.js'
import { rpcError } from '../kernel/rpc-error.js'
import type { Os, OsWatcher } from '../os/port.js'
import type { HttpRoute } from '../transport/http.js'
import { readReport, reportFileOf, reportNames, reportPageUrl, servableReport, type ReportFile } from './report-files.js'
import type { LinkedReportPages, ReportDocument } from './linked-reports.js'
import { ReportLooks, type ReportLook } from './report-looks.js'
import type { ReportPreviews } from './report-previews.js'
import { captureOnly, LINK_RELAY_SCRIPT } from './report-scripts.js'

const SETTLE_MS = 300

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
  page: (html: string, hostOrigin: string, scripts: readonly string[]) => { csp: string; body: string }
  allowedOrigins: readonly string[]
  hostPort: () => number | null
  secret: string
  changed: () => void
  linked: LinkedReportPages
}

export class Reports {
  private readonly looks: ReportLooks
  private readonly allowed: ReadonlySet<string>
  private readonly watchers = new Map<string, { watcher: OsWatcher; ino: bigint | null }>()
  private timer: { cancel(): void } | null = null
  private closed = false

  readonly list = nextRun(() => this.walk())

  constructor(private readonly deps: ReportsDeps) {
    this.allowed = new Set(deps.allowedOrigins.filter((o) => o !== '' && o !== 'null'))
    this.looks = new ReportLooks(deps.os, deps.root)
  }

  private async walk(): Promise<ReportEntry[]> {
    this.watch()
    const names = reportNames(this.deps.os, this.deps.root)
    if (names) this.keepOnly(names)
    const found: ReportLook[] = []
    for (const id of names ?? []) {
      const look = await this.looks.at(id).catch(() => null)
      if (look) found.push(look)
    }
    const links = this.deps.links.all()
    return found.sort((a, b) => b.modifiedAt - a.modifiedAt || a.id.localeCompare(b.id)).map((look) => this.entry(look, links))
  }

  async resolve(sessionId: string, written: string): Promise<ReportEntry | null> {
    if (!this.deps.repliesName(sessionId, written) && !this.deps.mailsLink(sessionId, written)) return null
    const report = this.linkedFrom(sessionId, written)
    const look = report && (await this.looks.at(report.id))
    return look && this.entry(look, this.deps.links.all())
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

  async preview(id: string): Promise<{ png: string | null }> {
    const report = await this.looks.at(id)
    return { png: report && this.deps.previews.read(id, report.modifiedAt) }
  }

  async savePreview(id: string, modifiedAt: number, png: string): Promise<{ saved: boolean }> {
    return { saved: (await this.looks.at(id))?.modifiedAt === modifiedAt && this.deps.previews.save(id, modifiedAt, png) }
  }

  frame(id: string, hostOrigin: string, capture = false): ReportFrame {
    const port = this.portFor(hostOrigin)
    const refused = servableReport(this.deps.os, this.deps.root, id).refused
    return refused ? { url: null, refused } : { url: reportPageUrl(port, this.deps.secret, id, hostOrigin, capture, null), refused: null }
  }

  frameOn(machine: string | undefined, id: string, hostOrigin: string, capture = false): ReportFrame | Promise<ReportFrame> {
    return machine === undefined ? this.frame(id, hostOrigin, capture) : this.linkedFrame(machine, id, hostOrigin, capture)
  }

  async linkedFrame(machine: string, id: string, hostOrigin: string, capture = false): Promise<ReportFrame> {
    const port = this.portFor(hostOrigin)
    const refused = await this.deps.linked.load(machine, id)
    return refused ? { url: null, refused } : { url: reportPageUrl(port, this.deps.secret, id, hostOrigin, capture, machine), refused: null }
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

  get routes(): HttpRoute[] {
    return [
      {
        method: 'GET',
        path: /\/reports\/([^/]+)\//,
        handle: (req) => this.proxyPage(req.params[0] ?? '', req.query.get('host'), req.query.get('capture') === '1', req.query.get('machine')),
      },
    ]
  }

  close(): void {
    this.closed = true
    for (const path of [...this.watchers.keys()]) this.drop(path)
    this.timer?.cancel()
    this.timer = null
  }

  private async proxyPage(encoded: string, hostOrigin: string | null, capture: boolean, machine: string | null) {
    if (hostOrigin === null || !this.allowed.has(hostOrigin)) return null
    let id: string
    try {
      id = decodeURIComponent(encoded)
    } catch {
      return null
    }
    if (!isReportName(id)) return null
    const html = machine === null ? (await this.documentHtml(id)).html : await this.deps.linked.html(machine, id).catch(() => null)
    if (!html) return null
    const page = capture
      ? this.deps.page(captureOnly(html, randomBytes(16).toString('hex')), hostOrigin, [])
      : this.deps.page(html, hostOrigin, [LINK_RELAY_SCRIPT])
    return { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': page.csp, 'Cache-Control': 'no-store' }, body: page.body }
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
    this.looks.keepOnly(ids)
    this.deps.previews.keepOnly(ids)
    this.deps.links.keepOnly(ids)
  }

  private entry(look: ReportLook, links: ReturnType<ReportLinkRecords['all']>): ReportEntry {
    const link = links.get(look.id)
    const sessionId = link?.sessionId && this.deps.liveSession(link.sessionId) ? link.sessionId : null
    return { ...look, sessionId, projectId: link?.projectId ?? null, machine: null }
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
