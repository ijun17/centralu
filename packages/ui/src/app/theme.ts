import { THEME_PRESETS, isRecord, readPage, shownTheme, type PageFile, type PageTemplate, type ThemeBase, type UiPreferences } from '@cc/protocol/client'
import { dropUnfit } from '../page/takes.js'
import { wearTemplates } from '../page/templates.js'
import { readStored, writeStored } from './stored.js'

export { THEME_PRESETS }

export type Look = { id: string; base: ThemeBase; preset: string; sheets: readonly string[]; templates: readonly PageTemplate[] }

export function lookOf(prefs: Pick<UiPreferences, 'themeMode' | 'themeDark' | 'themeLight' | 'pages'>, files: readonly PageFile[]): Look {
  const sheetsOf = (name: string) => readPage(files.find((f) => f.name === name)?.text ?? '')
  const id = shownTheme(prefs)
  const theme = sheetsOf(id)
  const pages = (prefs.pages ?? []).map(sheetsOf).filter((page) => !page.base)
  const on = [...(theme.base ? [theme] : []), ...pages]
  const base = theme.base ?? (prefs.themeMode === 'light' ? 'light' : 'dark')
  const preset = THEME_PRESETS.find((p) => p.id === (theme.base ? theme.base : id)) ?? THEME_PRESETS.find((p) => p.id === base)!
  return {
    id: theme.base ? id : preset.id,
    base: preset.base,
    preset: preset.id,
    sheets: on.flatMap((file) => file.styles.map((s) => s.text)),
    templates: on.flatMap((file) => file.templates.map((t) => ({ for: t.for, text: t.text }))),
  }
}

let applied = ''

export function applyLook({ base, preset, sheets, templates }: Omit<Look, 'id'>): void {
  const root = document.documentElement
  root.style.removeProperty('background-color')
  root.style.removeProperty('color-scheme')
  const next = JSON.stringify([base, preset, sheets, templates])
  if (next === applied) return
  applied = next
  root.dataset.theme = preset
  root.dataset.themeBase = base
  document.adoptedStyleSheets = sheets.map((css) => {
    const sheet = new CSSStyleSheet()
    sheet.replaceSync(css)
    dropUnfit(sheet.cssRules)
    return sheet
  })
  wearTemplates(templates)
  window.dispatchEvent(new CustomEvent('cc-themechange'))
}

const CACHE_KEY = 'cc-theme'

export function cacheLook({ base, preset, sheets, templates }: Look, floor: string): void {
  writeStored(CACHE_KEY, { base, preset, sheets, templates, floor })
}

const fromBeforePages = (tokens: unknown, text: unknown): string => {
  const { textSize, bodyFont, codeFont } = isRecord(text) ? text : {}
  const values = Object.entries({ ...(isRecord(tokens) ? tokens : {}), '--text-zoom': textSize, '--body-font': bodyFont, '--code-font': codeFont })
  return `:root {${values.map(([name, value]) => (typeof value === 'string' || typeof value === 'number') && value !== '' ? `${name}: ${value};` : '').join('')}}`
}

const isTemplate = (held: unknown): held is PageTemplate => isRecord(held) && typeof held.for === 'string' && typeof held.text === 'string'

export function applyCachedLook(): void {
  const held = readStored(CACHE_KEY)
  if (!isRecord(held)) return
  const look = held.mode === 'light' ? held.light : (held.dark ?? held)
  if (!isRecord(look)) return
  const preset = THEME_PRESETS.find((p) => p.id === look.preset)
  if (preset) applyLook({ base: preset.base, preset: preset.id, sheets: Array.isArray(look.sheets) ? look.sheets.map(String) : [fromBeforePages(look.tokens, readStored('cc-typography'))], templates: Array.isArray(look.templates) ? look.templates.filter(isTemplate) : [] })
}

export const READING_SURFACES = [
  ['--color-surface-floor', 'the floor'],
  ['--color-surface-side', 'the sidebar'],
  ['--color-surface-raised', 'raised surfaces'],
  ['--color-surface-reading', 'the conversation'],
  ['--color-surface-reading-raised', 'cards in the conversation'],
] as const

export const INK_ORDER = [
  ['--color-ink-signal', 'signal'],
  ['--color-ink', 'text'],
  ['--color-ink-muted', 'secondary'],
  ['--color-ink-faint', 'background information'],
] as const

export type Rgba = [number, number, number, number]

function luminance([r, g, b]: Rgba): number {
  const lin = (c: number) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

function over(top: Rgba, bottom: Rgba): Rgba {
  const a = top[3]
  return [top[0] * a + bottom[0] * (1 - a), top[1] * a + bottom[1] * (1 - a), top[2] * a + bottom[2] * (1 - a), 1]
}

export function contrast(a: Rgba, b: Rgba): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number]
  return (hi + 0.05) / (lo + 0.05)
}

export function inkContrasts(colors: Record<string, Rgba>): { surface: (typeof READING_SURFACES)[number]; ratios: (number | null)[] }[] {
  return READING_SURFACES.flatMap((surface) => {
    const found = colors[surface[0]]
    if (!found) return []
    const ground = found[3] < 1 ? over(found, [0, 0, 0, 1]) : found
    const ratios = INK_ORDER.map(([name]) => {
      const ink = colors[name]
      return ink ? contrast(over(ink, ground), ground) : null
    })
    return [{ surface, ratios }]
  })
}

export function urgencyBreaks(colors: Record<string, Rgba>): string[] {
  const breaks: string[] = []
  for (const { surface: [, surfaceLabel], ratios } of inkContrasts(colors)) {
    for (let i = 0; i + 1 < INK_ORDER.length; i++) {
      const [a, b] = [ratios[i], ratios[i + 1]]
      if (a == null || b == null) continue
      if (!(a > b)) {
        breaks.push(`On ${surfaceLabel}, ${INK_ORDER[i + 1]![1]} stands out as much as ${INK_ORDER[i]![1]} or more.`)
      }
    }
  }
  return breaks
}

export function resolveColors(names: readonly string[]): Record<string, Rgba> {
  const root = document.documentElement
  const probe = document.createElement('div')
  probe.style.display = 'none'
  root.appendChild(probe)
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 1
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  const out: Record<string, Rgba> = {}
  try {
    for (const name of names) {
      probe.style.color = `var(${name})`
      const computed = getComputedStyle(probe).color
      if (!ctx) continue
      ctx.clearRect(0, 0, 1, 1)
      ctx.fillStyle = '#000'
      ctx.fillStyle = computed
      ctx.fillRect(0, 0, 1, 1)
      const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data
      out[name] = [r!, g!, b!, a! / 255]
    }
  } finally {
    probe.remove()
  }
  return out
}
