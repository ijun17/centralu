import { INTERNAL_DRAG_MIME } from '@cc/protocol/client'
import { isFileDrag, isInternalDrag, isOsFileDrag } from '../files/dragPath.js'

export type DroppedText = { kind: 'link'; url: string; title: string } | { kind: 'text'; text: string }

const LINKABLE = /^(https?:\/\/|mailto:)\S+$/i

function firstUri(list: string): string | null {
  for (const line of list.split(/\r?\n/)) {
    const uri = line.trim()
    if (uri && !uri.startsWith('#')) return uri
  }
  return null
}

export function droppedText(uriList: string, plain: string): DroppedText | null {
  const words = plain.trim()
  const listed = firstUri(uriList)
  const url = listed && LINKABLE.test(listed) ? listed : !listed && LINKABLE.test(words) ? words : null
  if (url) {
    const title = words && !/[\r\n]/.test(words) && words !== url ? words : url
    return { kind: 'link', url, title }
  }
  return words && words !== listed ? { kind: 'text', text: plain } : null
}

export function markdownLink(title: string, url: string): string {
  const t = title.replace(/\s+/g, ' ').trim().replace(/[\\[\]]/g, (c) => `\\${c}`)
  const u = url.replace(/[\s()<>]/g, (c) => (c === '(' ? '%28' : c === ')' ? '%29' : encodeURIComponent(c)))
  return `[${t}](${u})`
}

export function droppedPiece(d: DroppedText): string {
  return d.kind === 'link' ? markdownLink(d.title, d.url) : d.text
}

export function insertAtCaret(text: string, start: number, end: number, piece: string): { text: string; caret: number } {
  const from = Math.max(0, Math.min(start, text.length))
  const to = Math.max(from, Math.min(end, text.length))
  const before = text.slice(0, from)
  const after = text.slice(to)
  const lead = before && !/\s$/.test(before) ? ' ' : ''
  const trail = /^\s/.test(after) ? '' : ' '
  const head = `${before}${lead}${piece}${trail}`
  return { text: `${head}${after}`, caret: head.length }
}

export function isTextDrag(types: readonly string[]): boolean {
  if (types.some((t) => t.startsWith('application/x-cc-') && t !== INTERNAL_DRAG_MIME)) return false
  return types.includes('text/uri-list') || types.includes('text/plain')
}

export function isOutsideLink(types: readonly string[]): boolean {
  return types.includes('text/uri-list') && !types.includes('Files') && !isInternalDrag(types)
}

export function composerTakes(types: readonly string[]): boolean {
  return isTextDrag(types) || isFileDrag(types)
}

export function replyTakes(types: readonly string[], files: boolean): boolean {
  return isTextDrag(types) || (files && isOsFileDrag(types))
}

export function paneTakes(types: readonly string[]): boolean {
  return isOutsideLink(types) || isFileDrag(types)
}
