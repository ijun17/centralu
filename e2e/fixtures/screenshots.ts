import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, type Page } from '@playwright/test'

type Scheme = 'dark' | 'light'

export async function useScheme(page: Page, scheme: Scheme): Promise<void> {
  await page.evaluate((mode) => (window as any).__store.getState().setPrefs({ themeMode: mode }), scheme)
  await expect(page.locator('html')).toHaveAttribute('data-theme-base', scheme)
}

export async function screenshots(page: Page, name: string, folder = process.env.E2E_SCREENSHOTS, setScheme?: (scheme: Scheme) => Promise<void>): Promise<void> {
  if (!folder) return
  mkdirSync(folder, { recursive: true })
  const mode = setScheme ? 'dark' : await page.evaluate(() => (window as any).__store.getState().prefs.themeMode)
  const set = setScheme ?? ((scheme: Scheme) => useScheme(page, scheme))
  for (const scheme of ['dark', 'light'] as const) {
    await set(scheme)
    await expect(page.locator('html')).toHaveAttribute('data-theme-base', scheme)
    await page.screenshot({ path: join(folder, `${name}-${scheme}.png`), animations: 'disabled', caret: 'hide' })
  }
  if (setScheme) await setScheme(mode)
  else await page.evaluate((m) => (window as any).__store.getState().setPrefs({ themeMode: m }), mode)
}
