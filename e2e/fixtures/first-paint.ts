import { expect, test, type Page } from '@playwright/test'

const LIGHT_CHOICE = {
  mode: 'light',
  dark: { id: 'dark', name: 'Dark', base: 'dark', preset: 'dark', tokens: {}, accent: null },
  light: { id: 'light', name: 'Light', base: 'light', preset: 'light', tokens: {}, accent: null },
}

async function beforeTheBundle(page: Page, cache: unknown) {
  if (cache !== undefined) await page.addInitScript((c) => localStorage.setItem('cc-theme', JSON.stringify(c)), cache)
  await page.route(/\/src\/main\.tsx|\/assets\/[^?]*\.(?:js|css)(?:\?|$)/, (route) => route.abort())
  await page.goto('/?mock=1')
  return page.evaluate(() => ({
    sheets: [...document.styleSheets].filter((s) => {
      try {
        return s.cssRules.length > 0
      } catch {
        return false
      }
    }).length,
    root: document.getElementById('root')!.childElementCount,
    background: getComputedStyle(document.documentElement).backgroundColor,
    scheme: getComputedStyle(document.documentElement).colorScheme,
  }))
}

export function firstPaintTests() {
  test.describe('the first paint (#340)', () => {
    test('with nothing cached, the page is the dark floor before any stylesheet or module loads', async ({ page }) => {
      await page.emulateMedia({ colorScheme: 'light' })
      const shown = await beforeTheBundle(page, undefined)
      expect(shown).toEqual({ sheets: 0, root: 0, background: 'rgb(29, 29, 29)', scheme: 'dark' })
    })

    test('with a light theme cached, the page is the light floor before any stylesheet or module loads', async ({ page }) => {
      await page.emulateMedia({ colorScheme: 'dark' })
      const shown = await beforeTheBundle(page, LIGHT_CHOICE)
      expect(shown).toEqual({ sheets: 0, root: 0, background: 'rgb(255, 255, 255)', scheme: 'light' })
    })

    test('with a custom theme cached, the page is its floor and side before any stylesheet or module loads', async ({ page }) => {
      await page.emulateMedia({ colorScheme: 'dark' })
      const paper = { id: 'paper', name: 'Paper', base: 'light', preset: 'light', tokens: { '--color-surface-floor': '#fafaf5' }, accent: null }
      const shown = await beforeTheBundle(page, { ...LIGHT_CHOICE, mode: 'light', light: paper })
      expect(shown).toEqual({ sheets: 0, root: 0, background: 'rgb(250, 250, 245)', scheme: 'light' })
    })

    test('a System mode cached by an older build is the dark floor, whatever the OS is set to', async ({ page }) => {
      await page.emulateMedia({ colorScheme: 'light' })
      const shown = await beforeTheBundle(page, { ...LIGHT_CHOICE, mode: 'system' })
      expect(shown).toEqual({ sheets: 0, root: 0, background: 'rgb(29, 29, 29)', scheme: 'dark' })
    })

    test('the look of the last start stays until the settings are read, though the connection stands before them', async ({ page }) => {
      await page.addInitScript(() => {
        localStorage.setItem('cc-theme', JSON.stringify({ base: 'dark', preset: 'dark', sheets: [':root { --text-zoom: 1.5 }'], floor: '' }))
        let held: any
        Object.defineProperty(window, '__mock', {
          get: () => held,
          set(mock) {
            held = mock
            const read = mock.prefs.get
            mock.prefs.get = async () => {
              mock.setConnectionState('connected')
              await new Promise((answer) => ((window as any).__answer = answer))
              return read()
            }
          },
        })
      })
      await page.goto('/?mock=1')
      await page.waitForFunction(() => (window as any).__answer && (window as any).__store.getState().connection === 'connected')
      const zoom = () => page.evaluate(() => new Promise((seen) => requestAnimationFrame(() => requestAnimationFrame(() => seen(getComputedStyle(document.documentElement).zoom)))))
      expect(await zoom()).toBe('1.5')
      await page.evaluate(() => (window as any).__answer())
      await expect.poll(zoom).toBe('1')
    })

    test('once a theme is applied the stylesheet owns the colours again, so a switch is not held to the first side', async ({ page }) => {
      await page.goto('/?demo')
      await expect(page.getByTestId('chat-stream')).toBeVisible()
      const inline = () => page.evaluate(() => [document.documentElement.style.backgroundColor, document.documentElement.style.colorScheme])
      expect(await inline()).toEqual(['', ''])
      await page.evaluate(() => (window as any).__store.getState().setPrefs({ themeMode: 'light', themeLight: 'light' }))
      await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe('light')
    })
  })
}
