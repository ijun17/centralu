import { REPORT_POST, reportKey, type ReportEntry } from '@cc/protocol/client'
import type { HostCalls, DesktopFilesPort } from '../ports/index.js'
import type { Emit } from './event-bus.js'
import { MemoryFs } from './memory-fs.js'

export class FilesMock {
  readonly existsAsked: { projectId: string; paths: string[]; sessionId?: string }[] = []
  readonly fileOps: { op: 'read' | 'reveal'; projectId: string; path: string; sessionId?: string }[] = []
  readonly sessionFiles = new Map<string, Record<string, string>>()
  readonly memoryFs = new MemoryFs()
  watchedDirs = new Map<string, string[]>()
  readonly trashed: string[] = []
  readonly trashedProjects: string[] = []
  readonly revealed: string[] = []
  readonly revealedImages: string[] = []
  readonly revealedMessageFiles: { sessionId: string; path: string }[] = []

  searchError: string | null = null

  readonly files: HostCalls['files'] = {
    search: async ({ query, limit = 20 }) => {
      if (this.searchError !== null) throw new Error(this.searchError)
      return this.memoryFs.search(query, limit)
    },
  }

  readonly fs: HostCalls['fs'] = {
    listDir: async ({ path }) => this.memoryFs.listDir(path),
    watch: async ({ projectId, paths }) => {
      this.watchedDirs.set(projectId, [...paths])
      return { watched: paths.length }
    },
    readFile: async ({ projectId, path, sessionId }) => {
      this.fileOps.push({ op: 'read', projectId, path, ...(sessionId ? { sessionId } : {}) })
      const own = sessionId ? this.sessionFiles.get(sessionId)?.[path] : undefined
      if (own !== undefined) return { text: own, truncated: false, binary: false, bytes: own.length }
      return this.memoryFs.readFile(path)
    },
    exists: async ({ projectId, paths, sessionId }) => {
      this.existsAsked.push({ projectId, paths: [...paths], ...(sessionId ? { sessionId } : {}) })
      const own = sessionId ? Object.keys(this.sessionFiles.get(sessionId) ?? {}) : []
      const files = [...own, ...Object.keys(this.memoryFs.state.files)]
      return { exists: paths.map((p) => files.some((f) => f === p || f.endsWith(`/${p}`))) }
    },
    resolve: async ({ path }) => this.memoryFs.resolve(path),
    move: async ({ from, toDir }) => this.memoryFs.move(from, toDir),
    importFile: async ({ toDir, name, dataBase64 }) => this.memoryFs.importFile(toDir, name, dataBase64),
  }

  readonly desktopFiles: Pick<DesktopFilesPort, 'trash' | 'trashProjectFolder' | 'revealMessageImage' | 'revealMessageFile' | 'reveal'> = {
    trash: async (_projectId: string, path: string) => {
      this.memoryFs.trash(path)
      this.trashed.push(path)
      return { supported: true }
    },
    trashProjectFolder: async (projectId: string) => {
      this.memoryFs.trash('.')
      this.trashedProjects.push(projectId)
      return { supported: true }
    },
    revealMessageImage: async (file: string) => {
      this.revealedImages.push(file)
      return { supported: true }
    },
    revealMessageFile: async (sessionId: string, path: string) => {
      this.revealedMessageFiles.push({ sessionId, path })
      return { supported: true }
    },
    reveal: async (projectId: string, path: string, sessionId?: string) => {
      this.memoryFs.requireInside(path)
      this.revealed.push(path)
      this.fileOps.push({ op: 'reveal', projectId, path, ...(sessionId ? { sessionId } : {}) })
      return { supported: true }
    },
  }
}

export type MockReport = Omit<ReportEntry, 'machine'> & { machine?: string | null; html: string }

export class ReportsMock {
  readonly reportFiles = new Map<string, ReportEntry & { html: string }>()
  readonly previews = new Map<string, string>()
  readonly removed: string[] = []
  readonly opened: string[] = []
  readonly linked = new Map<string, Set<string>>()
  capturedPng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='

  constructor(private readonly emit: Emit) {}

  write(report: MockReport): void {
    const entry = { ...report, machine: report.machine ?? null }
    this.reportFiles.set(reportKey(entry), entry)
    this.emit({ type: 'reports_changed' })
  }

  readonly reports: HostCalls['reports'] = {
    list: async () => [...this.reportFiles.values()].sort((a, b) => b.modifiedAt - a.modifiedAt).map(({ html: _html, ...entry }) => entry),
    resolve: async ({ sessionId, path }) => {
      const report = [...this.reportFiles.values()].find((r) => path === `${r.path}/index.html`)
      if (!report || !this.linked.get(sessionId)?.has(path)) return null
      const { html: _html, ...entry } = report
      return entry
    },
    frame: async ({ id, machine, capture, print }) => {
      const report = this.reportFiles.get(reportKey({ id, machine: machine ?? null }))
      if (!report) return { url: null, refused: 'gone' }
      const html = capture ? `<script>parent.postMessage({ ${REPORT_POST}: { kind: 'preview', png: '${this.capturedPng}' } }, '*')</script>` : report.html
      return { url: URL.createObjectURL(new Blob([html], { type: 'text/html' })), refused: null, prints: print }
    },
    preview: async ({ id, machine }) => ({ png: this.previews.get(reportKey({ id, machine: machine ?? null })) ?? null }),
    savePreview: async ({ id, png, machine }) => {
      const key = reportKey({ id, machine: machine ?? null })
      if (!this.reportFiles.has(key)) return { saved: false }
      this.previews.set(key, png)
      return { saved: true }
    },
  }

  readonly desktopFiles: Pick<DesktopFilesPort, 'removeReport' | 'openReport'> = {
    removeReport: async (id) => {
      this.removed.push(id)
      this.reportFiles.delete(id)
      this.emit({ type: 'reports_changed' })
      return { supported: true }
    },
    openReport: async (id) => {
      this.opened.push(id)
      return { supported: true }
    },
  }
}
