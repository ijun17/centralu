import { expect, test, type Page } from '@playwright/test'
import { startSession } from './fixtures/new-session.js'
import { openMock } from './fixtures/mock-page.js'

const answers = (page: Page) => page.evaluate(() => (window as any).__mock.approvalAnswers as unknown[])

async function sessionTyping(page: Page): Promise<string> {
  await openMock(page)
  await page.evaluate(() => ((window as any).__mock.nextPickedDirectory = '/tmp/alpha'))
  await page.getByTestId('add-project').click()
  await startSession(page, 'alpha')
  await expect(page.getByTestId('session-view')).toBeVisible()
  await expect(page.getByTestId('prompt-input')).toBeFocused()
  return page.evaluate(() => (window as any).__store.getState().focusedSessionId as string)
}

const raise = (page: Page, sessionId: string, requestId: string) =>
  page.evaluate(
    ([sid, rid]) => (window as any).__mock.requestApproval(sid, { kind: 'command', command: 'rm -rf build', cwd: '/tmp/alpha' }, rid),
    [sessionId, requestId] as const,
  )

test('in the composer, y and n are typed and mod+⇧Y / mod+⇧D answer the card, which shows them', async ({ page }) => {
  const sid = await sessionTyping(page)
  const input = page.getByTestId('prompt-input')
  const card = page.getByTestId('approval-card')

  await page.keyboard.type('yes')
  await raise(page, sid, 'r1')
  await expect(card).toBeVisible()
  await expect(card).toHaveAttribute('data-keys', 'composer')
  await expect(card.getByTestId('approve-allow')).toContainText('⌘⇧Y')
  await expect(card.getByTestId('approve-deny')).toContainText('⌘⇧D')
  await expect(card.getByRole('button')).toHaveCount(2)

  await page.keyboard.type(' no and')
  await expect(input).toHaveValue('yes no and')

  await page.keyboard.press('ControlOrMeta+Shift+Y')
  await expect.poll(() => answers(page)).toEqual([{ sessionId: sid, requestId: 'r1', decision: 'allow' }])
  await expect(input).toHaveValue('yes no and')
  await page.keyboard.type(' more')
  await expect(input).toHaveValue('yes no and more')

  await raise(page, sid, 'r2')
  await expect(card).toHaveAttribute('data-keys', 'composer')
  await page.keyboard.press('ControlOrMeta+Shift+D')
  await expect.poll(() => answers(page)).toHaveLength(2)
  expect((await answers(page))[1]).toEqual({ sessionId: sid, requestId: 'r2', decision: 'deny' })
  await expect(input).toHaveValue('yes no and more')
})

test('out of the composer the card shows y and n again, and a bare y answers it', async ({ page }) => {
  const sid = await sessionTyping(page)
  const card = page.getByTestId('approval-card')
  await raise(page, sid, 'r1')
  await expect(card).toHaveAttribute('data-keys', 'composer')

  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await expect(card).toHaveAttribute('data-keys', 'bare')
  await expect(card.getByTestId('approve-allow')).toContainText('y')
  await expect(card.getByTestId('approve-allow')).not.toContainText('⌘')
  await page.keyboard.press('y')
  await expect.poll(() => answers(page)).toEqual([{ sessionId: sid, requestId: 'r1', decision: 'allow' }])
})

test("the card's visible button answers it with the keyboard still in the composer", async ({ page }) => {
  const sid = await sessionTyping(page)
  await page.keyboard.type('half a thought')
  await raise(page, sid, 'r1')
  await page.getByTestId('approve-allow').click()
  await expect.poll(() => answers(page)).toEqual([{ sessionId: sid, requestId: 'r1', decision: 'allow' }])
  await expect(page.getByTestId('prompt-input')).toHaveValue('half a thought')
})
