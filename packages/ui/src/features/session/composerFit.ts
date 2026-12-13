let probe: HTMLTextAreaElement | null = null

function getProbe(): HTMLTextAreaElement {
  if (probe?.isConnected) return probe
  const el = document.createElement('textarea')
  el.setAttribute('aria-hidden', 'true')
  el.tabIndex = -1
  el.readOnly = true
  el.dataset.testid = 'composer-fit-probe'
  document.body.appendChild(el)
  probe = el
  return el
}

const COPIED = [
  'fontFamily',
  'fontSize',
  'fontWeight',
  'fontStyle',
  'fontStretch',
  'fontVariant',
  'fontKerning',
  'fontFeatureSettings',
  'fontVariationSettings',
  'textRendering',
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

function fitHeight(el: HTMLTextAreaElement): number | null {
  if (typeof window === 'undefined' || typeof getComputedStyle !== 'function') return null
  const style = getComputedStyle(el)
  const px = (v: string) => parseFloat(v || '0') || 0
  const padding = px(style.paddingTop) + px(style.paddingBottom)
  const border = px(style.borderTopWidth) + px(style.borderBottomWidth)
  const inner = el.offsetWidth - px(style.paddingLeft) - px(style.paddingRight) - px(style.borderLeftWidth) - px(style.borderRightWidth)
  if (!(inner > 0)) return null

  const p = getProbe()
  for (const k of COPIED) p.style[k] = style[k]
  p.style.boxSizing = 'content-box'
  p.style.padding = '0'
  p.style.border = '0'
  p.style.width = `${inner}px`
  p.style.height = '0'
  p.style.minHeight = '0'
  p.style.position = 'absolute'
  p.style.top = '0'
  p.style.left = '-9999px'
  p.style.visibility = 'hidden'
  p.style.overflow = 'hidden'
  p.style.resize = 'none'
  p.value = el.value
  const text = p.scrollHeight
  p.value = ''
  return text + padding + border
}

const COMPOSER_MAX_H = 160

export function fitComposerHeight(el: HTMLTextAreaElement): void {
  const wanted = fitHeight(el)
  if (wanted === null) el.style.height = 'auto'
  el.style.height = `${Math.min(wanted ?? el.scrollHeight, COMPOSER_MAX_H)}px`
}
