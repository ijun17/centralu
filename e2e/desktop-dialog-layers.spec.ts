import { expect, test, type Page } from '@playwright/test'

const answers = (page: Page) => page.evaluate(() => (window as any).__mock.approvalAnswers as unknown[])
const openLayers = (page: Page) => page.evaluate(() => (window as any).__store.getState().openLayers as number)

async function cardWaiting(page: Page) {
  await expect(page.getByTestId('session-view').first()).toBeVisible()
  const sid = await page.evaluate(() => (window as any).__store.getState().focusedSessionId as string)
  expect(sid).toBeTruthy()
  await page.evaluate(
    (s) => (window as any).__mock.requestApproval(s, { kind: 'command', command: 'rm -rf build', cwd: '/tmp/alpha' }, 'behind'),
    sid,
  )
  await expect(page.locator('[data-testid="approval-card"]').first()).toBeAttached()
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  return sid
}

const DIALOGS = [
  { dialog: 'quit&background=off', testId: 'confirm-quit' },
  { dialog: 'restart', testId: 'confirm-restart-keeper' },
] as const

for (const { dialog, testId } of DIALOGS) {
  test(`y does not answer the card behind the ${testId} dialog, and does once it closes`, async ({ page }) => {
    await page.goto(`/shell-banner.html?dialog=${dialog}`)
    const box = page.getByTestId(testId)
    await expect(box).toBeVisible()
    const sid = await cardWaiting(page)

    await page.keyboard.press('y')
    await page.waitForTimeout(300)
    expect(await answers(page)).toEqual([])
    expect(await openLayers(page)).toBe(1)

    await box.click({ position: { x: 5, y: 5 } })
    await expect(box).toHaveCount(0)
    expect(await openLayers(page)).toBe(0)
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await page.keyboard.press('y')
    await expect.poll(() => answers(page)).toContainEqual({ sessionId: sid, requestId: 'behind', decision: 'allow' })
  })
}
