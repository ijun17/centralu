import { expect, test } from '@playwright/test'
import { setup } from './fixtures/control.js'

test('Search offers the dev tab only while its server answers, and opens it in the browser (#2469)', async ({ page }) => {
  await setup(page)
  const offered = page.getByTestId('palette-item-action').filter({ hasText: 'Open the dev tab' })
  const search = async () => {
    await page.keyboard.press('Meta+k')
    await page.getByTestId('palette-input').fill('open')
    await expect(page.getByTestId('palette-item-action').first()).toBeVisible()
  }
  await search()
  await expect(offered).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('command-palette')).toHaveCount(0)

  await page.evaluate(() => { (window as any).__mock.devServer = 'http://127.0.0.1:5173' })
  await search()
  await offered.click()
  await expect.poll(() => page.evaluate(() => (window as any).__mock.openedUrls)).toEqual(['http://127.0.0.1:5173'])
})
