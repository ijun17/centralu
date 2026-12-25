import { randomBytes } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { RECOVERY_RELAY_PORT, startHost, workspace, type RealHost } from './fixtures/real-host.js'

test.beforeEach(() => {
  test.skip(!process.env.PERF, 'Only when PERF=1 — `pnpm perf`')
})

const OPENINGS = 10
const FIRST_TEXT_MS = 100
const IMAGES = 40
const IMAGE_BYTES = 131_000

test('a 7 MB report shows its first text within 0.1 s of the press', async ({ page }) => {
  test.setTimeout(120_000)
  const ws = workspace()
  const folder = join(ws.home, 'Centralu', 'reports', '2026-12-25-large')
  mkdirSync(folder, { recursive: true })
  const image = () => `<img width="200" height="200" src="data:image/png;base64,${randomBytes(IMAGE_BYTES).toString('base64')}">`
  writeFileSync(join(folder, 'index.html'), `<!doctype html><title>Large</title><h1>Large</h1>${'<p>One more line of the report.</p>'.repeat(60)}${Array.from({ length: IMAGES }, image).join('\n')}`)
  await page.addInitScript(() => addEventListener('pointerdown', () => ((window as any).__pressed = performance.timeOrigin + performance.now()), true))
  let host: RealHost | undefined
  try {
    host = await startHost(ws, RECOVERY_RELAY_PORT)
    await page.goto('/')
    await page.getByTestId('report-button').click()
    await expect(page.getByTestId('report-preview')).toBeVisible({ timeout: 15_000 })
    const waits: number[] = []
    for (let i = 0; i < OPENINGS; i++) {
      await page.getByTestId('report-card').getByRole('button', { name: /Large/ }).click()
      const report = page.frameLocator('[data-testid="report-frame"]').frameLocator('iframe')
      await expect(report.locator('h1')).toBeVisible()
      const painted = () => report.locator('h1').evaluate(() => performance.timeOrigin + (performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? NaN))
      await expect.poll(painted).not.toBeNaN()
      waits.push((await painted()) - (await page.evaluate(() => (window as any).__pressed)))
      await page.getByTestId('report-back').click()
      await expect(page.getByTestId('report-card')).toBeVisible()
    }
    const sorted = waits.map(Math.round).sort((a, b) => a - b)
    console.log(`first text of a 7 MB report, ms after the press: ${sorted.join(' ')}`)
    expect(sorted[OPENINGS / 2]).toBeLessThanOrEqual(FIRST_TEXT_MS)
  } finally {
    if (host) await host.kill('SIGTERM')
    await ws.cleanup()
  }
})
