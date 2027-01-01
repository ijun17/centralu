import { expect, test, type Page } from '@playwright/test'

const FONT_WAIT_MS = 3000

const EVERY_CHARACTER = 'U+0-10FFFF'
const HANGUL = 'U+1100-11FF, U+AC00-D7A3'

const FACES = {
  'CentraluSans-Regular-main': `400 Centralu Sans ${EVERY_CHARACTER}`,
  'CentraluSans-Regular-rest': `400 Centralu Sans ${HANGUL}`,
  'CentraluCode-Regular-main': `400 Centralu Code ${EVERY_CHARACTER}`,
  'CentraluCode-Regular-hangul': `400 Centralu Code ${HANGUL}`,
  'CentraluCode-Regular-rest': '400 Centralu Code U+1100-11FF, U+3000-FFEF',
  'CentraluSans-Medium-main': `500 Centralu Sans ${EVERY_CHARACTER}`,
  'CentraluSans-Medium-rest': `500 Centralu Sans ${HANGUL}`,
  'CentraluSans-SemiBold-main': `600 Centralu Sans ${EVERY_CHARACTER}`,
  'CentraluSans-SemiBold-rest': `600 Centralu Sans ${HANGUL}`,
}

const ENTRIES = {
  desktop: {
    url: '/relaunch.html',
    before: 'starting',
    waitsForFontsOnly: () => (window as unknown as { __relaunch?: { asked: string[] } }).__relaunch?.asked.includes('host_build') === true,
  },
  browser: { url: '/?mock=1', before: null, waitsForFontsOnly: () => '__mock' in window },
}

async function holdFonts(page: Page) {
  const releases = new Map<string, (fails: boolean) => void>()
  for (const file of Object.keys(FACES)) {
    const held = new Promise<boolean>((resolve) => releases.set(file, resolve))
    await page.route(new RegExp(`/${file}[^/]*\\.woff2(\\?|$)`), async (route) => {
      if (await held) await route.abort()
      else await route.continue()
    })
  }
  return (file: string, how?: 'fails') => releases.get(file)!(how === 'fails')
}

const drawnFrames = (page: Page) =>
  page.evaluate(async () => {
    for (let i = 0; i < 2; i++) await document.documentElement.animate([], 1).finished
  })

const faces = (page: Page, are: 'in' | 'missing') =>
  page.evaluate(
    (loaded) =>
      [...document.fonts]
        .filter((f) => (f.status === 'loaded') === loaded)
        .map((f) => `${f.weight} ${f.family.replace(/["']/g, '')} ${f.unicodeRange.toUpperCase()}`),
    are === 'in',
  )

for (const [name, entry] of Object.entries(ENTRIES)) {
  test.describe(`the ${name} entry, with its clock stopped`, () => {
    const app = (page: Page) => page.getByTestId('open-settings')

    async function openWithFontsHeld(page: Page) {
      await page.clock.install({ time: 0 })
      await page.clock.pauseAt(60_000)
      const release = await holdFonts(page)
      await page.goto(entry.url, { waitUntil: 'domcontentloaded' })
      await expect.poll(() => page.evaluate(entry.waitsForFontsOnly)).toBe(true)
      return release
    }

    async function expectNotDrawn(page: Page) {
      await drawnFrames(page)
      if (entry.before) await expect(page.getByTestId(entry.before)).toBeVisible()
      await expect(app(page)).toHaveCount(0)
    }

    test('draws the app once every bundled font is in, not with a fallback or without its labels', async ({ page }) => {
      const release = await openWithFontsHeld(page)
      for (const [file, face] of Object.entries(FACES)) {
        await expectNotDrawn(page)
        release(file)
        await expect.poll(() => faces(page, 'in')).toContain(face)
      }
      await expect(app(page)).toBeVisible()
      expect(await faces(page, 'missing')).toEqual([])
    })

    test('waits for the other fonts when one cannot load (#3435)', async ({ page }) => {
      const release = await openWithFontsHeld(page)
      const [broken, ...others] = Object.keys(FACES)
      release(broken!, 'fails')
      await expect.poll(() => page.evaluate(() => [...document.fonts].filter((f) => f.status === 'error').length)).toBe(1)
      await expectNotDrawn(page)
      for (const file of others) release(file)
      await expect(app(page)).toBeVisible()
      expect(await faces(page, 'missing')).toEqual([FACES['CentraluSans-Regular-main']])
    })

    test('draws the app without its fonts once the wait for them is over', async ({ page }) => {
      await openWithFontsHeld(page)
      await page.clock.runFor(FONT_WAIT_MS - 1)
      await expectNotDrawn(page)
      await page.clock.runFor(1)
      await expect(app(page)).toBeVisible()
      expect(await faces(page, 'in')).toEqual([])
    })
  })
}
