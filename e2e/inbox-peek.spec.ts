import { expect, test, type Page } from '@playwright/test'
import { failTurn } from './fixtures/control.js'
import { newSession, setup } from './fixtures/project-screen.js'

const peek = (page: Page) => page.getByTestId('inbox-peek')
const nameOf = (page: Page, id: string) => page.evaluate((s) => (window as any).__store.getState().sessions[s].name as string, id)

const fails = (page: Page, id: string) => failTurn(page, id, 'boom')

async function twoSessions(page: Page): Promise<{ away: string; shown: string; third: string }> {
  await page.clock.install()
  await setup(page, ['/tmp/alpha'])
  const away = await newSession(page, 'alpha')
  const third = await newSession(page, 'alpha')
  const shown = await newSession(page, 'alpha')
  await page.evaluate(() => (window as any).__store.setState({ appFocused: true }))
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000)
  return { away, shown, third }
}

test('a row that arrived is written out in the capsule for 5 s, then folds back into the count', async ({ page }) => {
  const { away } = await twoSessions(page)
  await expect(peek(page)).not.toHaveAttribute('data-open')

  await fails(page, away)
  await expect(peek(page)).toHaveText(`${await nameOf(page, away)} stopped with an error: boom`)
  await page.clock.runFor(50)
  await expect(peek(page)).toHaveAttribute('data-open', 'true')

  await page.clock.runFor(4_850)
  await expect(peek(page)).toHaveAttribute('data-open', 'true')
  await page.clock.runFor(200)
  await expect(peek(page)).not.toHaveAttribute('data-open')
  await expect(page.getByTestId('count-waiting')).toHaveText('1')
})

test('rows that arrived while the window was behind are written out when the person comes back, with how many more, but one answered meanwhile', async ({ page }) => {
  const { away, shown, third } = await twoSessions(page)
  await page.evaluate(() => (window as any).__store.setState({ appFocused: false }))
  await page.evaluate((id) => (window as any).__mock.emit({ type: 'approval_request', sessionId: id, requestId: 'r1', detail: { kind: 'command', command: 'ls', cwd: '/tmp' } }), third)
  await page.evaluate((id) => (window as any).__mock.emit({ type: 'approval_resolved', sessionId: id, requestId: 'r1', decision: 'allow' }), third)
  await page.clock.runFor(100)
  await fails(page, away)
  await page.clock.runFor(100)
  await fails(page, shown)
  await page.clock.runFor(5_000)
  await expect(peek(page)).not.toHaveAttribute('data-open')

  await page.evaluate(() => (window as any).__store.setState({ appFocused: true }))
  await expect(peek(page)).toHaveText(`${await nameOf(page, shown)} stopped with an error: boom · 1 more`)
  await page.clock.runFor(50)
  await expect(peek(page)).toHaveAttribute('data-open', 'true')
  await page.clock.runFor(5_200)
  await expect(peek(page)).not.toHaveAttribute('data-open')
})
