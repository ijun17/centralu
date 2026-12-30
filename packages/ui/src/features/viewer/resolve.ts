import { pathText } from '../../app/format.js'
import { wireSegments } from '@cc/protocol/client'

function depth(path: string): number {
  return wireSegments(path).length
}

export function suffixMatches(paths: readonly string[], ref: string): string[] {
  if (!ref || ref.startsWith('/')) return []
  const tail = `/${pathText(ref)}`
  const hits = paths.filter((p) => `/${pathText(p)}`.endsWith(tail))
  return [...new Set(hits)].sort((a, b) => depth(a) - depth(b) || a.localeCompare(b))
}
