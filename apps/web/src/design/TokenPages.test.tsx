import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { createMockPlatform } from '@cc/platform/mock'
import { THEME_TOKENS } from '@cc/protocol/client'
import { resolveSide } from '../../../../packages/ui/src/app/theme.js'
import { Shell } from './Shell.js'
import { TOKEN_PAGES } from './TokenPages.js'

/**
 * The gallery drawn on the server, as the shared-looks test draws components: effects do not run here, so the values it
 * reads from the browser's computed style (the contrast table, the motion list) are checked only in the browser, on
 * /design.html under `pnpm dev`
 */
const dark = resolveSide('dark', 'dark', [])

describe('the design gallery', () => {
  it('draws every token page without throwing, and the shell lists each in its contents', () => {
    const html = renderToStaticMarkup(<Shell platform={createMockPlatform()} />)
    for (const { id, title } of TOKEN_PAGES) {
      expect(html).toContain(`href="#${id}"`)
      expect(html).toContain(`id="${id}"`)
      expect(html).toContain(title)
    }
  })

  it('lists every THEME_TOKENS entry, colours on the colour page and shadows on the shadow page', () => {
    const page = (id: string) => {
      const { Page } = TOKEN_PAGES.find((p) => p.id === id)!
      return renderToStaticMarkup(<Page theme={dark} />)
    }
    const [colors, shadows] = [page('colors'), page('shadows')]
    for (const token of THEME_TOKENS) expect(token.kind === 'shadow' ? shadows : colors).toContain(`>${token.cssVar}<`)
  })

  it('draws the type and radius scales from the stylesheet, so a token added there shows without a change here', () => {
    const { Page: Type } = TOKEN_PAGES.find((p) => p.id === 'type')!
    const { Page: Radius } = TOKEN_PAGES.find((p) => p.id === 'radius')!
    const type = renderToStaticMarkup(<Type theme={dark} />)
    const radius = renderToStaticMarkup(<Radius theme={dark} />)
    for (const name of ['--text-2xs', '--text-display', '--leading-body', '--font-weight-semibold', '--tracking-caps', '--font-mono']) expect(type).toContain(`>${name}<`)
    for (const name of ['--radius-sm', '--radius-bubble', '--radius-full']) expect(radius).toContain(`>${name}<`)
    // A weight is a weight, not also a family: `--font-` takes both prefixes
    expect(type.split('>--font-weight-medium<').length - 1).toBe(1)
  })
})
