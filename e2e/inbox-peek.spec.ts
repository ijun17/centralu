import { expect, test, type Page } from '@playwright/test'
import { newSession, setup } from './fixtures/project-screen.js'

const peek = (page: Page) => page.getByTestId('inbox-peek')
const notices = (page: Page) =>
  page.evaluate(() => ((window as any).__store.getState().notices as { sessionId: string; kind: string }[]).map((n) => `${n.sessionId}:${n.kind}`))
const nameOf = (page: Page, id: string) => page.evaluate((s) => (window as any).__store.getState().sessions[s].name as string, id)

async function finish(page: Page, id: string) {
  await page.evaluate((sid) => {
    const m = (window as any).__mock
    m.emit({ type: 'message_delta', sessionId: sid, role: 'assistant', text: 'done' })
    m.emit({ type: 'turn_complete', sessionId: sid })
  }, id)
}

async function twoSessions(page: Page): Promise<{ away: string; shown: string }> {
  await page.clock.install()
  await setup(page, ['/tmp/alpha'])
  const away = await newSession(page, 'alpha')
  const shown = await newSession(page, 'alpha')
  await page.evaluate(() => (window as any).__store.setState({ appFocused: true }))
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000)
  return { away, shown }
}

test('a turn that finished is written out in the capsule for 5 s, then folds back into the count', async ({ page }) => {
  const { away } = await twoSessions(page)
  await expect(peek(page)).not.toHaveAttribute('data-open')

  await finish(page, away)
  await expect(peek(page)).toHaveText(`${await nameOf(page, away)} finished`)
  await page.clock.runFor(50)
  await expect(peek(page)).toHaveAttribute('data-open', 'true')
  await expect(page.getByTestId('notice')).toHaveCount(0)
  await expect(page.getByTestId('notices')).toHaveCount(0)

  await page.clock.runFor(4_850)
  await expect(peek(page)).toHaveAttribute('data-open', 'true')
  await page.clock.runFor(200)
  await expect(peek(page)).not.toHaveAttribute('data-open')
  expect(await notices(page)).toEqual([`${away}:done`])
})

test('a turn that finished on screen is told too, and done with once its line has folded', async ({ page }) => {
  const { shown } = await twoSessions(page)
  await finish(page, shown)
  await page.clock.runFor(50)
  await expect(peek(page)).toHaveText(`${await nameOf(page, shown)} finished`)
  expect(await notices(page)).toEqual([`${shown}:done`])

  await page.clock.runFor(5_200)
  await expect(peek(page)).not.toHaveAttribute('data-open')
  await expect.poll(() => notices(page)).toEqual([])
})

test('a notice that arrived while the window was behind is written out when the person comes back, with how many more', async ({ page }) => {
  const { away, shown } = await twoSessions(page)
  await page.evaluate(() => (window as any).__store.setState({ appFocused: false }))
  await finish(page, away)
  await page.clock.runFor(100)
  await finish(page, shown)
  await page.clock.runFor(5_000)
  await expect(peek(page)).not.toHaveAttribute('data-open')

  await page.evaluate(() => (window as any).__store.setState({ appFocused: true }))
  await expect(peek(page)).toHaveText(`${await nameOf(page, shown)} finished · 1 more`)
  await page.clock.runFor(50)
  await expect(peek(page)).toHaveAttribute('data-open', 'true')
  await page.clock.runFor(5_200)
  await expect(peek(page)).not.toHaveAttribute('data-open')
})
