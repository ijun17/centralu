import { expect, test, type Page } from '@playwright/test'
import { newSession, setup } from './fixtures/project-screen.js'
import { openMock } from './fixtures/mock-page.js'
import { screenshots } from './fixtures/screenshots.js'

const asleep = (page: Page, sessionId: string) =>
  page.evaluate((id) => (window as any).__mock.emit({ type: 'session_live', sessionId: id, live: false, reason: 'asleep' }), sessionId)
const resumeCalls = (page: Page) => page.evaluate(() => [...(window as any).__mock.resumeCalls] as string[])

test('a sleeping session says nothing, is not woken by selecting it, and wakes when its composer takes the keyboard', async ({ page }) => {
  await setup(page, ['/tmp/alpha'])
  const first = await newSession(page, 'alpha')
  const second = await newSession(page, 'alpha')
  await asleep(page, first)

  const mark = page.getByTestId(`session-row-${first}`).locator('[data-asleep]')
  await mark.hover()
  await expect(page.getByTestId('tool-mark-tip-claude')).toBeVisible()
  await expect(page.getByTestId('tool-mark-tip-claude')).not.toContainText('asleep')
  await expect(page.getByTestId(`session-row-${second}`).locator('[data-asleep]')).toHaveCount(0)

  await page.getByTestId(`session-row-${first}`).click()
  await expect(page.getByTestId('chat-stream')).toBeVisible()
  await expect(page.getByTestId('dormant-note')).toHaveCount(0)
  await page.getByTestId(`session-row-${second}`).click()
  await page.getByTestId(`session-row-${first}`).click()
  await expect(page.getByTestId('dormant-note')).toHaveCount(0)
  expect(await resumeCalls(page)).toEqual([])

  await page.evaluate(() => ((window as any).__mock.wakeDelayMs = 1500))
  await page.getByTestId('prompt-input').click()
  await expect(page.getByTestId('dormant-note')).toHaveText('Waking session…')
  await expect(page.getByTestId('dormant-note')).toBeHidden()
  await expect(mark).toHaveCount(0)
  expect(await resumeCalls(page)).toEqual([first])

  await page.keyboard.type('next step')
  await expect(page.getByTestId('prompt-input')).toHaveValue('next step')
})

const markEl = (page: Page, sessionId: string) => page.getByTestId(`session-row-${sessionId}`).getByTestId('tool-mark-claude')
const look = async (page: Page, sessionId: string) => {
  const mark = markEl(page, sessionId)
  return {
    look: await mark.getAttribute('data-look'),
    ...(await mark.evaluate((n) => {
      const ring = getComputedStyle(n)
      const chip = getComputedStyle(n.querySelector('span')!)
      return { ring: `${ring.backgroundColor} ${ring.borderTopStyle} ${ring.borderTopWidth}`, fill: chip.backgroundColor, opacity: chip.opacity }
    })),
  }
}
const setState = (page: Page, sessionId: string, state: string) =>
  page.evaluate(
    ([id, st]) => {
      const mock = (window as any).__mock
      if (st !== 'error') mock.emit({ type: 'state_change', sessionId: id, state: 'working' })
      mock.emit({ type: 'state_change', sessionId: id, state: st })
    },
    [sessionId, state],
  )

test('an asleep mark looks exactly like the same session awake, its tooltip too, and an error still stands out (#670)', async ({ page }) => {
  await setup(page, ['/tmp/alpha'])
  const awake = await newSession(page, 'alpha')
  const sleeper = await newSession(page, 'alpha')
  const failed = await newSession(page, 'alpha')
  for (const id of [awake, sleeper]) await setState(page, id, 'waiting_input')
  await setState(page, failed, 'error')
  const markOf = (id: string) => page.getByTestId(`session-row-${id}`).getByTestId('tool-mark-claude')
  await expect(markOf(awake)).toHaveAttribute('data-state', 'waiting_input')
  await expect(markOf(sleeper)).toHaveAttribute('data-state', 'waiting_input')
  await expect(markOf(failed)).toHaveAttribute('data-state', 'error')
  await asleep(page, sleeper)
  await asleep(page, failed)
  await expect(page.getByTestId(`session-row-${sleeper}`).locator('[data-asleep]')).toHaveCount(1)

  expect(await look(page, sleeper)).toEqual(await look(page, awake))
  expect((await look(page, sleeper)).opacity).toBe('1')
  await expect(markOf(sleeper)).toHaveAttribute('data-state', 'waiting_input')

  expect((await look(page, failed)).look).toBe('stopped')
  expect(await look(page, failed)).not.toEqual(await look(page, sleeper))

  await markOf(awake).hover()
  const awakeTip = (await page.getByTestId('tool-mark-tip-claude').textContent())!
  await page.mouse.move(0, 0)
  await markOf(sleeper).hover()
  await expect(page.getByTestId('tool-mark-tip-claude')).toHaveText(awakeTip)
  expect(awakeTip).not.toContain('asleep')
})

test('a message to a sleeping session reads as waking, then goes through', async ({ page }) => {
  await setup(page, ['/tmp/alpha'])
  const id = await newSession(page, 'alpha')
  await asleep(page, id)
  await expect(page.getByTestId(`session-row-${id}`).locator('[data-asleep]')).toHaveCount(1)
  await expect(page.getByTestId('dormant-note')).toHaveCount(0)
  await page.evaluate(() => ((window as any).__mock.wakeDelayMs = 1500))
  await page.keyboard.type('are you there?')
  await expect(page.getByTestId('dormant-note')).toHaveText('Waking session…')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('chat-stream')).toContainText('are you there?')
  await expect(page.getByTestId('dormant-note')).toBeHidden()
  expect(await resumeCalls(page)).toEqual([id])
})

test('a session kept awake by a /loop wake-up says why on its background mark', async ({ page }) => {
  await setup(page, ['/tmp/alpha'])
  const id = await newSession(page, 'alpha')
  await page.evaluate(
    (sid) =>
      (window as any).__mock.emit({
        type: 'background_tasks',
        sessionId: sid,
        live: [{ id: 'schedule-wakeup-w1', kind: 'other', description: 'Wakes itself at 14:05 (/loop): poll CI', stoppable: false, status: 'running' }],
      }),
    id,
  )
  await expect(page.getByTestId(`background-mark-${id}`)).toBeVisible()
  await expect(page.getByTestId(`session-row-${id}`).getByTestId('tool-mark-claude')).toHaveAttribute(
    'aria-label',
    /1 background task running \(keeps the session awake\)\n· Wakes itself at 14:05 \(\/loop\): poll CI/,
  )
})

test('"Put idle sessions to sleep after" is 15 minutes by default, and saves through the host', async ({ page }) => {
  await openMock(page)
  await expect(page.getByTestId('intro')).toBeVisible()
  await page.evaluate(() => (window as any).__store.getState().toggleSettings(true))
  await page.getByTestId('settings-tab-background').click()
  const select = page.getByTestId('settings-sleep-after')
  await expect(select).toHaveValue('15')
  await expect(page.getByTestId('settings-sleep')).toContainText('wakes when you type to it')
  await screenshots(page, 'background-page')
  await select.selectOption('60')
  await expect.poll(() => page.evaluate(() => (window as any).__mock.sleepPolicy.afterMinutes)).toBe(60)
  await select.selectOption('never')
  await expect.poll(() => page.evaluate(() => (window as any).__mock.sleepPolicy.afterMinutes)).toBeNull()

  await page.keyboard.press('Escape')
  await page.evaluate(() => (window as any).__store.getState().toggleSettings(true))
  await page.getByTestId('settings-tab-background').click()
  await expect(page.getByTestId('settings-sleep-after')).toHaveValue('never')
})
