import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, type Page } from '@playwright/test'

type Scheme = 'dark' | 'light'

export async function useScheme(page: Page, scheme: Scheme): Promise<void> {
  await page.evaluate((mode) => (window as any).__store.getState().setPrefs({ themeMode: mode }), scheme)
  await expect(page.locator('html')).toHaveAttribute('data-theme-base', scheme)
}

export async function screenshots(page: Page, name: string, folder = process.env.E2E_SCREENSHOTS): Promise<void> {
  if (!folder) return
  mkdirSync(folder, { recursive: true })
  const html = page.locator('html')
  const [mode, base] = [await page.evaluate(() => (window as any).__store.getState().prefs.themeMode), await html.getAttribute('data-theme-base')]
  for (const scheme of ['dark', 'light'] as const) {
    await useScheme(page, scheme)
    await page.screenshot({ path: join(folder, `${name}-${scheme}.png`), animations: 'disabled', caret: 'hide' })
  }
  await page.evaluate((m) => (window as any).__store.getState().setPrefs({ themeMode: m }), mode)
  if (base) await expect(html).toHaveAttribute('data-theme-base', base)
}
