import { expect, test, type Page } from '@playwright/test'
import { setup as firstRun } from './fixtures/control.js'
import { setup, newSession } from './fixtures/panel.js'
import { openMock } from './fixtures/mock-page.js'

async function stubUsage(page: Page, windows?: unknown[]) {
  await page.evaluate((ws: unknown[] | undefined) => {
    ;(window as never as { __mock: any }).__mock.usageState = {
      supported: true,
      usage: {
        plan: 'max',
        windows: ws ?? [{ id: 'session', label: '5 hours', percent: 41, resetsAt: null, scope: null }],
        daily: [],
      },
    }
  }, windows)
}

test('usage gets one donut per tool — the screen never guesses which tool is meant', async ({ page }) => {
  await setup(page)
  await stubUsage(page)
  await newSession(page, 'alpha', 'claude', "Claude's task")

  await expect(page.getByTestId('usage-donut-claude')).toBeVisible()
  await expect(page.getByTestId('usage-donut-codex')).toBeVisible()

  await page.getByTestId('usage-donut-codex').click()
  await expect(page.getByTestId('usage-drop-title')).toHaveText('Codex')
  await expect(page.getByTestId('usage-drop')).toContainText('Codex')
  await expect(page.getByTestId('usage-drop')).not.toContainText('Claude Code')
  await expect(page.getByTestId('usage-panel')).toHaveCount(1)

  await page.getByTestId('usage-donut-claude').click()
  await expect(page.getByTestId('usage-drop-title')).toHaveText('Claude Code')
})

test('the panel shows the last reading until the new one is there', async ({ page }) => {
  await setup(page)
  await page.evaluate(() => {
    const m = (window as never as { __mock: any }).__mock
    const reading = (percent: number) => ({
      supported: true,
      usage: { plan: 'max', windows: [{ id: 'session', label: '5 hours', percent, resetsAt: null, scope: null }], daily: [] },
    })
    const fresh = new Promise((answer) => (m.answerFresh = () => answer(reading(52))))
    let reads = false
    m.agents.usage = async (ask: { poll?: boolean }) => (ask.poll && reads ? reading(41) : ((reads = true), fresh))
    const history = m.usage.history
    m.historyAsked = 0
    m.usage.history = (ask: unknown) => (m.historyAsked++, history.call(m.usage, ask))
  })
  await newSession(page, 'alpha', 'claude', "Claude's task")
  await page.getByTestId('usage-donut-claude').click()
  await expect(page.getByTestId('usage-panel')).toContainText('41%')
  const asked = () => page.evaluate(() => (window as never as { __mock: any }).__mock.historyAsked as number)
  await expect.poll(asked).toBe(1)
  await page.evaluate(() => (window as never as { __mock: any }).__mock.answerFresh())
  await expect(page.getByTestId('usage-panel')).toContainText('52%')
  await expect.poll(asked).toBe(2)
})

test('the panel waits for the new reading when the last one failed and left no figure', async ({ page }) => {
  await setup(page)
  await page.evaluate(() => {
    const m = (window as never as { __mock: any }).__mock
    const fresh = new Promise((answer) => (m.answerFresh = () => answer({ supported: true, usage: { plan: 'max', windows: [{ id: 'session', label: '5 hours', percent: 52, resetsAt: null, scope: null }], daily: [] } })))
    m.agents.usage = async (ask: { poll?: boolean }) => (ask.poll ? { supported: false, reason: 'no network', usage: null } : fresh)
  })
  await newSession(page, 'alpha', 'claude', "Claude's task")
  await page.getByTestId('usage-donut-claude').click()
  await expect(page.getByTestId('usage-loading')).toBeVisible()
  await page.evaluate(() => (window as never as { __mock: any }).__mock.answerFresh())
  await expect(page.getByTestId('usage-panel')).toContainText('52%')
})

test('a tool that is not logged in gets an signed-out donut, not a usage one (#59)', async ({ page }) => {
  await openMock(page)
  await page.evaluate(() => {
    const m = (window as never as { __mock: any }).__mock
    const as = (name: string, s: object) => ({ ...m.detected.find((t: any) => t.name === name), ...s })
    m.detected = [
      as('claude', { installed: true, loggedIn: true, detail: 'mock 2.1.0' }),
      as('codex', { installed: true, loggedIn: false, detail: 'not logged in' }),
    ]
  })
  await expect(page.getByTestId('intro')).toBeVisible()
  await page.getByTestId('intro-card-claude').click()

  await page.getByTestId('usage-donut-claude').click()

  await expect(page.getByTestId('usage-donut-claude')).toBeVisible()
  await expect(page.getByTestId('usage-donut-claude')).not.toHaveAttribute('data-signed-out', 'true')
  await expect(page.getByTestId('usage-donut-codex')).toHaveAttribute('data-signed-out', 'true')

  await page.evaluate(() => {
    const m = (window as never as { __mock: any }).__mock
    const claude = m.detected.find((t: any) => t.name === 'claude')
    m.detected = [{ ...claude, installed: false, loggedIn: false, detail: 'not installed' }]
  })
  await page.getByTestId('usage-donut-claude').click()
  await page.getByTestId('usage-donut-claude').click()
  await expect(page.getByTestId('usage-no-agent')).toBeVisible()
})

test('a tool check that fails is not "no agent": the strip keeps what it said last (#850)', async ({ page }) => {
  await firstRun(page)
  await expect(page.getByTestId('usage-donut-claude')).toBeVisible()

  await page.evaluate(() => {
    const m = (window as never as { __mock: any }).__mock
    m.agents.detect = () => Promise.reject(new Error('detect did not answer'))
  })
  await page.getByTestId('usage-donut-claude').click()
  await expect(page.getByTestId('usage-no-agent')).toHaveCount(0)
  await expect(page.getByTestId('usage-donut-claude')).toBeVisible()
})

test('if the weekly limit is unknown, the donut says so', async ({ page }) => {
  await setup(page)
  await newSession(page, 'alpha', 'claude', 'task')

  const donut = page.getByTestId('usage-donut-claude')
  await expect(donut).toHaveAttribute('data-percent', '')

  await stubUsage(page, [{ id: 'weekly_all', label: 'Weekly', percent: 93, resetsAt: null, scope: null }])
  await donut.click()
  await expect(page.getByTestId('usage-drop')).toBeVisible()
  await expect.poll(async () => donut.getAttribute('data-percent')).toBe('93')
})
