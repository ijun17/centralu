export function rowsFromMetrics(
  caretTop: number,
  contentHeight: number,
  lineHeight: number,
): { first: boolean; last: boolean } | null {
  if (!(lineHeight > 0) || !(contentHeight > 0)) return null
  const slack = lineHeight / 2
  return {
    first: caretTop < slack,
    last: caretTop + lineHeight > contentHeight - slack,
  }
}

let mirror: HTMLDivElement | null = null

function getMirror(): HTMLDivElement {
  if (mirror?.isConnected) return mirror
  const el = document.createElement('div')
  el.setAttribute('aria-hidden', 'true')
  el.dataset.testid = 'caret-mirror'
  document.body.appendChild(el)
  mirror = el
  return el
}

const COPIED = [
  'fontFamily',
  'fontSize',
  'fontWeight',
  'fontStyle',
  'fontVariant',
  'letterSpacing',
  'textTransform',
  'textIndent',
  'wordSpacing',
  'lineHeight',
  'whiteSpace',
  'overflowWrap',
  'wordBreak',
  'tabSize',
] as const

function measure(el: HTMLTextAreaElement): { caretTop: number; contentHeight: number; lineHeight: number } | null {
  if (typeof window === 'undefined' || typeof getComputedStyle !== 'function') return null
  const style = getComputedStyle(el)
  const inner = el.clientWidth - parseFloat(style.paddingLeft || '0') - parseFloat(style.paddingRight || '0')
  if (!(inner > 0)) return null

  const m = getMirror()
  for (const k of COPIED) m.style[k] = style[k]
  m.style.padding = '0'
  m.style.border = '0'
  m.style.width = `${inner}px`
  m.style.position = 'absolute'
  m.style.top = '0'
  m.style.left = '-9999px'
  m.style.visibility = 'hidden'
  m.style.whiteSpace = style.whiteSpace === 'nowrap' ? 'pre' : 'pre-wrap'
  m.style.overflowWrap = style.overflowWrap === 'normal' ? 'break-word' : style.overflowWrap

  const caret = el.selectionStart ?? 0
  const value = el.value
  m.textContent = value.slice(0, caret)
  const rest = document.createElement('span')
  rest.textContent = value.slice(caret) || '.'
  m.appendChild(rest)

  const caretTop = rest.offsetTop
  const contentHeight = m.scrollHeight
  let lineHeight = parseFloat(style.lineHeight)
  if (!(lineHeight > 0)) {
    m.textContent = 'x'
    lineHeight = m.scrollHeight
  }
  m.textContent = ''
  return { caretTop, contentHeight, lineHeight }
}

export type CaretStep = { top: number; dir: -1 | 1 }

export function steppedTop(caretTop: number, lineHeight: number, before: CaretStep | null): number {
  const reached = before ? before.top + before.dir * lineHeight : caretTop
  return Math.abs(caretTop - lineHeight - reached) < lineHeight / 2 ? reached : caretTop
}

export function visualLine(el: HTMLTextAreaElement, before: CaretStep | null): { top: number; first: boolean; last: boolean } | null {
  const m = measure(el)
  if (!m) return null
  const top = steppedTop(m.caretTop, m.lineHeight, before)
  const rows = rowsFromMetrics(top, m.contentHeight, m.lineHeight)
  return rows && { top, ...rows }
}
