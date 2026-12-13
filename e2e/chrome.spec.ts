import { expect, test } from '@playwright/test'
import { tokenColor } from './fixtures/tokens.js'

test('the first control never sits closer to the edge than the right side does', async ({ page }) => {
  await page.goto('/?mock=1')
  const header = page.getByTestId('app-header')
  await expect(header).toBeVisible()

  const pad = await header.evaluate((el) => {
    const s = getComputedStyle(el)
    return { left: parseFloat(s.paddingLeft), right: parseFloat(s.paddingRight) }
  })

  expect(pad.right).toBeGreaterThan(0)
  expect(pad.left).toBeGreaterThanOrEqual(pad.right)
})

test("the top bar's bottom line is the sidebar's line colour", async ({ page }) => {
  await page.goto('/?mock=1')
  const header = page.getByTestId('app-header')
  await expect(header).toBeVisible()
  await expect(header).toHaveCSS('border-bottom-color', await tokenColor(page, '--color-line-chrome'))
  expect(await tokenColor(page, '--color-line-chrome')).not.toBe(await tokenColor(page, '--color-line'))
})
