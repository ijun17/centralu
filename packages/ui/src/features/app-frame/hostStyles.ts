import type { McpUiStyleVariableKey, McpUiTheme } from '@modelcontextprotocol/ext-apps/app-bridge'

type Source = `--${string}` | { value: string } | ((read: (token: string) => string) => string)

const tint = (token: string, pct: number) => (read: (t: string) => string) => {
  const c = read(token)
  return c ? `color-mix(in srgb, ${c} ${pct}%, transparent)` : ''
}

export const STYLE_SOURCES: Record<McpUiStyleVariableKey, Source> = {
  '--color-background-primary': '--color-surface-floor',
  '--color-background-secondary': '--color-surface-raised',
  '--color-background-tertiary': '--color-surface-hover',
  '--color-background-inverse': '--color-ink',
  '--color-background-ghost': { value: 'transparent' },
  '--color-background-info': '--color-surface-selected',
  '--color-background-danger': '--color-danger-bg',
  '--color-background-success': '--color-diff-add-bg',
  '--color-background-warning': tint('--color-ink-signal', 12),
  '--color-background-disabled': '--color-surface-raised',
  '--color-text-primary': '--color-ink',
  '--color-text-secondary': '--color-ink-muted',
  '--color-text-tertiary': '--color-ink-faint',
  '--color-text-inverse': '--color-surface-floor',
  '--color-text-ghost': '--color-ink-muted',
  '--color-text-info': '--color-ink',
  '--color-text-danger': '--color-danger',
  '--color-text-success': '--color-diff-add',
  '--color-text-warning': '--color-ink-signal',
  '--color-text-disabled': '--color-ink-faint',
  '--color-border-primary': '--color-line',
  '--color-border-secondary': '--color-line-strong',
  '--color-border-tertiary': '--color-surface-selected',
  '--color-border-inverse': '--color-ink',
  '--color-border-ghost': { value: 'transparent' },
  '--color-border-info': '--color-line-strong',
  '--color-border-danger': '--color-danger',
  '--color-border-success': '--color-diff-add',
  '--color-border-warning': '--color-ink-signal',
  '--color-border-disabled': '--color-line',
  '--color-ring-primary': '--color-focus',
  '--color-ring-secondary': '--color-line-strong',
  '--color-ring-inverse': '--color-surface-floor',
  '--color-ring-info': '--color-focus',
  '--color-ring-danger': '--color-danger',
  '--color-ring-success': '--color-diff-add',
  '--color-ring-warning': '--color-ink-signal',
  '--font-sans': '--font-sans',
  '--font-mono': '--font-mono',
  '--font-weight-normal': { value: '400' },
  '--font-weight-medium': '--font-weight-medium',
  '--font-weight-semibold': '--font-weight-semibold',
  '--font-weight-bold': { value: '700' },
  '--font-text-xs-size': '--text-xs',
  '--font-text-sm-size': '--text-sm',
  '--font-text-md-size': '--text-md',
  '--font-text-lg-size': { value: '15px' },
  '--font-heading-xs-size': '--text-md',
  '--font-heading-sm-size': { value: '15px' },
  '--font-heading-md-size': { value: '17px' },
  '--font-heading-lg-size': '--text-display',
  '--font-heading-xl-size': { value: '23px' },
  '--font-heading-2xl-size': { value: '28px' },
  '--font-heading-3xl-size': { value: '34px' },
  '--font-text-xs-line-height': '--leading-body',
  '--font-text-sm-line-height': '--leading-body',
  '--font-text-md-line-height': '--leading-body',
  '--font-text-lg-line-height': '--leading-body',
  '--font-heading-xs-line-height': '--leading-tight',
  '--font-heading-sm-line-height': '--leading-tight',
  '--font-heading-md-line-height': '--leading-tight',
  '--font-heading-lg-line-height': '--leading-tight',
  '--font-heading-xl-line-height': '--leading-tight',
  '--font-heading-2xl-line-height': '--leading-tight',
  '--font-heading-3xl-line-height': '--leading-tight',
  '--border-radius-xs': '--radius-sm',
  '--border-radius-sm': '--radius-sm',
  '--border-radius-md': '--radius-md',
  '--border-radius-lg': '--radius-lg',
  '--border-radius-xl': '--radius-lg',
  '--border-radius-full': '--radius-full',
  '--border-width-regular': { value: '1px' },
  '--shadow-hairline': (read) => (read('--color-line') ? `0 0 0 1px ${read('--color-line')}` : ''),
  '--shadow-sm': '--shadow-sticky',
  '--shadow-md': '--shadow-popover',
  '--shadow-lg': '--shadow-modal',
}

export const CENTRALU_SOURCES: Record<string, `--${string}`> = {
  '--centralu-signal': '--color-ink-signal',
  '--centralu-scrollbar-thumb': '--color-scrollbar-thumb',
  '--centralu-scrollbar-thumb-hover': '--color-scrollbar-thumb-hover',
  '--centralu-scrollbar-track': '--color-scrollbar-track',
  '--centralu-scrollbar-size': '--scrollbar-size',
  '--centralu-scrollbar-inset': '--scrollbar-thumb-inset',
  '--centralu-scrollbar-radius': '--scrollbar-radius',
}

export type HostStyles = {
  theme: McpUiTheme
  variables: Partial<Record<McpUiStyleVariableKey, string>>
  centralu: Record<string, string>
}

export function activeTheme(root: HTMLElement = document.documentElement): McpUiTheme {
  return root.dataset.themeBase === 'light' ? 'light' : 'dark'
}

export function readHostStyles(el: Element | null): HostStyles {
  const theme = activeTheme()
  if (!el) return { theme, variables: {}, centralu: {} }
  const cs = getComputedStyle(el)
  const read = (token: string) => cs.getPropertyValue(token).trim()
  const resolve = (source: Source): string => (typeof source === 'string' ? read(source) : typeof source === 'function' ? source(read) : source.value)
  const variables: HostStyles['variables'] = {}
  for (const [key, source] of Object.entries(STYLE_SOURCES) as [McpUiStyleVariableKey, Source][]) {
    const v = resolve(source)
    if (v) variables[key] = v
  }
  const centralu: Record<string, string> = {}
  for (const [key, token] of Object.entries(CENTRALU_SOURCES)) {
    const v = read(token)
    if (v) centralu[key] = v
  }
  return { theme, variables, centralu }
}
