import type { ITheme } from '@xterm/xterm'

const VARS = {
  foreground: '--color-term-fg',
  selectionBackground: '--color-term-selection',
  black: '--color-term-black',
  red: '--color-term-red',
  green: '--color-term-green',
  yellow: '--color-term-yellow',
  blue: '--color-term-blue',
  magenta: '--color-term-magenta',
  cyan: '--color-term-cyan',
  white: '--color-term-white',
  brightBlack: '--color-term-bright-black',
  brightRed: '--color-term-bright-red',
  brightGreen: '--color-term-bright-green',
  brightYellow: '--color-term-bright-yellow',
  brightBlue: '--color-term-bright-blue',
  brightMagenta: '--color-term-bright-magenta',
  brightCyan: '--color-term-bright-cyan',
  brightWhite: '--color-term-bright-white',
} as const satisfies Partial<Record<keyof ITheme, string>>

export function terminalStyle(el: Element, kind: 'shell' | 'log'): { theme: ITheme; fontFamily?: string; fontSize?: number } {
  const style = getComputedStyle(el)
  const read = (name: string): string | undefined => style.getPropertyValue(name).trim() || undefined
  const theme: ITheme = {}
  for (const [key, name] of Object.entries(VARS) as [keyof typeof VARS, string][]) {
    const value = read(name)
    if (value) theme[key] = value
  }
  const background = kind === 'log' ? read('--color-term-log-bg') : read('--color-term-bg')
  const cursor = kind === 'log' ? background : read('--color-term-cursor')
  if (background) theme.background = background
  if (cursor) theme.cursor = cursor
  const fontFamily = read('--font-mono')
  const fontSize = Number.parseFloat(read('--text-xs') ?? '')
  return {
    theme,
    ...(fontFamily ? { fontFamily } : {}),
    ...(fontSize > 0 ? { fontSize } : {}),
  }
}

export function followTheme(
  term: { options: { theme?: ITheme; fontFamily?: string } },
  el: Element,
  kind: 'shell' | 'log',
  refit?: () => void,
): () => void {
  const update = () => {
    const next = terminalStyle(el, kind)
    term.options.theme = next.theme
    if (next.fontFamily && next.fontFamily !== term.options.fontFamily) {
      term.options.fontFamily = next.fontFamily
      refit?.()
    }
  }
  const fonts = typeof document === 'undefined' ? undefined : document.fonts
  const measured = new Set<FontFace>()
  const remeasure = (e: Event) => {
    const family = term.options.fontFamily
    if (!family) return
    const names = family.split(',').map((n) => n.trim().replace(/^["']|["']$/g, '').toLowerCase())
    const faces = ((e as FontFaceSetLoadEvent).fontfaces ?? []).filter(
      (f) => !measured.has(f) && names.includes(f.family.replace(/^["']|["']$/g, '').toLowerCase()),
    )
    if (!faces.length) return
    for (const f of faces) measured.add(f)
    term.options.fontFamily = 'monospace'
    term.options.fontFamily = family
    refit?.()
  }
  window.addEventListener('cc-themechange', update)
  fonts?.addEventListener?.('loadingdone', remeasure)
  return () => {
    window.removeEventListener('cc-themechange', update)
    fonts?.removeEventListener?.('loadingdone', remeasure)
  }
}
