import { expect, type Page } from '@playwright/test'

type Win = { __mock: { pageFiles: { write(name: string, text: string | null): void; files: Map<string, string> } }; __store: { getState(): { setPrefs(patch: object): Promise<void> } } }

export async function writePage(page: Page, name: string, text: string): Promise<void> {
  await page.evaluate(([n, t]) => (window as unknown as Win).__mock.pageFiles.write(n, t), [name, text] as const)
}

export const setPrefs = (page: Page, patch: object): Promise<void> => page.evaluate((p) => (window as unknown as Win).__store.getState().setPrefs(p), patch)

export const rootValue = (page: Page, name: string): Promise<string> => page.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), name)

export async function setTextSize(page: Page, size: number): Promise<void> {
  await writePage(page, 'Text size', `<style>:root { --text-zoom: ${size} }</style>`)
  await setPrefs(page, { pages: ['Text size'] })
  await expect.poll(() => rootValue(page, '--text-zoom')).toBe(String(size))
}
