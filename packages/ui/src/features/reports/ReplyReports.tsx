import { useEffect, useMemo, useState } from 'react'
import { reportKey, writtenReports, type ReportEntry } from '@cc/protocol/client'
import type { Platform } from '@cc/platform/ports'
import { usePlatform } from '../../app/PlatformProvider.jsx'
import { useStore } from '../../store/store.js'
import { PreviewCapture } from './PreviewCapture.jsx'
import { ReportCard } from './ReportCard.jsx'

export function linkedOnce(found: readonly (ReportEntry | null)[]): ReportEntry[] {
  const byId = new Map<string, ReportEntry>()
  for (const r of found) if (r && !byId.has(reportKey(r))) byId.set(reportKey(r), r)
  return [...byId.values()]
}

export function stillListed(linked: readonly ReportEntry[], listed: readonly ReportEntry[] | null): ReportEntry[] {
  return linked.flatMap((r) => (listed ? listed.filter((l) => reportKey(l) === reportKey(r)) : [r]))
}

const resolved = new Map<string, ReportEntry>()

const linkKey = (sessionId: string, written: string) => `${sessionId}\n${written}`

export function knownLinks(sessionId: string, written: readonly string[]): ReportEntry[] | null {
  const known = written.map((w) => resolved.get(linkKey(sessionId, w)) ?? null)
  return known.every((r) => r !== null) ? linkedOnce(known) : null
}

export async function resolveLinks(platform: Platform, sessionId: string, written: readonly string[]): Promise<ReportEntry[]> {
  const one = async (w: string) => {
    const r = resolved.get(linkKey(sessionId, w)) ?? (await platform.reports.resolve(sessionId, w).catch(() => null))
    if (r) resolved.set(linkKey(sessionId, w), r)
    return r
  }
  return linkedOnce(await Promise.all(written.map(one)))
}

export function ReplyReports({ sessionId, texts }: { sessionId: string; texts: readonly string[] }) {
  const platform = usePlatform()
  const joined = texts.join('\n')
  const written = useMemo(() => writtenReports(joined), [joined])
  const writtenKey = written.join('\n')
  const listed = useStore((s) => s.reports)
  const [found, setFound] = useState<ReportEntry[] | null>(null)

  useEffect(() => {
    const paths = writtenKey ? writtenKey.split('\n') : []
    if (paths.length === 0 || knownLinks(sessionId, paths)) return
    let live = true
    void resolveLinks(platform, sessionId, paths).then((all) => {
      if (live) setFound(all)
    })
    return () => {
      live = false
    }
  }, [platform, sessionId, writtenKey, listed])

  if (written.length === 0) return null
  const known = knownLinks(sessionId, written) ?? found
  const shown = stillListed(known ?? [], listed)
  if (known && shown.length === 0) return null
  return (
    <div role="group" aria-label="Reports in this reply" className="cc-fade grid max-w-[36rem] grid-cols-2 gap-3 pt-2" data-testid="reply-reports">
      {known === null
        ? written.map((w) => <div key={w} className="aspect-[16/10] rounded-lg border border-line bg-surface-deck" aria-hidden />)
        : shown.map((r) => <ReportCard key={reportKey(r)} report={r} onOpen={() => useStore.getState().openReport(reportKey(r))} />)}
      {known !== null && <PreviewCapture />}
    </div>
  )
}
