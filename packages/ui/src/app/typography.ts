import { DEFAULT_UI_PREFERENCES, LineHeight, isRecord, nearestTextSize, type UiPreferences } from '@cc/protocol/client'
import { readStored, writeStored } from './stored.js'

export const DEFAULT_SANS = "'Centralu Sans', -apple-system, BlinkMacSystemFont, 'Apple SD Gothic Neo', system-ui, sans-serif"
export const DEFAULT_MONO = "'Centralu Code', ui-monospace, 'SF Mono', 'JetBrains Mono', Menlo, monospace"

export const LEADING_BODY = 1.65
export const LEADING_CODE = 1.5

const LINE_HEIGHT_FACTORS: Record<LineHeight, number> = { compact: 0.88, normal: 1, relaxed: 1.12 }

export const BODY_FONTS: readonly { value: string; label: string }[] = [
  { value: '', label: 'Centralu Sans (default)' },
  { value: 'system-ui', label: 'System' },
  { value: 'Inter', label: 'Inter' },
  { value: 'Helvetica Neue', label: 'Helvetica Neue' },
  { value: 'Avenir Next', label: 'Avenir Next' },
  { value: 'IBM Plex Sans', label: 'IBM Plex Sans' },
]

export const CODE_FONTS: readonly { value: string; label: string }[] = [
  { value: '', label: 'Centralu Code (default)' },
  { value: 'ui-monospace', label: 'System monospace' },
  { value: 'SF Mono', label: 'SF Mono' },
  { value: 'Menlo', label: 'Menlo' },
  { value: 'JetBrains Mono', label: 'JetBrains Mono' },
  { value: 'Fira Code', label: 'Fira Code' },
  { value: 'Cascadia Code', label: 'Cascadia Code' },
  { value: 'IBM Plex Mono', label: 'IBM Plex Mono' },
  { value: 'Source Code Pro', label: 'Source Code Pro' },
]

const GENERIC = new Set([
  'serif',
  'sans-serif',
  'monospace',
  'cursive',
  'fantasy',
  'system-ui',
  'ui-serif',
  'ui-sans-serif',
  'ui-monospace',
  'ui-rounded',
  'math',
  'emoji',
  'fangsong',
  '-apple-system',
  'blinkmacsystemfont',
])

export function familyList(written: string): string {
  const parts: string[] = []
  for (const raw of written.split(',')) {
    const name = raw.trim()
    if (!name) continue
    if (/^(['"]).*\1$/.test(name) || GENERIC.has(name.toLowerCase())) parts.push(name)
    else parts.push(`"${name.replace(/["\\]/g, '')}"`)
  }
  return parts.join(', ')
}

export function fontStack(written: string, fallback: string): string | null {
  const list = familyList(written)
  return list ? `${list}, ${fallback}` : null
}

export function isUsableFont(written: string): boolean {
  const stack = fontStack(written, 'monospace')
  if (stack === null) return true
  return typeof CSS === 'undefined' || typeof CSS.supports !== 'function' || CSS.supports('font-family', stack)
}

export type Typography = Pick<UiPreferences, 'bodyFont' | 'codeFont' | 'lineHeight' | 'textSize'>

export function typographyOf(prefs: { readonly [K in keyof UiPreferences]?: unknown }): Typography {
  const d = DEFAULT_UI_PREFERENCES
  return {
    bodyFont: typeof prefs.bodyFont === 'string' ? prefs.bodyFont : d.bodyFont,
    codeFont: typeof prefs.codeFont === 'string' ? prefs.codeFont : d.codeFont,
    lineHeight: LineHeight.safeParse(prefs.lineHeight).data ?? d.lineHeight,
    textSize: typeof prefs.textSize === 'number' && Number.isFinite(prefs.textSize) ? nearestTextSize(prefs.textSize) : d.textSize,
  }
}

const round = (n: number) => Math.round(n * 1000) / 1000

export function typographyProperties(t: Typography): Record<string, string> {
  const out: Record<string, string> = {}
  const sans = isUsableFont(t.bodyFont) ? fontStack(t.bodyFont, DEFAULT_SANS) : null
  const mono = isUsableFont(t.codeFont) ? fontStack(t.codeFont, DEFAULT_MONO) : null
  if (sans) out['--font-sans'] = sans
  if (mono) out['--font-mono'] = mono
  const factor = LINE_HEIGHT_FACTORS[t.lineHeight]
  if (factor !== 1) {
    out['--leading-body'] = String(round(LEADING_BODY * factor))
    out['--leading-code'] = String(round(LEADING_CODE * factor))
  }
  return out
}

const PROPERTIES = ['--font-sans', '--font-mono', '--leading-body', '--leading-code'] as const

let applied = '{}'

export function applyTypography(t: Typography, root: HTMLElement = document.documentElement): void {
  const props = typographyProperties(t)
  for (const name of PROPERTIES) {
    if (props[name]) root.style.setProperty(name, props[name])
    else root.style.removeProperty(name)
  }
  const style = root.style as CSSStyleDeclaration & { zoom: string }
  style.zoom = String(t.textSize)
  style.setProperty('--text-zoom', String(t.textSize))
  const key = JSON.stringify(props)
  if (key !== applied) {
    applied = key
    window.dispatchEvent(new CustomEvent('cc-themechange'))
  }
}

const CACHE_KEY = 'cc-typography'

export function cacheTypography(t: Typography): void {
  writeStored(CACHE_KEY, t)
}

export function applyCachedTypography(): void {
  try {
    const cached = readStored(CACHE_KEY)
    if (!isRecord(cached)) return
    applyTypography(typographyOf(cached))
  } catch {}
}
