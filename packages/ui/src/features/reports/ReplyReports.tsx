import { useEffect, useState } from 'react'
import { reportKey, writtenReports, type MailItem, type ReportEntry } from '@cc/protocol/client'
import type { Platform } from '@cc/platform/ports'
import { usePlatform } from '../../app/PlatformProvider.jsx'
import { useStore } from '../../store/store.js'
import { reportNameOf, reportsNamed } from './reportNames.js'
import { PreviewCapture } from './PreviewCapture.jsx'
import { ReportRow, ReportRowLoading } from './ReportCard.jsx'

export function linkedOnce(found: readonly (ReportEntry | null)[]): ReportEntry[] {
  const byId = new Map<string, ReportEntry>()
  for (const r of found) if (r && !byId.has(reportKey(r))) byId.set(reportKey(r), r)
  return [...byId.values()]
}

export function stillListed(linked: readonly ReportEntry[], listed: readonly ReportEntry[] | null): ReportEntry[] {
  return linked.flatMap((r) => (listed ? listed.filter((l) => reportKey(l) === reportKey(r)) : [r]))
}

export function linksWorthAsking(written: readonly string[], listed: readonly ReportEntry[] | null): { links: readonly string[]; listedAs: string } {
  const named = listed?.filter((r) => written.some((w) => reportNameOf(w) === r.id))
  return { links: named ? written.filter((w) => named.some((r) => r.id === reportNameOf(w))) : written, listedAs: named?.map(reportKey).join('\n') ?? '' }
}

const resolved = new Map<string, ReportEntry>()

const linkKey = (sessionId: string, written: string) => `${sessionId}\n${written}`

export function knownLinks(sessionId: string, written: readonly string[]): ReportEntry[] | null {
  const cached = written.filter((w) => resolved.has(linkKey(sessionId, w)))
  if (reportsNamed(cached).length < reportsNamed(written).length) return null
  return linkedOnce(cached.map((w) => resolved.get(linkKey(sessionId, w)) ?? null))
}

export async function resolveLinks(platform: Platform, sessionId: string, written: readonly string[]): Promise<ReportEntry[]> {
  const one = async (w: string) => {
    const r = resolved.get(linkKey(sessionId, w)) ?? (await platform.reports.resolve({ sessionId, path: w }).catch(() => null))
    if (r) resolved.set(linkKey(sessionId, w), r)
    return r
  }
  return linkedOnce(await Promise.all(written.map(one)))
}

export function ReplyReports({ sessionId, written, className = 'pt-2' }: { sessionId: string; written: readonly string[]; className?: string }) {
  const platform = usePlatform()
  const listed = useStore((s) => s.reports)
  const { links, listedAs } = linksWorthAsking(written, listed)
  const linksKey = links.join('\n')
  const [found, setFound] = useState<ReportEntry[] | null>(null)

  useEffect(() => {
    const paths = linksKey ? linksKey.split('\n') : []
    if (knownLinks(sessionId, paths)) return
    let live = true
    void resolveLinks(platform, sessionId, paths).then((all) => {
      if (live) setFound(all)
    })
    return () => {
      live = false
    }
  }, [platform, sessionId, linksKey, listedAs])

  const known = knownLinks(sessionId, links) ?? found
  const shown = stillListed(known ?? [], listed)
  if (known && shown.length === 0) return null
  return (
    <div role="group" aria-label="Linked reports" className={`cc-fade flex w-full flex-col gap-2.5 ${className}`} data-testid="reply-reports">
      {known === null
        ? reportsNamed(links).map((name) => <ReportRowLoading key={name} />)
        : shown.map((r) => <ReportRow key={reportKey(r)} report={r} onOpen={() => useStore.getState().openReport(reportKey(r), r)} />)}
      {known !== null && <PreviewCapture />}
    </div>
  )
}

export function MailReports({ mail: { sender, body }, className }: { mail: Pick<MailItem, 'sender' | 'body'>; className?: string }) {
  const written = sender.sessionId ? writtenReports(body) : []
  return sender.sessionId && written.length > 0 ? <ReplyReports sessionId={sender.sessionId} written={written} className={className} /> : null
}
