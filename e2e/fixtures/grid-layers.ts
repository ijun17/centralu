import { expect, test } from '@playwright/test'
import { nextFrames } from './control.js'

export function gridLayerTests() {
  test('no conversation row or grid panel is lifted onto a layer of its own', async ({ page }) => {
    await page.goto('/?demo=grid')
    await expect(page.locator('[data-testid^="grid-panel-"]')).toHaveCount(4)
    const rows = page.locator('[data-testid^="grid-panel-"] [data-testid="chat-stream"] [data-index]')
    await expect(rows.first()).toBeVisible()
    const styles = await page.evaluate(() => {
      const of = (el: Element) => {
        const cs = getComputedStyle(el)
        return {
          what: el.getAttribute('data-testid') ?? `row ${el.getAttribute('data-index')}`,
          transform: cs.transform,
          translate: cs.translate,
          willChange: cs.willChange,
        }
      }
      return [
        ...document.querySelectorAll('[data-testid^="grid-panel-"]'),
        ...document.querySelectorAll('[data-testid^="grid-panel-"] [data-testid="chat-stream"] [data-index]'),
      ].map(of)
    })
    expect(styles.length).toBeGreaterThan(4)
    expect(
      styles.filter((s) => s.transform !== 'none' || (s.translate && s.translate !== 'none') || s.willChange !== 'auto'),
    ).toEqual([])
  })

  test('a grid panel that opens under a pointer at rest scrolls at the first wheel (#3012)', async ({ page }) => {
    await page.goto('/?demo=grid')
    const stream = page.locator('[data-testid^="grid-panel-"] [data-testid="chat-stream"]').first()
    await stream.hover()
    await page.reload()
    await expect.poll(() => stream.evaluate((el) => el.scrollTop)).toBeGreaterThan(200)
    await expect(stream).not.toHaveAttribute('data-settling')
    await nextFrames(page, 30)
    const top = await stream.evaluate((el) => el.scrollTop)
    await page.mouse.wheel(0, -200)
    await expect.poll(() => stream.evaluate((el) => el.scrollTop)).toBeLessThan(top)
  })
}
