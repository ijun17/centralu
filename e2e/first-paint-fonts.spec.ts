import { expect, test, type Page } from '@playwright/test'

async function holdFonts(page: Page): Promise<() => void> {
  let release!: () => void
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route(/\.woff2(\?|$)/, async (route) => {
    await held
    await route.continue()
  })
  return release
}

const frames = (page: Page) =>
  page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))

test('the desktop entry draws the app once the bundled fonts are in, not with the fallback', async ({ page }) => {
  const release = await holdFonts(page)
  await page.goto('/relaunch.html', { waitUntil: 'domcontentloaded' })
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { __relaunch: { asked: string[] } }).__relaunch.asked.filter((c) => c === 'host_build').length),
    )
    .toBeGreaterThanOrEqual(1)
  await frames(page)
  await expect(page.getByTestId('starting')).toBeVisible()
  await expect(page.getByTestId('open-settings')).toHaveCount(0)

  release()
  await expect(page.getByTestId('open-settings')).toBeVisible()
  expect(await page.evaluate(() => document.fonts.check('13px Pretendard'))).toBe(true)
})

test('the browser entry draws the app once the bundled fonts are in, not with the fallback', async ({ page }) => {
  const release = await holdFonts(page)
  await page.goto('/?mock=1', { waitUntil: 'domcontentloaded' })
  await expect.poll(() => page.evaluate(() => '__mock' in window)).toBe(true)
  await frames(page)
  await expect(page.getByTestId('open-settings')).toHaveCount(0)

  release()
  await expect(page.getByTestId('open-settings')).toBeVisible()
  expect(await page.evaluate(() => document.fonts.check('13px Pretendard'))).toBe(true)
})
