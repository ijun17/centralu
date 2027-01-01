import { expect, test, type Page } from '@playwright/test'
import { newSession, setup } from './project-screen.js'

const stream = (page: Page) => page.getByTestId('chat-stream')
const distanceFromBottom = (page: Page) =>
  stream(page).evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)

const burst = (page: Page, count: number, from = 0) =>
  page.evaluate(
    ({ count, from }) => {
      const m = (window as any).__mock
      const id = (window as any).__store.getState().focusedSessionId
      for (let i = from; i < from + count; i++)
        m.emit({ type: 'message_delta', sessionId: id, role: 'assistant', text: `answer line ${i}\n\n` })
    },
    { count, from },
  )

async function settled(page: Page) {
  let last = -1
  await expect
    .poll(async () => {
      const height = await stream(page).evaluate((el) => el.scrollHeight)
      const steady = height === last
      last = height
      return steady
    })
    .toBe(true)
}

async function streamingAtBottom(page: Page) {
  await setup(page, ['/tmp/alpha'])
  await newSession(page, 'alpha')
  await page.getByTestId('prompt-input').fill('task')
  await page.getByTestId('prompt-input').press('Enter')
  await burst(page, 60)
  await settled(page)
  await expect.poll(() => distanceFromBottom(page)).toBeLessThan(80)
}

async function staysPut(page: Page) {
  await expect.poll(() => distanceFromBottom(page)).toBeGreaterThan(80)
  await expect
    .poll(() =>
      stream(page).evaluate(async (el) => {
        const now = el.scrollTop
        for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r))
        return el.scrollTop === now
      }),
    )
    .toBe(true)
  const before = await stream(page).evaluate((el) => {
    const w = window as any
    w.__followTops = []
    el.addEventListener('scroll', () => w.__followTops.push(el.scrollTop))
    return el.scrollTop
  })
  await burst(page, 20, 60)
  await expect(page.getByText('answer line 79')).toBeAttached()
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
  expect((await page.evaluate(() => (window as any).__followTops as number[])).filter((top) => top !== before)).toEqual([])
  expect(await stream(page).evaluate((el) => el.scrollTop)).toBe(before)
  expect(await distanceFromBottom(page)).toBeGreaterThan(80)
}

export function autoFollowTests(): void {
  test.describe('following the bottom of the conversation', () => {
    test('a large answer landing in one burst is followed to its end — nobody touched the list', async ({ page }) => {
      await setup(page, ['/tmp/alpha'])
      await newSession(page, 'alpha')
      const input = page.getByTestId('prompt-input')
      await input.fill('first question\n' + 'content\n'.repeat(40))
      await page.getByTestId('prompt-input').press('Enter')
      await input.fill('second question\n' + 'content\n'.repeat(40))
      await page.getByTestId('prompt-input').press('Enter')
      await burst(page, 60)
      await page.evaluate(() => {
        const s = (window as any).__store.getState()
        ;(window as any).__mock.emit({ type: 'turn_complete', sessionId: s.focusedSessionId })
      })

      await settled(page)
      expect(await distanceFromBottom(page)).toBeLessThan(80)
      await expect(page.getByText('answer line 59')).toBeInViewport()
    })

    test('a wheel up while an answer streams lets go, and later lines do not pull it back', async ({ page }) => {
      await streamingAtBottom(page)
      await stream(page).hover()
      await page.mouse.wheel(0, -600)
      await staysPut(page)
    })

    test('PageUp on the conversation lets go, and later lines do not pull it back', async ({ page }) => {
      await streamingAtBottom(page)
      await page.getByText('answer line 55', { exact: true }).click()
      await page.keyboard.press('PageUp')
      await page.keyboard.press('PageUp')
      await staysPut(page)
    })
  })
}
