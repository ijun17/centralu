import { wireSegments } from '@cc/protocol/client'

function depth(path: string): number {
  return wireSegments(path).length
}

export function suffixMatches(paths: readonly string[], ref: string): string[] {
  if (!ref || ref.startsWith('/')) return []
  const tail = `/${ref}`
  const hits = paths.filter((p) => p === ref || p.endsWith(tail))
  return [...new Set(hits)].sort((a, b) => (a === ref ? -1 : b === ref ? 1 : depth(a) - depth(b) || a.localeCompare(b)))
}
