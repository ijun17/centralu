import { expect, test, type Page } from '@playwright/test'
import { startSession } from './fixtures/new-session.js'
import { openMock } from './fixtures/mock-page.js'

const read = (page: Page, id: string) =>
  page.evaluate((sid) => {
    const s = (window as any).__store.getState().sessions[sid]
    return { lastSeq: s.lastSeq as number, lastReadSeq: s.lastReadSeq as number }
  }, id)

test('an answer that finishes while the app is behind another window does not become read until 3 seconds after the app regains focus', async ({ page }) => {
  test.setTimeout(30000)
  await page.clock.install()
  await openMock(page)
  await page.evaluate(() => ((window as any).__mock.nextPickedDirectory = '/tmp/alpha'))
  await page.getByTestId('add-project').click()
  await startSession(page, 'alpha')
  await expect(page.getByTestId('session-view')).toBeVisible()
  const id = await page.evaluate(() => (window as any).__store.getState().focusedSessionId as string)

  await page.evaluate(() => (window as any).__store.getState().setAppFocused(false))
  await page.evaluate(
    (sid) => (window as any).__mock.emit({ type: 'message_delta', sessionId: sid, role: 'assistant', text: 'finished while you were away' }),
    id,
  )
  await expect(page.getByTestId('session-view')).toContainText('finished while you were away')
  const before = await read(page, id)
  expect(before.lastSeq).toBeGreaterThan(before.lastReadSeq)
  await page.clock.runFor(3600)
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)))
  expect(await read(page, id)).toEqual(before)

  await page.evaluate(() => (window as any).__store.getState().setAppFocused(true))
  await expect.poll(() => read(page, id), { timeout: 6000 }).toEqual({ lastSeq: before.lastSeq, lastReadSeq: before.lastSeq })
})
