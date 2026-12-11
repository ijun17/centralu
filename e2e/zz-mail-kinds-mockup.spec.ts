import { expect, test, type Page } from '@playwright/test'
import { mkdirSync } from 'node:fs'

/** Mockup screenshots for the owner (mail-kinds §4); scratch, never merged */
const OUT = 'mockup-shots'

const shot = (page: Page, name: string) => page.screenshot({ path: `${OUT}/${name}.png` })

const sessionIdNamed = (page: Page, name: string) =>
  page.evaluate((n) => Object.values((window as any).__store.getState().sessions).find((s: any) => s.name === n)!.id as string, name)

const mailFrom = (page: Page, sid: string) =>
  page.evaluate((s) => (window as any).__store.getState().mail.waiting.find((m: any) => m.sender.sessionId === s).id as string, sid)

async function focus(page: Page, name: string): Promise<string> {
  const id = await sessionIdNamed(page, name)
  await page.evaluate((s) => (window as any).__store.getState().focusSession(s), id)
  await expect(page.getByTestId('session-name')).toHaveText(name)
  return id
}

test('mail kinds mockup', async ({ page }) => {
  test.setTimeout(120_000)
  mkdirSync(OUT, { recursive: true })
  await page.addInitScript(() => localStorage.setItem('cc-mock-prefs', JSON.stringify({ themeMode: 'dark' })))
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/?demo=mail')

  // 1: a note to the person, drawn open where it was sent
  await focus(page, 'Release notes for beta 36')
  await expect(page.getByTestId('mail-to-you')).toBeVisible()
  await page.waitForTimeout(800)
  await shot(page, '1-note-open-in-conversation')

  // 2a: an open ask, a card at the foot of the conversation with its own field
  const plan = await focus(page, 'Plan the store migration')
  const planMail = await mailFrom(page, plan)
  await expect(page.getByTestId(`mail-ask-card-${planMail}`)).toBeVisible()
  await page.waitForTimeout(800)
  await shot(page, '2a-ask-card-focus-view')
  await page.getByTestId(`mail-ask-card-field-${planMail}`).fill('Keep it for two releases, then drop it in step 44.')
  await shot(page, '2a2-ask-card-focus-view-typing')
  await page.getByTestId(`mail-ask-card-field-${planMail}`).fill('')

  // 3a: the same with choices
  const retain = await focus(page, 'Pick the retention default')
  const retainMail = await mailFrom(page, retain)
  await expect(page.getByTestId(`mail-ask-card-${retainMail}`)).toBeVisible()
  await page.waitForTimeout(800)
  await shot(page, '3a-ask-card-choices-focus-view')

  // 2b, 3b: the Inbox pane, the mail row of each ask
  await page.getByTestId('counter').click()
  await expect(page.getByTestId('inbox')).toBeVisible()
  await page.evaluate((id) => (window as any).__store.getState().openMail(id), planMail)
  await expect(page.getByTestId('inbox-right').getByTestId(`mail-ask-card-${planMail}`)).toBeVisible()
  await page.waitForTimeout(800)
  await shot(page, '2b-ask-card-inbox-pane')
  await page.evaluate((id) => (window as any).__store.getState().openMail(id), retainMail)
  await expect(page.getByTestId('inbox-right').getByTestId(`mail-ask-card-${retainMail}`)).toBeVisible()
  await page.waitForTimeout(800)
  await shot(page, '3b-ask-card-choices-inbox-pane')
})
