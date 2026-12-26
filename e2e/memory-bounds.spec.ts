import { expect, test } from '@playwright/test'
import { newSession, setup } from './fixtures/project-screen.js'

test('The conversation keeps row heights only for the rows of the session it shows (#392)', async ({ page }) => {
  await setup(page, ['/tmp/alpha'])
  const long = await newSession(page, 'alpha')
  await page.evaluate((sid) => {
    const store = (window as any).__store
    const chat = Array.from({ length: 200 }, (_, i) => ({
      kind: 'assistant',
      seq: 1000 + i,
      storedSeq: 1000 + i,
      text: `passage ${i + 1}. ` + 'The status of the run is summarised here. '.repeat(2 + (i % 5)),
    }))
    store.setState({
      chat: { ...store.getState().chat, [sid]: chat },
      held: { ...store.getState().held, [sid]: [{ from: 1, to: 1199 }] },
      history: { ...store.getState().history, [sid]: { loading: false } },
    })
  }, long)
  const stream = page.getByTestId('chat-stream')
  await expect(stream).toContainText('passage 200.')
  for (let step = 30; step >= 0; step--) {
    await stream.evaluate(async (el, f) => {
      el.scrollTo({ top: el.scrollHeight * f })
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    }, step / 30)
  }
  const sized = () => stream.locator('[data-sized-rows]').getAttribute('data-sized-rows').then(Number)
  await expect.poll(sized).toBeGreaterThan(100)

  const short = await newSession(page, 'alpha')
  expect(short).not.toBe(long)
  await page.evaluate((sid) => {
    const store = (window as any).__store
    const chat = [1, 2, 3].map((seq) => ({ kind: 'assistant', seq, storedSeq: seq, text: `short ${seq}.` }))
    store.setState({
      chat: { ...store.getState().chat, [sid]: chat },
      held: { ...store.getState().held, [sid]: [{ from: 1, to: 3 }] },
      history: { ...store.getState().history, [sid]: { loading: false } },
    })
  }, short)
  await expect(stream).toContainText('short 3.')
  await expect.poll(sized).toBeLessThanOrEqual(3)
})
