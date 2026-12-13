import { expect, test } from '@playwright/test'
import { openFolds } from './fixtures/folds.js'

test('?demo has something to see the moment it opens', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await page.goto('/?demo')

  await expect(page.getByTestId('project-centralu')).toBeVisible()
  await expect(page.getByTestId('project-landing-site')).toBeVisible()
  await expect(page.getByTestId('session-name')).toBeVisible()
  await expect(page.getByTestId('chat-stream')).toContainText('rainbow ring')
  await openFolds(page)
  await expect(page.getByTestId('tool-card').first()).toBeVisible()
  await expect(page.getByTestId('usage-donut-claude')).toBeVisible()
  await expect(
    page.getByTestId('evidence-file-packages/ui/src/features/session/SessionView.tsx'),
  ).toBeVisible()

  expect(errors).toEqual([])
})

test('?demo replies when sent a message', async ({ page }) => {
  await page.goto('/?demo')
  await page.getByTestId('prompt-input').fill("let's see if this gets a reply")
  await page.getByTestId('prompt-input').press('Enter')

  await expect(page.getByTestId('chat-stream')).toContainText("let's see if this gets a reply", { timeout: 10_000 })
  await expect(page.getByTestId('chat-stream')).toContainText('demo mock', { timeout: 10_000 })
})

test('?demo=grid comes up as a grid with four panels', async ({ page }) => {
  await page.goto('/?demo=grid')
  await expect(page.getByTestId('grid')).toBeVisible()
  await expect(page.locator('[data-testid^="grid-panel-"]')).toHaveCount(4)
  await expect(page.locator('[data-testid^="grid-panel-"][data-look="answering"]')).toHaveCount(1)
})

test('?mock=1 is empty — the scene lives only under demo', async ({ page }) => {
  await page.goto('/?mock=1')
  await expect(page.getByTestId('intro')).toBeVisible()
})
