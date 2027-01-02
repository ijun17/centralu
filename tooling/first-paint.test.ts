import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { THEME_PRESETS } from '../packages/ui/src/app/theme.js'

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

function inlineScript(page: string): string {
  const scripts = [...read(page).matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]!)
  expect(scripts, `${page} should carry exactly one inline script`).toHaveLength(1)
  return scripts[0]!
}

function scriptSrc(): string[] {
  const conf = JSON.parse(read('apps/desktop/src-tauri/tauri.conf.json')) as { app: { security: { csp: string } } }
  const directive = conf.app.security.csp
    .split(';')
    .map((d) => d.trim().split(/\s+/))
    .find(([name]) => name === 'script-src')
  return directive!.slice(1)
}

type Cache = Record<string, unknown> | string | null

function firstPaint(cache: Cache, systemDark = true): { backgroundColor?: string; colorScheme?: string } {
  const style: { backgroundColor?: string; colorScheme?: string } = {}
  runInNewContext(inlineScript('apps/desktop/index.html'), {
    localStorage: { getItem: (k: string) => (k === 'cc-theme' && cache !== null ? (typeof cache === 'string' ? cache : JSON.stringify(cache)) : null) },
    matchMedia: (q: string) => ({ matches: q === '(prefers-color-scheme: dark)' ? systemDark : false }),
    CSS: { supports: (_p: string, v: string) => /^(#[0-9a-f]{3,8}|rgb\([\d, ]+\))$/i.test(v) },
    document: { documentElement: { style } },
  })
  return style
}

const side = (id: string, base: string, tokens: Record<string, string> = {}) => ({ id, name: id, base, preset: id, tokens, accent: null })
const choice = (mode: string, dark = side('dark', 'dark'), light = side('light', 'light')) => ({ mode, dark, light })

describe('the first paint (#340)', () => {
  it('is allowed by the desktop CSP: script-src is our own files plus this one inline script, by hash', () => {
    const hash = `'sha256-${createHash('sha256').update(inlineScript('apps/desktop/index.html')).digest('base64')}'`
    expect(scriptSrc()).toEqual(["'self'", hash])
  })

  it('is the same script on the desktop and the web page', () => {
    expect(inlineScript('apps/web/index.html')).toBe(inlineScript('apps/desktop/index.html'))
  })

  it('knows every preset, with the floor the stylesheet gives it', () => {
    const css = read('packages/ui/src/styles/index.css')
    const floorIn = (block: RegExp) => new RegExp(`${block.source}[^}]*?--color-surface-floor:\\s*(#[0-9a-f]+)`, 'i').exec(css)?.[1]
    const fromCss: Record<string, string | undefined> = { dark: floorIn(/@theme\s*\{/) }
    for (const p of THEME_PRESETS.filter((p) => p.id !== 'dark')) fromCss[p.id] = floorIn(new RegExp(`\\[data-theme='${p.id}'\\]\\)\\s*\\{`))
    const floors = /var floors = (\{[^}]*\})/.exec(inlineScript('apps/desktop/index.html'))![1]!
    expect(runInNewContext(`(${floors})`)).toEqual(fromCss)
  })

  it('paints the dark floor when nothing is cached, or the cache is unreadable', () => {
    expect(firstPaint(null)).toEqual({ backgroundColor: '#1d1d1d', colorScheme: 'dark' })
    expect(firstPaint('{not json')).toEqual({ backgroundColor: '#1d1d1d', colorScheme: 'dark' })
    expect(firstPaint(null, false)).toEqual({ backgroundColor: '#1d1d1d', colorScheme: 'dark' })
  })

  it('paints the floor and the side of the look the last run kept, and the floor of its preset when that one is no color', () => {
    const kept = { base: 'light', preset: 'light', sheets: [':root {}'], floor: 'rgb(253, 246, 227)' }
    expect(firstPaint(kept)).toEqual({ backgroundColor: 'rgb(253, 246, 227)', colorScheme: 'light' })
    expect(firstPaint({ ...kept, floor: 'url(x)' })).toEqual({ backgroundColor: '#ffffff', colorScheme: 'light' })
  })

  it('paints the light floor for a light theme a build before pages cached', () => {
    expect(firstPaint(choice('light'))).toEqual({ backgroundColor: '#ffffff', colorScheme: 'light' })
  })

  it('does not follow the OS: a System mode an older build cached is the dark side, on a light OS or a dark one', () => {
    expect(firstPaint(choice('system'), false)).toEqual({ backgroundColor: '#1d1d1d', colorScheme: 'dark' })
    expect(firstPaint(choice('system'), true)).toEqual({ backgroundColor: '#1d1d1d', colorScheme: 'dark' })
    expect(firstPaint(choice('light'), true)).toEqual({ backgroundColor: '#ffffff', colorScheme: 'light' })
  })

  it("paints a high-contrast preset's floor, Dark's for a cached Graphite, and a custom theme's own floor", () => {
    expect(firstPaint(choice('dark', side('hc-dark', 'dark')))).toEqual({ backgroundColor: '#000000', colorScheme: 'dark' })
    expect(firstPaint(choice('dark', side('graphite', 'dark')))).toEqual(firstPaint(choice('dark')))
    const custom = { ...side('mine', 'light', { '--color-surface-floor': '#fdf6e3' }), preset: 'light' }
    expect(firstPaint(choice('light', undefined, custom))).toEqual({ backgroundColor: '#fdf6e3', colorScheme: 'light' })
    const broken = { ...side('mine', 'light', { '--color-surface-floor': 'url(x)' }), preset: 'light' }
    expect(firstPaint(choice('light', undefined, broken))).toEqual({ backgroundColor: '#ffffff', colorScheme: 'light' })
  })
})
