import { expect } from '@playwright/test'
import { failTurn, newSession, setup } from '../control.js'
import type { Scene } from './scene.js'

export const inboxScene: Scene = async (page, look) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const session = await newSession(page, 'alpha', 'Check the links')
  const asker = await newSession(page, 'alpha', 'Check the release')
  const asked = await page.evaluate((id) => {
    const mock = (window as any).__mock
    const from = { address: `session:mock/${id}`, kind: 'session', sessionId: id, name: 'Release', state: 'idle' }
    const person = { address: 'person', kind: 'person', sessionId: null, name: null, state: null }
    const first = mock.seedMail({ from: person, to: from, body: 'Is it ready?', needsReply: false })
    return mock.seedMail({ from, replyTo: first, body: 'Which branch?', choices: ['main', 'release'] }) as string
  }, asker)
  await expect(page.locator('inbox-button')).toHaveAttribute('state', 'waiting')
  await page.getByTestId('counter').click()
  await expect(page.getByTestId(`mail-waiting-${asked}`)).toBeVisible()
  await expect(page.locator('mail-message[mine]')).toBeVisible()
  await look()
  await page.getByTestId('inbox-everything-toggle').click()
  await expect(page.locator('inbox-group[name="All mail"] mail-row')).toBeVisible()
  await page.getByTestId(`mail-ask-choices-${asked}-own`).click()
  await expect(page.getByTestId('mail-reply')).toBeVisible()
  await look()
  await failTurn(page, session)
  await expect(page.getByTestId(`inbox-open-${session}`)).toBeVisible()
  await look()
}
