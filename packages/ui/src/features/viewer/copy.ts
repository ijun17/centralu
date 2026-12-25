export type Caret = { line: number; column: number }

export const LINE_END = Number.MAX_SAFE_INTEGER

export type CopyLine = { text: string; prefix?: string }

export const TRUNCATED_NOTICE = '…file is large; showing part of it. Open in your IDE to see the rest.'

const clamp = (n: number, max: number): number => (n < 0 ? 0 : n > max ? max : n)

export function buildCopyText(lines: CopyLine[], a: Caret, b: Caret): string {
  if (lines.length === 0) return ''
  const forwards = a.line < b.line || (a.line === b.line && a.column <= b.column)
  const [from, to] = forwards ? [a, b] : [b, a]
  const first = clamp(from.line, lines.length - 1)
  const last = clamp(to.line, lines.length - 1)

  const out: string[] = []
  for (let i = first; i <= last; i++) {
    const { text, prefix = '' } = lines[i]!
    const start = i === first ? clamp(from.column, text.length) : 0
    const end = i === last ? clamp(to.column, text.length) : text.length
    out.push((start === 0 ? prefix : '') + text.slice(start, end))
  }
  return out.join('\n')
}

export function wholeFileText(text: string, truncated: boolean): string {
  return truncated ? `${text}\n${TRUNCATED_NOTICE}` : text
}

export function caretAt(node: Node | null, offset: number): Caret | null {
  if (!node) return null
  const el = node.nodeType === Node.TEXT_NODE ? node.parentElement : (node as Element)
  const row = el?.closest<HTMLElement>('[data-line]')
  const line = Number(row?.dataset.line)
  if (!row || !Number.isInteger(line)) return null

  const code = row.querySelector('[data-code]')
  const inCode = !!code && code.contains(node)
  if (node.nodeType === Node.TEXT_NODE) return { line, column: inCode ? offset : 0 }
  return { line, column: offset > 0 && (inCode || el === row) ? LINE_END : 0 }
}

export function selectedText(p: {
  selection: Selection | null
  root: HTMLElement
  lines: CopyLine[]
  lastAnchor: Caret | null
  anchorMoved?: boolean
  releasedAt?: number | null
}): string | null {
  const sel = p.selection
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null
  if (!sel.getRangeAt(0).intersectsNode(p.root)) return null

  let anchor = p.anchorMoved && p.lastAnchor ? p.lastAnchor : caretAt(sel.anchorNode, sel.anchorOffset)
  let focus = caretAt(sel.focusNode, sel.focusOffset)
  const walked = !!sel.anchorNode && p.root.contains(sel.anchorNode)
  if (!anchor && p.lastAnchor && (walked || focus)) anchor = p.lastAnchor
  if (!anchor && !focus) {
    const rows = touchedRows(p.root, sel)
    if (rows.length === 0) return null
    return buildCopyText(p.lines, { line: Number(rows[0]!.dataset.line), column: 0 }, { line: Number(rows.at(-1)!.dataset.line), column: LINE_END })
  }
  if (!anchor) anchor = missingEnd(p.root, sel, sel.anchorNode, sel.focusNode)
  else if (!focus) {
    focus = missingEnd(p.root, sel, sel.focusNode, sel.anchorNode, p.releasedAt)
    if (!focus && touchedRows(p.root, sel).length === 0) focus = edgeCaret(p.root, sel.focusNode)
  }
  return anchor && focus ? buildCopyText(p.lines, anchor, focus) : null
}

const touchedRows = (root: HTMLElement, sel: Selection): HTMLElement[] =>
  [...root.querySelectorAll<HTMLElement>('[data-line]')].filter((r) => sel.containsNode(r, true))

function missingEnd(root: HTMLElement, sel: Selection, node: Node | null, present: Node | null, releasedAt?: number | null): Caret | null {
  if (!node) return null
  const before = !!present && !!(present.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_PRECEDING)
  const area = root.getBoundingClientRect()
  if (root.contains(node)) return paneEdge(root, area, before ? 'top' : 'bottom')
  const at = node.contains(root) ? null : endRect(node)
  if (at) {
    if (at.bottom <= area.top) return paneEdge(root, area, 'top')
    if (at.top >= area.bottom) return paneEdge(root, area, 'bottom')
    if (at.right > area.left && at.left < area.right) return paneEdge(root, area, (releasedAt ?? midpoint(at)) >= midpoint(area) ? 'bottom' : 'top')
  }
  const rows = touchedRows(root, sel)
  if (rows.length === 0) return null
  return before ? { line: Number(rows[0]!.dataset.line), column: 0 } : { line: Number(rows.at(-1)!.dataset.line), column: LINE_END }
}

const midpoint = (r: { top: number; bottom: number }): number => (r.top + r.bottom) / 2

function endRect(node: Node): DOMRect | null {
  let r: DOMRect | null
  if (node.nodeType === Node.TEXT_NODE) {
    if (typeof document !== 'undefined') {
      const range = document.createRange()
      range.selectNodeContents(node)
      r = range.getBoundingClientRect()
    } else {
      r = node.parentElement?.getBoundingClientRect() ?? null
    }
  } else {
    r = (node as Element).getBoundingClientRect()
  }
  return r && (r.width > 0 || r.height > 0) ? r : null
}

function paneEdge(root: HTMLElement, area: DOMRect, edge: 'top' | 'bottom'): Caret | null {
  const rows = [...root.querySelectorAll<HTMLElement>('[data-line]')].map((r) => ({ r, box: r.getBoundingClientRect() }))
  const line = (r: HTMLElement | undefined) => (r ? Number(r.dataset.line) : NaN)
  if (edge === 'bottom') {
    const last = line(rows.filter((x) => x.box.top < area.bottom).at(-1)?.r)
    return Number.isInteger(last) ? { line: last, column: LINE_END } : null
  }
  const first = line(rows.find((x) => x.box.bottom > area.top)?.r)
  return Number.isInteger(first) ? { line: first, column: 0 } : null
}

function edgeCaret(root: HTMLElement, node: Node | null): Caret | null {
  if (!node || root.contains(node)) return null
  const at = endRect(node)
  if (!at) return null
  const area = root.getBoundingClientRect()
  return paneEdge(root, area, midpoint(at) >= midpoint(area) ? 'bottom' : 'top')
}
