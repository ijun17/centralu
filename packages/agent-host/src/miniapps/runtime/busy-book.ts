import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { PrivateJsonFile } from '../process/private-json-file.js'

export type BusyRecord = { projectId: string | null; appId: string; reason: string; at: number }

export class BusyBook {
  private readonly doc: PrivateJsonFile<Record<string, unknown>>

  constructor(private readonly file: string) {
    this.doc = new PrivateJsonFile(file, {
      label: 'app-busy.json',
      empty: () => ({}),
      valid: (d): d is Record<string, unknown> => !!d && typeof d === 'object' && !Array.isArray(d),
      lost: 'The mini apps that were busy are not started again.',
      indent: 2,
    })
  }

  list(): BusyRecord[] {
    return Object.values(this.read())
  }

  set(key: string, rec: BusyRecord | null): void {
    const all = this.read()
    if (rec === null && !(key in all)) return
    if (rec === null) delete all[key]
    else all[key] = rec
    try {
      mkdirSync(dirname(this.file), { recursive: true })
      this.doc.write(all)
    } catch (e) {
      console.error(`[mini apps] could not record which mini apps are busy in ${this.file}: ${(e as Error).message}`)
    }
  }

  private read(): Record<string, BusyRecord> {
    const out: Record<string, BusyRecord> = {}
    for (const [k, v] of Object.entries(this.doc.read())) {
      const r = v as Partial<BusyRecord> | null
      if (r && typeof r.appId === 'string' && (r.projectId === null || typeof r.projectId === 'string') && typeof r.reason === 'string') {
        out[k] = { projectId: r.projectId, appId: r.appId, reason: r.reason, at: typeof r.at === 'number' ? r.at : 0 }
      }
    }
    return out
  }
}
