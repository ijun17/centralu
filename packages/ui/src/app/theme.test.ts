import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_UI_PREFERENCES, type PageFile } from '@cc/protocol'
import { applyCachedLook, applyLook, cacheLook, contrast, lookOf, urgencyBreaks, type Rgba } from './theme.js'

const file = (name: string, text: string): PageFile => ({ name, path: `/pages/${name}.html`, text })
const theme = (name: string, base: string, css: string) => file(name, `<meta name="color-scheme" content="${base}"><style>${css}</style>`)
const prefs = (over: Partial<typeof DEFAULT_UI_PREFERENCES>) => ({ ...DEFAULT_UI_PREFERENCES, ...over })

describe('what the window shows', () => {
  it('follows the picked side, never the OS; a stored System mode reads as Dark', () => {
    expect(lookOf(prefs({ themeMode: 'light' }), [])).toEqual({ id: 'light', base: 'light', preset: 'light', sheets: [], templates: [] })
    expect(lookOf(prefs({ themeMode: 'system' }), [])).toMatchObject({ id: 'dark', base: 'dark' })
  })

  it('a theme file stands on our Dark or Light, and the page comes after it', () => {
    const files = [theme('mine', 'dark', 'a {}'), file('Big names', '<style>b {}</style><style>c {}</style>')]
    expect(lookOf(prefs({ themeDark: 'mine', pages: ['Big names'] }), files)).toEqual({ id: 'mine', base: 'dark', preset: 'dark', sheets: ['a {}', 'b {}', 'c {}'], templates: [] })
    expect(lookOf(prefs({ themeDark: 'hc-dark', pages: ['Big names'] }), files)).toEqual({ id: 'hc-dark', base: 'dark', preset: 'hc-dark', sheets: ['b {}', 'c {}'], templates: [] })
  })

  it('several pages come in their order, so the last one counts', () => {
    const files = [file('Big names', '<style>b {}</style>'), file('Serif', '<style>c {}</style>')]
    expect(lookOf(prefs({ pages: ['Serif', 'gone', 'Big names'] }), files).sheets).toEqual(['c {}', 'b {}'])
  })

  it('a page that has become a theme is no page, as in every list', () => {
    expect(lookOf(prefs({ pages: ['mine'] }), [theme('mine', 'light', 'a {}')])).toMatchObject({ id: 'dark', sheets: [] })
  })

  it('a name that finds no file shows ours', () => {
    expect(lookOf(prefs({ themeDark: 'gone', pages: ['gone'] }), [])).toEqual({ id: 'dark', base: 'dark', preset: 'dark', sheets: [], templates: [] })
    expect(lookOf(prefs({ themeDark: 'graphite' }), [])).toMatchObject({ preset: 'dark' })
  })

  it('a file under the name of one of ours takes its place (#2214)', () => {
    expect(lookOf(prefs({ themeDark: 'hc-dark' }), [theme('hc-dark', 'dark', 'a {}')])).toEqual({ id: 'hc-dark', base: 'dark', preset: 'dark', sheets: ['a {}'], templates: [] })
  })
})

describe('putting a look on', () => {
  const heard = vi.fn()
  let root: { dataset: Record<string, string>; style: { removeProperty: () => void } }
  let doc: { documentElement: typeof root; adoptedStyleSheets: { css: string }[] }
  let held: string | null

  beforeEach(() => {
    heard.mockClear()
    held = null
    root = { dataset: {}, style: { removeProperty: () => {} } }
    doc = { documentElement: root, adoptedStyleSheets: [] }
    vi.stubGlobal('document', doc)
    vi.stubGlobal('window', { dispatchEvent: heard })
    vi.stubGlobal('CSSStyleSheet', class { css = ''; cssRules = []; replaceSync(css: string) { this.css = css } })
    vi.stubGlobal('localStorage', { getItem: () => held, setItem: (_: string, v: string) => void (held = v) })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('replaces the styles of the one before, and does nothing for the same look again', () => {
    applyLook({ base: 'dark', preset: 'dark', sheets: ['a {}', 'b {}'], templates: [] })
    expect(doc.adoptedStyleSheets.map((s) => s.css)).toEqual(['a {}', 'b {}'])
    const were = doc.adoptedStyleSheets
    applyLook({ base: 'dark', preset: 'dark', sheets: ['a {}', 'b {}'], templates: [] })
    expect(doc.adoptedStyleSheets).toBe(were)
    applyLook({ base: 'light', preset: 'light', sheets: [], templates: [] })
    expect(doc.adoptedStyleSheets).toEqual([])
    expect(root.dataset).toEqual({ theme: 'light', themeBase: 'light' })
    expect(heard).toHaveBeenCalledTimes(2)
  })

  it('the next start shows the last look before the host has answered', () => {
    cacheLook({ id: 'mine', base: 'dark', preset: 'hc-dark', sheets: ['kept {}'], templates: [] }, 'rgb(1, 2, 3)')
    applyCachedLook()
    expect(root.dataset.theme).toBe('hc-dark')
    expect(doc.adoptedStyleSheets.map((s) => s.css)).toEqual(['kept {}'])
  })

  it('the first start after the update shows the colors, size and fonts the older build kept', () => {
    const kept: Record<string, string> = {
      'cc-theme': JSON.stringify({ mode: 'dark', dark: { base: 'dark', preset: 'dark', tokens: { '--color-ink': '#abc' } }, light: {} }),
      'cc-typography': JSON.stringify({ textSize: 1.1, bodyFont: 'Inter', codeFont: '', lineHeight: 'normal' }),
    }
    vi.stubGlobal('localStorage', { getItem: (key: string) => kept[key] ?? null })
    applyCachedLook()
    expect(doc.adoptedStyleSheets.map((s) => s.css)).toEqual([':root {--color-ink: #abc;--text-zoom: 1.1;--body-font: Inter;}'])
  })

  it('reads the side an older build kept, and nothing that is not ours', () => {
    held = JSON.stringify({ mode: 'light', dark: { base: 'dark', preset: 'dark', tokens: {} }, light: { base: 'light', preset: 'hc-light', tokens: {} } })
    applyCachedLook()
    expect(root.dataset.theme).toBe('hc-light')
    for (const odd of ['null', '3', '{"preset":"sepia","sheets":["x {}"]}', '{"mode":"light"}']) {
      held = odd
      applyCachedLook()
    }
    expect(root.dataset.theme).toBe('hc-light')
  })
})

describe('the urgency order (contrast is urgency)', () => {
  const dark: Record<string, Rgba> = {
    '--color-surface-floor': [29, 29, 29, 1],
    '--color-ink-signal': [255, 255, 255, 1],
    '--color-ink': [245, 245, 247, 1],
    '--color-ink-muted': [176, 176, 181, 1],
    '--color-ink-faint': [142, 142, 147, 1],
  }

  it('holds for the Dark values', () => {
    expect(urgencyBreaks(dark)).toEqual([])
  })

  it('names the surface and the inks when a lower ink stands out as much as a higher one', () => {
    expect(urgencyBreaks({ ...dark, '--color-ink-faint': [200, 200, 200, 1] })).toEqual([
      'On the floor, background information stands out as much as secondary or more.',
    ])
  })

  it('judges a translucent ink by where it lands', () => {
    expect(urgencyBreaks({ ...dark, '--color-ink-muted': [255, 255, 255, 0.2] })).toEqual([
      'On the floor, background information stands out as much as secondary or more.',
    ])
  })

  it('measures contrast the WCAG way', () => {
    expect(contrast([0, 0, 0, 1], [255, 255, 255, 1])).toBeCloseTo(21, 5)
  })
})
