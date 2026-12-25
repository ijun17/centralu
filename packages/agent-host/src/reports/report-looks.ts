import type { ReportEntry } from '@cc/protocol'
import type { Os } from '../os/port.js'
import { modifiedAtOf, readTitleOf, reportFileOf, type ReportFile } from './report-files.js'

export type ReportLook = Pick<ReportEntry, 'id' | 'title' | 'modifiedAt' | 'path'>

export class ReportLooks {
  private readonly titles = new Map<string, { modifiedAt: number; size: number; title: string }>()

  constructor(
    private readonly os: Os,
    private readonly root: string,
  ) {}

  async at(id: string): Promise<ReportLook | null> {
    const report = reportFileOf(this.os, this.root, id)
    if (!report) return null
    const modifiedAt = await modifiedAtOf(this.os, report)
    return { id, path: this.os.paths.path.dirname(report.file), modifiedAt, title: await this.titleOf(report, modifiedAt) }
  }

  keepOnly(ids: readonly string[]): void {
    const kept = new Set(ids)
    for (const id of this.titles.keys()) if (!kept.has(id)) this.titles.delete(id)
  }

  private async titleOf(report: ReportFile, modifiedAt: number): Promise<string> {
    const { size } = report.stats
    const known = this.titles.get(report.id)
    if (known && known.modifiedAt === modifiedAt && known.size === size) return known.title
    const title = await readTitleOf(this.os, report)
    this.titles.set(report.id, { modifiedAt, size, title })
    return title
  }
}
