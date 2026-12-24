import { useEffect, useState, useSyncExternalStore } from 'react'
import { isRecord, REPORT_POST, reportKey, type ReportEntry, type ReportPost } from '@cc/protocol/client'
import type { Platform } from '@cc/platform/ports'
import { images } from '../../store/images.js'
import { useHeldImage } from '../session/HeldImage.jsx'

type Shot = Pick<ReportEntry, 'id' | 'modifiedAt' | 'machine'>

export function reportPostOf(data: unknown): ReportPost | null {
  const m = isRecord(data) ? data[REPORT_POST] : undefined
  if (!isRecord(m)) return null
  if (m.kind === 'link' && typeof m.href === 'string') return { kind: 'link', href: m.href }
  if (m.kind === 'preview' && typeof m.png === 'string') return { kind: 'preview', png: m.png }
  return null
}

export const shotKey = (r: Shot) => `report\u0000${reportKey(r)}@${r.modifiedAt}`

export class ReportPreviews {
  private readonly tried = new Set<string>()
  private waiting: Shot[] = []
  private readonly listeners = new Set<() => void>()
  private hosts: symbol[] = []

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  next(): Shot | null {
    return this.waiting[0] ?? null
  }

  host(me: symbol): () => void {
    this.hosts = [...this.hosts, me]
    this.tell()
    return () => {
      this.hosts = this.hosts.filter((h) => h !== me)
      this.tell()
    }
  }

  capturing(me: symbol): boolean {
    return this.hosts[0] === me
  }

  want(platform: Platform, r: Shot): void {
    const key = shotKey(r)
    if (this.tried.has(key)) return
    void images
      .want(key, async () => {
        const { png } = await platform.reports.preview({ id: r.id, machine: r.machine })
        return png ? { ok: true, mime: 'image/png', data: png } : { ok: false, reason: 'not_found', message: '' }
      })
      .then((missing) => missing && this.queue(r, missing.reason !== 'failed'))
  }

  put(r: Shot, png: string): void {
    this.tried.delete(shotKey(r))
    images.put(shotKey(r), { ok: true, mime: 'image/png', data: png })
    this.done(r)
  }

  done(r: Shot): void {
    this.waiting = this.waiting.filter((w) => shotKey(w) !== shotKey(r))
    this.tell()
  }

  private queue(r: Shot, once: boolean): void {
    if (this.tried.has(shotKey(r))) return
    if (once) this.tried.add(shotKey(r))
    this.waiting = [...this.waiting.filter((w) => reportKey(w) !== reportKey(r)), r]
    this.tell()
  }

  private tell(): void {
    for (const listener of this.listeners) listener()
  }
}

export const reportPreviews = new ReportPreviews()

export function useReportPreview(platform: Platform, report: Shot): string | null {
  const image = useHeldImage(shotKey(report))
  useEffect(() => reportPreviews.want(platform, { id: report.id, modifiedAt: report.modifiedAt, machine: report.machine }), [platform, report.id, report.modifiedAt, report.machine])
  return image?.ok ? image.url : null
}

export function useNextCapture(): Shot | null {
  const [me] = useState(() => Symbol('capture host'))
  useEffect(() => reportPreviews.host(me), [me])
  return useSyncExternalStore(reportPreviews.subscribe, () => (reportPreviews.capturing(me) ? reportPreviews.next() : null))
}
