import { readFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { tokenColor } from './tokens.js'

type Box = { x: number; y: number; width: number; height: number }

const conf = JSON.parse(
  readFileSync(new URL('../../apps/desktop/src-tauri/tauri.conf.json', import.meta.url), 'utf8'),
) as {
  app: { windows: { trafficLightPosition: { x: number; y: number } }[] }
}
const light = conf.app.windows[0]!.trafficLightPosition
const LIGHTS: Box = { x: light.x, y: light.y, width: 3 * 12 + 2 * 8, height: 12 }

const BANNER_HEIGHT = 32

const overlaps = (a: Box, b: Box) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

async function box(page: Page, testId: string): Promise<Box> {
  const b = await page.getByTestId(testId).first().boundingBox()
  expect(b, `${testId} is not on screen`).toBeTruthy()
  return b!
}

async function hitsItself(page: Page, testId: string): Promise<boolean> {
  return page
    .getByTestId(testId)
    .first()
    .evaluate((el) => {
      const r = el.getBoundingClientRect()
      const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
      return !!hit && (hit === el || el.contains(hit))
    })
}

async function open(page: Page, query: string) {
  await page.setViewportSize({ width: 1100, height: 720 })
  await page.goto(`/shell-banner.html?${query}`)
  await expect(page.getByTestId('host-other-build')).toBeVisible()
  await expect(page.getByTestId('app-header')).toBeVisible()
}

async function expectBelowTopBar(page: Page) {
  const bar = page.getByTestId('host-other-build')
  expect(await bar.evaluate((el) => getComputedStyle(el).position)).toBe('static')

  const header = await box(page, 'app-header')
  const banner = await box(page, 'host-other-build')
  expect(header.y, 'the top bar stays at the top of the window, where the traffic lights are centred').toBe(0)
  expect(
    Math.abs(banner.y - (header.y + header.height)),
    'the banner starts where the top bar ends',
  ).toBeLessThan(1)
  expect(overlaps(banner, header), 'the banner covers part of the top bar').toBe(false)
  expect(overlaps(banner, LIGHTS), 'the banner sits under the traffic lights').toBe(false)

  expect(await hitsItself(page, 'counter'), 'the waiting counter in the top bar is covered').toBe(true)
  expect(banner.height).toBe(BANNER_HEIGHT)
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
  ).toBeLessThanOrEqual(0)
  expect(banner.x + banner.width).toBeLessThanOrEqual(page.viewportSize()!.width)
  return banner
}

async function expectBelow(page: Page, banner: Box, testIds: string[]) {
  const floor = banner.y + banner.height
  for (const id of testIds) {
    const b = await box(page, id)
    expect(b.y, `${id} starts under the banner`).toBeGreaterThanOrEqual(floor - 0.5)
  }
}

export function shellBannerTests(): void {
  test.describe('the shell banner covers nothing (#326)', () => {
    test('the other-build bar sits below the top bar, its long text truncates and its button is clickable', async ({
      page,
    }) => {
      await open(page, 'demo=focus&state=other')
      const banner = await expectBelowTopBar(page)

      const text = page.getByTestId('host-other-build').locator('span').first()
      expect(
        await text.evaluate((el) => el.scrollWidth > el.clientWidth),
        'the build text should be cut, not wrapped',
      ).toBe(true)
      const button = await box(page, 'host-restart-keeper')
      expect(button.x + button.width).toBeLessThanOrEqual(page.viewportSize()!.width)
      expect(await hitsItself(page, 'host-restart-keeper'), 'something is drawn over the restart button').toBe(
        true,
      )

      await expectBelow(page, banner, ['sidebar', 'session-view', 'pane-header'])
      const composer = await box(page, 'composer-shell')
      expect(composer.y + composer.height).toBeLessThanOrEqual(page.viewportSize()!.height)
    })

    test('the other-build bar draws its bottom line in the sidebar line colour', async ({ page }) => {
      await open(page, 'demo=focus&state=other')
      const line = await tokenColor(page, '--color-line-chrome')
      await expect(page.getByTestId('host-other-build')).toHaveCSS('border-bottom-color', line)
    })

    test('the palette hangs under the search field the banner pushed down, and covers none of it', async ({ page }) => {
      await open(page, 'demo=focus&state=other')
      const banner = await box(page, 'host-other-build')
      const field = await box(page, 'search-button')
      expect(field.y).toBeGreaterThanOrEqual(banner.y + banner.height)
      await page.getByTestId('search-button').click()
      await expect(page.getByTestId('palette-input')).toBeVisible()
      await expect.poll(async () => (await box(page, 'palette-panel')).y).toBeGreaterThanOrEqual(field.y + field.height)
      const panel = await box(page, 'palette-panel')
      expect(panel.y - (field.y + field.height)).toBeLessThan(16)
    })

    for (const [state, loses] of [
      ['other', 'Running turns stop and go on once this build is up'],
      ['earlier', 'Also stops agents, terminals and running commands.'],
    ] as const) {
      test(`the restart into this build asks first while something runs (${state}), and shows one line while it runs`, async ({ page }) => {
        await open(page, `demo=focus&state=${state}`)
        const restart = page.getByTestId('host-restart-keeper')
        await expect(restart).toHaveText('Restart into this build')
        await restart.click()
        await expect(page.getByTestId('confirm-restart-keeper-loses')).toContainText(loses)
        const calls = () => page.evaluate(() => (window as unknown as { __shellCalls: string[] }).__shellCalls)
        expect(await calls()).toEqual([])
        await page.getByTestId('confirm-restart-keeper-yes').click()
        expect(await calls()).toEqual(['restart_keeper'])
        const banner = await expectBelowTopBar(page)
        await expect(page.getByTestId('host-restarting')).toHaveText('Restarting Centralu on this build…')
        await expect(page.getByTestId('host-restart-keeper')).toHaveCount(0)
        await expectBelow(page, banner, ['sidebar', 'session-view'])
      })
    }

    test('with nothing running the restart goes without a question', async ({ page }) => {
      await open(page, 'demo=focus&state=idle')
      await page.getByTestId('host-restart-keeper').click()
      await expect(page.getByTestId('confirm-restart-keeper')).toHaveCount(0)
      expect(await page.evaluate(() => (window as unknown as { __shellCalls: string[] }).__shellCalls)).toEqual(['restart_keeper'])
    })

    test('a window of an older build says so, and the restart it offers goes back', async ({ page }) => {
      await open(page, 'demo=focus&state=older')
      await expectBelowTopBar(page)
      const line = page.getByTestId('host-older-build')
      await expect(line).toHaveText(
        'This window is an older build (0.1.0-beta.6, 2ffcaec5) than the one running (0.1.0-beta.7, 53b9cf7).',
      )
      await expect(line).toHaveAttribute('title', /Running: build 53b9cf7 \(0\.1\.0-beta\.7\) from .*This window: build 2ffcaec5/)
      const button = page.getByTestId('host-restart-keeper')
      await expect(button).toHaveText('Go back to this build')
      expect(await hitsItself(page, 'host-restart-keeper'), 'something is drawn over the restart button').toBe(true)
      await button.click()
      await expect(page.getByTestId('confirm-restart-keeper')).toBeVisible()
    })

    test('a window of a newer build keeps the plain wording', async ({ page }) => {
      await open(page, 'demo=focus&state=other')
      await expect(page.getByTestId('host-older-build')).toHaveCount(0)
      await expect(page.getByTestId('host-other-build')).toContainText('This window is build 53b9cf7 (0.1.0-beta.7)')
      await expect(page.getByTestId('host-restart-keeper')).toHaveText('Restart into this build')
    })

    test('a release that started its keeper without the shell says so, why on hover, and nothing to restart', async ({ page }) => {
      await open(page, 'demo=focus&state=shell')
      await expectBelowTopBar(page)
      const line = page.getByTestId('host-shell-fallback')
      await expect(line).toHaveText(
        "Agents started without the permission shell (this build's signed content did not verify). They work, but macOS may ask for permissions again after an update.",
      )
      await expect(line).toHaveAttribute('title', /is not what the project signed: bad signature$/)
      await expect(page.getByTestId('host-other-build')).toHaveAttribute('role', 'status')
      await expect(page.getByTestId('host-restart-keeper')).toHaveCount(0)
      await page.getByTestId('host-bar-dismiss').click()
      await expect(page.getByTestId('host-other-build')).toHaveCount(0)
    })

    test('in the grid, every panel starts below the banner', async ({ page }) => {
      await open(page, 'demo=grid&state=other')
      const banner = await expectBelowTopBar(page)
      await expect(page.getByTestId('grid')).toBeVisible()
      const panels = await page
        .locator('[data-testid^="grid-panel-"]')
        .evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')!))
      expect(panels.length).toBeGreaterThan(0)
      await expectBelow(page, banner, ['sidebar', 'grid', ...panels])
      const grid = await box(page, 'grid')
      expect(grid.y + grid.height).toBeLessThanOrEqual(page.viewportSize()!.height + 0.5)
    })
  })
}
