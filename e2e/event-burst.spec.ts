import { test, expect } from '@playwright/test'
import { newSession, setup } from './fixtures/control.js'

test('a burst of events with no task between them is all drawn, and the turn ends', async ({ page }) => {
  const errors: string[] = []
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  page.on('pageerror', (e) => errors.push(String(e)))
  await setup(page, { projects: ['/tmp/alpha'] })
  const id = await newSession(page, 'alpha', 'count up')

  await page.evaluate(async (sid: string) => {
    const mock = (window as any).__mock
    mock.emit({ type: 'state_change', sessionId: sid, state: 'working' })
    let chain: Promise<void> = Promise.resolve()
    for (let i = 1; i <= 300; i++) {
      chain = chain.then(() => mock.emit({ type: 'message_delta', sessionId: sid, role: 'assistant', text: `${i}\n`, messageId: `m${i}` }))
    }
    await chain.then(() => mock.emit({ type: 'turn_complete', sessionId: sid }))
  }, id)

  await expect(page.getByTestId('msg-assistant').last()).toHaveText('300')
  await expect(page.getByTestId('activity-row')).toHaveCount(0)
  await expect(page.getByTestId('sticky-user')).toBeVisible()
  expect(errors.filter((e) => /Maximum update depth|subscriber of the host connection threw/.test(e))).toEqual([])
})
