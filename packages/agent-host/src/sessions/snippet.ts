export function windowAround(body: string, query: string, radius: number): string {
  const text = body.replace(/\s+/g, ' ').trim()
  if (text.length <= radius * 2) return text

  const at = text.toLowerCase().indexOf(query.trim().toLowerCase())
  if (at < 0) return text.slice(0, radius * 2) + '…'

  const start = Math.max(0, at - radius)
  const end = Math.min(text.length, at + query.length + radius)
  return (start > 0 ? '…' : '') + text.slice(start, end) + (end < text.length ? '…' : '')
}

const MESSAGE_MARK = /^\[(?:agent|person|predecessor|person, to the predecessor|(?:session|mini app) "(?:[^"\\]|\\.)*")\]/

export function windowAroundLines(context: string, query: string, radius: number): string {
  const text = context
    .split('\n')
    .map((line) => (line.startsWith('  ') ? '  ' : '') + line.replace(/\s+/g, ' ').trim())
    .join('\n')
  if (text.length <= radius * 2) return text
  const at = text.toLowerCase().indexOf(query.trim().toLowerCase())
  let start = at < 0 ? 0 : Math.max(0, at - radius)
  const end = at < 0 ? radius * 2 : Math.min(text.length, at + query.length + radius)
  let first = text.lastIndexOf('\n', start - 1) + 1
  while (first > 0 && text.startsWith('  ', first)) first = text.lastIndexOf('\n', first - 2) + 1
  const mark = MESSAGE_MARK.exec(text.slice(first))?.[0]
  if (mark && start < first + mark.length) start = first
  const lead = start === 0 ? '' : start === first ? '…\n' : mark ? `${mark} …` : '…'
  return lead + text.slice(start, end) + (end < text.length ? '…' : '')
}

export function dedupeNearbyHits<T extends { sessionId: string; seq: number }>(hits: T[], gap = 40): T[] {
  const kept: T[] = []
  const bySession = new Map<string, number[]>()
  for (const h of hits) {
    const seen = bySession.get(h.sessionId) ?? []
    if (seen.some((s) => Math.abs(s - h.seq) <= gap)) continue
    seen.push(h.seq)
    bySession.set(h.sessionId, seen)
    kept.push(h)
  }
  return kept
}

export function takeInTurns<T>(lists: readonly (readonly T[])[], limit: number): T[] {
  const out: T[] = []
  for (let i = 0; out.length < limit; i++) {
    let any = false
    for (const list of lists) {
      if (i >= list.length) continue
      any = true
      out.push(list[i]!)
      if (out.length >= limit) break
    }
    if (!any) break
  }
  return out
}
