import { test, expect } from '@playwright/test'
import { newSession, setup } from './fixtures/control.js'

test('a draft in a session that is deleted is kept, to be copied', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const id = await newSession(page, 'alpha', 'summarise the notes')
  await page.getByTestId('prompt-input').fill('and the second list too')
  await expect.poll(() => page.evaluate((sid: string) => (window as any).__store.getState().drafts[sid]?.text, id)).toBe('and the second list too')

  await page.evaluate((sid: string) => (window as any).__mock.emit({ type: 'session_deleted', sessionId: sid }), id)
  await expect(page.getByTestId(`session-row-${id}`)).toHaveCount(0)
  await expect(page.getByTestId('kept-draft')).toContainText('was deleted. Your draft is kept here.')
  await expect(page.getByTestId('kept-draft-text')).toHaveText('and the second list too')
  await expect(page.getByTestId('kept-draft-copy')).toBeVisible()

  await page.getByTestId('kept-draft-dismiss').click()
  await expect(page.getByTestId('kept-draft')).toHaveCount(0)
})
