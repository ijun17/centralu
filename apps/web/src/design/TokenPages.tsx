import { useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import { THEME_TOKENS, type ThemeTokenDef } from '@cc/protocol/client'
import { INK_ORDER, inkContrasts, READING_SURFACES, resolveColors, urgencyBreaks, type ResolvedTheme } from '../../../../packages/ui/src/app/theme.js'
import { Button } from '../../../../packages/ui/src/components/Button.js'
import stylesheet from '../../../../packages/ui/src/styles/index.css?raw'
import type { GalleryPage } from './Nav.js'

/**
 * The foundations, drawn from the tokens themselves: names from THEME_TOKENS and the stylesheet's `@theme` block, values
 * from the computed style of the applied theme (docs/design-system.md, docs/themes.md). Nothing here writes a value down.
 */

type PageProps = { theme: ResolvedTheme }

/** The `@theme` block's custom properties under a prefix, in its order: the scale is the stylesheet's, never a list here */
function scale(prefix: string): string[] {
  const start = stylesheet.indexOf('@theme {')
  const block = stylesheet.slice(start, stylesheet.indexOf('\n}\n', start))
  return [...block.matchAll(/^\s*(--[\w-]+):/gm)].flatMap(([, name]) => (name?.startsWith(prefix) ? [name] : []))
}

const SIZES = scale('--text-')
const LEADINGS = scale('--leading-')
const WEIGHTS = scale('--font-weight-')
const FAMILIES = scale('--font-').filter((name) => !WEIGHTS.includes(name))
const TRACKINGS = scale('--tracking-')
const RADII = scale('--radius-')
const SHADOWS = THEME_TOKENS.filter((t) => t.kind === 'shadow')
const COLOR_GROUPS = [...new Set(THEME_TOKENS.filter((t) => t.kind !== 'shadow').map((t) => t.group))]

/**
 * A reading of the applied theme, taken again when the theme changes. `read` is a module-level function, so the effect
 * runs once per theme; on the server (the render test) effects do not run and `none` is what draws
 */
function useReading<T>(theme: ResolvedTheme, read: (theme: ResolvedTheme) => T, none: T): T {
  const [value, setValue] = useState(none)
  useEffect(() => setValue(read(theme)), [theme, read])
  return value
}

const valuesOf = (names: readonly string[]): Record<string, string> => {
  const style = getComputedStyle(document.documentElement)
  return Object.fromEntries(names.map((name) => [name, style.getPropertyValue(name).trim()]))
}
const ALL_NAMES = [...THEME_TOKENS.map((t) => t.cssVar), ...SIZES, ...LEADINGS, ...WEIGHTS, ...FAMILIES, ...TRACKINGS, ...RADII]
const readValues = () => valuesOf(ALL_NAMES)

/** One token: its sample, its name and what it is for, and its value under the applied theme */
function TokenRow({ sample, name, label, value }: { sample?: ReactNode; name: string; label?: string; value: string | undefined }) {
  return (
    <li className="flex items-center gap-4 border-b border-line py-2">
      {sample !== undefined && <div className="flex w-40 shrink-0 items-center">{sample}</div>}
      <div className="min-w-0 flex-1">
        <p className="readout text-xs text-ink">{name}</p>
        {label && <p className="text-xs text-ink-faint">{label}</p>}
      </div>
      <p className="readout max-w-md truncate text-right text-xs text-ink-muted" title={value}>
        {value ?? ''}
      </p>
    </li>
  )
}

const swatch = (token: ThemeTokenDef) =>
  token.kind === 'color' ? <span className="h-6 w-16 rounded-md border border-line-strong" style={{ background: `var(${token.cssVar})` }} /> : undefined

function ColorsPage({ theme }: PageProps) {
  const values = useReading(theme, readValues, {})
  return COLOR_GROUPS.map((group) => (
    <section key={group} className="pb-5">
      <h2 className="pb-1 text-md font-semibold">{group}</h2>
      <ul>
        {THEME_TOKENS.filter((t) => t.group === group && t.kind !== 'shadow').map((t) => (
          <TokenRow key={t.key} sample={swatch(t)} name={t.cssVar} label={t.follows ? `${t.label} (left out of a theme file, follows ${t.follows})` : t.label} value={values[t.cssVar]} />
        ))}
      </ul>
    </section>
  ))
}

const readInk = (theme: ResolvedTheme) => {
  const colors = resolveColors(theme.tokens, theme.preset, [...READING_SURFACES.map(([name]) => name), ...INK_ORDER.map(([name]) => name)])
  return { contrasts: inkContrasts(colors), breaks: urgencyBreaks(colors) }
}

/** docs/themes.md "The urgency order": on every reading surface each ink stands out more than the next */
function InkOrderPage({ theme }: PageProps) {
  const { contrasts, breaks } = useReading(theme, readInk, { contrasts: [], breaks: [] })
  return (
    <>
      <table className="text-sm">
        <thead>
          <tr>
            <th className="px-3 py-1 text-left text-xs font-medium text-ink-faint">Surface</th>
            {INK_ORDER.map(([name, label]) => (
              <th key={name} className="px-3 py-1 text-left text-xs font-medium text-ink-faint" title={name}>
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {READING_SURFACES.map(([surface, surfaceLabel]) => (
            <tr key={surface} style={{ background: `var(${surface})` }}>
              <th className="px-3 py-2 text-left text-xs font-medium text-ink-muted" title={surface}>
                {surfaceLabel}
              </th>
              {INK_ORDER.map(([ink], i) => (
                <td key={ink} className="px-3 py-2" style={{ color: `var(${ink})` }}>
                  <span className="readout">{contrasts.find((c) => c.surface[0] === surface)?.ratios[i]?.toFixed(2) ?? ''}</span> : 1
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <ul className="pt-3 text-sm text-ink-muted">
        {breaks.map((b) => (
          <li key={b}>{b}</li>
        ))}
      </ul>
    </>
  )
}

const SAMPLE = 'Sample text 0123'

function TypePage({ theme }: PageProps) {
  const values = useReading(theme, readValues, {})
  const rows = (names: readonly string[], style: (name: string) => CSSProperties) =>
    names.map((name) => <TokenRow key={name} name={name} value={values[name]} sample={<span style={style(name)}>{SAMPLE}</span>} />)
  return (
    <ul>
      {rows(SIZES, (name) => ({ fontSize: `var(${name})` }))}
      {rows(LEADINGS, (name) => ({ lineHeight: `var(${name})` }))}
      {rows(WEIGHTS, (name) => ({ fontWeight: `var(${name})` }))}
      {rows(TRACKINGS, (name) => ({ letterSpacing: `var(${name})` }))}
      {rows(FAMILIES, (name) => ({ fontFamily: `var(${name})` }))}
    </ul>
  )
}

function RadiusPage({ theme }: PageProps) {
  const values = useReading(theme, readValues, {})
  return (
    <ul>
      {RADII.map((name) => (
        // The corner is the token itself, through a variable of the sample's own
        <TokenRow key={name} name={name} value={values[name]} sample={<span className="h-10 w-16 rounded-(--sample-corner) border border-line-strong bg-surface-raised" style={Object.fromEntries([['--sample-corner', `var(${name})`]])} />} />
      ))}
    </ul>
  )
}

function ShadowsPage({ theme }: PageProps) {
  const values = useReading(theme, readValues, {})
  return (
    <ul>
      {SHADOWS.map((t) => (
        <TokenRow key={t.key} name={t.cssVar} label={t.label} value={values[t.cssVar]} sample={<span className="my-3 h-10 w-24 rounded-lg bg-surface-raised" style={{ boxShadow: `var(${t.cssVar})` }} />} />
      ))}
    </ul>
  )
}

type Motion = { name: string; animation: string }

/** Every rule of a single class that animates, as the stylesheet has it; the reduced-motion blocks are left out */
const readMotion = (): Motion[] => {
  const found: Motion[] = []
  const walk = (rules: CSSRuleList) => {
    for (const rule of rules) {
      if (rule instanceof CSSMediaRule) continue
      if (rule instanceof CSSStyleRule && /^\.[\w-]+$/.test(rule.selectorText) && rule.style.animationName) {
        found.push({ name: rule.selectorText.slice(1), animation: rule.style.animation })
      }
      if (rule instanceof CSSGroupingRule || rule instanceof CSSStyleRule) walk(rule.cssRules)
    }
  }
  for (const sheet of document.styleSheets) walk(sheet.cssRules)
  return found
}

function MotionRow({ motion }: { motion: Motion }) {
  const [plays, setPlays] = useState(0)
  return (
    <TokenRow
      name={`.${motion.name}`}
      value={motion.animation}
      sample={
        <span className="flex items-center gap-3">
          <span key={plays} className={`h-6 w-12 rounded-md border border-line-strong bg-surface-raised ${motion.name}`} />
          <Button size="xs" variant="quiet" onClick={() => setPlays((n) => n + 1)}>
            Replay
          </Button>
        </span>
      }
    />
  )
}

/** docs/design-system.md §9: each class plays again on Replay; the operating system's reduced motion applies here too */
function MotionPage({ theme }: PageProps) {
  const motions = useReading(theme, readMotion, [])
  return (
    <ul>
      {motions.map((m) => (
        <MotionRow key={m.name} motion={m} />
      ))}
    </ul>
  )
}

export const TOKEN_PAGES: readonly GalleryPage<PageProps>[] = [
  { id: 'colors', title: 'Colors', Page: ColorsPage },
  { id: 'ink-order', title: 'Ink order', Page: InkOrderPage },
  { id: 'type', title: 'Type', Page: TypePage },
  { id: 'radius', title: 'Radius', Page: RadiusPage },
  { id: 'shadows', title: 'Shadows', Page: ShadowsPage },
  { id: 'motion', title: 'Motion', Page: MotionPage },
]
