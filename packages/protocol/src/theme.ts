import { z } from 'zod'

export type ThemeTokenKind = 'color' | 'shadow' | 'length'
export type ThemeTokenDef = {
  key: string
  cssVar: string
  label: string
  group: string
  kind: ThemeTokenKind
  follows?: string
}

const defs = (group: string, kind: ThemeTokenKind, list: [string, string, string?][]): ThemeTokenDef[] =>
  list.map(([key, label, follows]) => ({
    key,
    cssVar: kind === 'color' ? `--color-${key}` : `--${key}`,
    label,
    group,
    kind,
    ...(follows ? { follows } : {}),
  }))

export const THEME_TOKENS: readonly ThemeTokenDef[] = [
  ...defs('Surfaces', 'color', [
    ['surface-floor', 'Floor'],
    ['surface-side', 'Sidebar'],
    ['surface-raised', 'Raised: cards, menus, dialogs, inputs'],
    ['surface-selected', 'Selected'],
    ['surface-hover', 'Hover'],
    ['surface-deck', 'Grid floor'],
    ['surface-reading', 'Conversation'],
    ['surface-reading-raised', 'Conversation, raised'],
  ]),
  ...defs('Lines', 'color', [
    ['line', 'Line'],
    ['line-chrome', 'Window line: sidebar, top bar, panel headers', 'line'],
    ['line-strong', 'Strong line'],
    ['line-panel', 'Resting panel edge', 'line-strong'],
    ['line-answering', 'Answering panel edge', 'ink-muted'],
    ['line-bubble-mine', 'Your message bubble edge', 'line-strong'],
  ]),
  ...defs('Ink', 'color', [
    ['ink-signal', 'Signal: waiting for you'],
    ['ink', 'Text'],
    ['ink-muted', 'Secondary'],
    ['ink-faint', 'Background information'],
    ['mark-waiting', 'Waiting fill: session mark and Inbox'],
  ]),
  ...defs('Diff and danger', 'color', [
    ['diff-add', 'Added'],
    ['diff-add-bg', 'Added, background'],
    ['diff-del', 'Deleted'],
    ['diff-del-bg', 'Deleted, background'],
    ['danger', 'Danger'],
    ['danger-bg', 'Danger, background'],
  ]),
  ...defs('Interaction', 'color', [
    ['focus', 'Focus'],
    ['selection', 'Selection'],
    ['scrim', 'Scrim'],
    ['scrim-thin', 'Thin scrim'],
    ['signal-glow', 'Signal glow'],
  ]),
  ...defs('Scrollbar', 'color', [
    ['scrollbar-track', 'Track'],
    ['scrollbar-thumb', 'Thumb'],
    ['scrollbar-thumb-hover', 'Thumb, hover'],
  ]),
  ...defs('Scrollbar', 'length', [
    ['scrollbar-size', 'Size'],
    ['scrollbar-thumb-inset', 'Thumb inset'],
    ['scrollbar-radius', 'Radius'],
  ]),
  ...defs('Keycap', 'color', [
    ['keycap-top', 'Top'],
    ['keycap-bottom', 'Bottom'],
    ['keycap-border', 'Border'],
  ]),
  ...defs('Terminal', 'color', [
    ['term-bg', 'Background'],
    ['term-log-bg', 'Log background'],
    ['term-fg', 'Text'],
    ['term-cursor', 'Cursor'],
    ['term-selection', 'Selection'],
    ['term-black', 'Black'],
    ['term-red', 'Red'],
    ['term-green', 'Green'],
    ['term-yellow', 'Yellow'],
    ['term-blue', 'Blue'],
    ['term-magenta', 'Magenta'],
    ['term-cyan', 'Cyan'],
    ['term-white', 'White'],
    ['term-bright-black', 'Bright black'],
    ['term-bright-red', 'Bright red'],
    ['term-bright-green', 'Bright green'],
    ['term-bright-yellow', 'Bright yellow'],
    ['term-bright-blue', 'Bright blue'],
    ['term-bright-magenta', 'Bright magenta'],
    ['term-bright-cyan', 'Bright cyan'],
    ['term-bright-white', 'Bright white'],
  ]),
  ...defs('Shadows', 'shadow', [
    ['shadow-popover', 'Popover'],
    ['shadow-popover-up', 'Popover, upward'],
    ['shadow-dropdown', 'Dropdown'],
    ['shadow-notice', 'Notice'],
    ['shadow-modal', 'Dialog'],
    ['shadow-sticky', 'Pinned question'],
    ['shadow-dock-raised', 'Message box'],
    ['shadow-key', 'Keycap'],
    ['shadow-chip', 'Session chip'],
  ]),
]

export type ThemeBase = 'dark' | 'light'
export type ThemePreset = { id: string; name: string; base: ThemeBase }

export const THEME_PRESETS: readonly ThemePreset[] = [
  { id: 'dark', name: 'Dark', base: 'dark' },
  { id: 'light', name: 'Light', base: 'light' },
  { id: 'hc-dark', name: 'High contrast dark', base: 'dark' },
  { id: 'hc-light', name: 'High contrast light', base: 'light' },
]

type Chosen = { themeMode: string; themeDark: string; themeLight: string; pages?: readonly string[] | undefined }

export const shownTheme = ({ themeMode, themeDark, themeLight }: Chosen): string => (themeMode === 'light' ? themeLight : themeDark)

export const looksShown = (chosen: Chosen): string[] => [shownTheme(chosen), ...(chosen.pages ?? [])].filter((name) => PageFileName.safeParse(name).success)

export const withoutLook = ({ pages, themeDark, themeLight }: Chosen, name: string): { pages?: string[]; themeDark?: string; themeLight?: string } => ({
  ...(pages?.includes(name) && { pages: pages.filter((page) => page !== name) }),
  ...(themeDark === name && { themeDark: 'dark' }),
  ...(themeLight === name && { themeLight: 'light' }),
})

export const PAGE_FILE_MAX_BYTES = 256 * 1024

export const PageFileName = z.string().regex(/^(?![. ])[^\\/:*?"<>|\p{Cc}]{1,80}(?<![. ])$/u)

export const PageFile = z.object({ name: PageFileName, path: z.string(), text: z.string() })
export type PageFile = z.infer<typeof PageFile>

export const PageFolder = z.object({ folder: z.string(), files: z.array(PageFile) })
export type PageFolder = z.infer<typeof PageFolder>

type Placed = { text: string; line: number }
export type PageTemplate = { for: string; text: string }
export type PageParts = { title: string | null; base: ThemeBase | null; styles: Placed[]; templates: (PageTemplate & { line: number })[]; leftOut: Placed[] }

const PIECES = /<!--[\s\S]*?(?:-->|$)|<(style|title|script|template)\b((?:"[^"<]*"|'[^'<]*'|[^"'<>])*)>([\s\S]*?)(?:<\/\1\s*>|$)|<([a-z][^<>]*)>/gi
const ATTRIBUTE = /(?<![\w-])([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+))/g
const attributeIn = (written: string, name: string): string | undefined => [...written.matchAll(ATTRIBUTE)].find(([, key]) => key?.toLowerCase() === name)?.slice(2).find((value) => value !== undefined)
const FRAME = ['html', 'head', 'body', 'meta']

export function lineCounter(text: string): (index: number) => number {
  let line = 1
  let end = text.indexOf('\n')
  return (index) => {
    for (; end !== -1 && end < index; end = text.indexOf('\n', end + 1)) line++
    return line
  }
}

export function readPage(text: string): PageParts {
  const parts: PageParts = { title: null, base: null, styles: [], templates: [], leftOut: [] }
  const lineAt = lineCounter(text)
  for (const { 0: piece, 1: whole, 2: written = '', 3: inner = '', 4: open, index } of text.matchAll(PIECES)) {
    const tag = (whole ?? open?.split(/[\s/]/)[0])?.toLowerCase()
    if (tag === undefined) continue
    const inside = index + piece.indexOf('>', 1 + tag.length + written.length) + 1
    const where = tag === 'template' ? attributeIn(written, 'for') : undefined
    if (tag === 'style') {
      const media = attributeIn(written, 'media')
      parts.styles.push({ text: media ? `@media ${media} {${inner}}` : inner, line: lineAt(inside) })
    }
    else if (where) parts.templates.push({ for: where, text: inner, line: lineAt(inside) })
    else if (tag === 'title') parts.title ??= inner.trim() || null
    else if (tag === 'meta' && /name\s*=\s*["']?color-scheme\b/i.test(piece)) parts.base = /content\s*=\s*["']?(?:only\s+)?light\b/i.test(piece) ? 'light' : 'dark'
    else if (!FRAME.includes(tag)) parts.leftOut.push({ text: tag, line: lineAt(index) })
  }
  return parts
}

export type LookChoice = { id: string; name: string; base: ThemeBase | null; path: string | null }

export function looksOf(files: readonly PageFile[]): { themes: (LookChoice & { base: ThemeBase })[]; pages: LookChoice[] } {
  const own = files.map(({ name, path, text }) => {
    const { title, base } = readPage(text)
    return { id: name, name: title ?? name, base, path }
  })
  const themes = own.flatMap((f) => (f.base ? [{ ...f, base: f.base }] : []))
  return {
    themes: [...THEME_PRESETS.filter((p) => !themes.some((f) => f.id === p.id)).map((p) => ({ ...p, path: null })), ...themes],
    pages: own.filter((f) => f.base === null),
  }
}
