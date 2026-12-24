import { expect, test, type Page } from '@playwright/test'
import { newSession, setup } from './fixtures/control.js'

type MockWindow = { __mock: any; __store: any }

const HOUR = 3600_000

function figures(here: string) {
  const now = Date.now()
  const since = new Date(now - 5 * HOUR).toISOString()
  const today = new Date(now - 12 * HOUR).toISOString()
  const countingSince = new Date(now - 30 * HOUR).toISOString()
  const claude = (read: number, rebuilds: number) => ({
    requests: 412,
    inputTokens: 18_400,
    cacheReadTokens: read,
    cacheCreationTokens: 1_940_000,
    rebuilds,
    rebuildTokens: rebuilds * 170_000,
    cacheReadCost: read * 0.1,
    cacheWriteCost: 2_380_000,
    rebuildCauses: rebuilds === 6 ? { expired: 3, model_change: 1, compaction: 1, launch_settings: 1 } : { expired: 6, model_change: 3 },
    expiredIdleMs: { min: 64 * 60_000, max: 64 * 60_000 },
    sessions: [
      { sessionId: here, name: 'Cached work', requests: 9, inputTokens: 1, cacheReadTokens: 1, cacheCreationTokens: 1_120_000, rebuilds: 3, rebuildTokens: 600_000, rebuildCauses: { expired: 2, model_change: 1 } },
      { sessionId: 'gone', name: '', requests: 2, inputTokens: 1, cacheReadTokens: 1, cacheCreationTokens: 540_000, rebuilds: 1 },
    ],
  })
  return {
    claude: {
      writes: true,
      countingSince,
      windows: [
        { id: '5h', label: 'last 5 h', since, ...claude(31_200_000, 6) },
        { id: 'today', label: 'today', since: today, ...claude(5_000_000, 9) },
      ],
    },
    codex: {
      writes: false,
      countingSince,
      windows: [
        {
          id: '5h',
          label: 'last 5 h',
          since,
          requests: 96,
          inputTokens: 410_000,
          cacheReadTokens: 3_900_000,
          cacheCreationTokens: 0,
          rebuilds: 0,
          sessions: [],
        },
      ],
    },
    'box.claude': {
      writes: true,
      countingSince,
      windows: [
        {
          id: '5h',
          label: 'last 5 h',
          since,
          requests: 30,
          inputTokens: 0,
          cacheReadTokens: 710_000,
          cacheCreationTokens: 290_000,
          rebuilds: 2,
          sessions: [{ sessionId: 'box.s9', name: 'Remote work', requests: 30, inputTokens: 0, cacheReadTokens: 710_000, cacheCreationTokens: 290_000, rebuilds: 2 }],
        },
      ],
    },
  }
}

async function answer(page: Page, cacheStats: unknown): Promise<void> {
  await page.evaluate((c) => {
    const m = (window as unknown as MockWindow).__mock
    m.usageState = {
      supported: true,
      usage: { plan: 'max', windows: [{ id: 'weekly_all', label: 'Weekly', percent: 40, resetsAt: null, scope: null }], daily: [] },
    }
    m.cacheStats = c
  }, cacheStats)
  await page.evaluate(() => (window as unknown as MockWindow).__mock.setConnectionState('disconnected'))
  await expect(page.getByTestId('connection')).toBeVisible()
  await page.evaluate(() => (window as unknown as MockWindow).__mock.setConnectionState('connected'))
  await expect(page.getByTestId('connection')).toHaveCount(0)
}

async function isOneFrame(page: Page, name: string): Promise<void> {
  const group = page.getByRole('radiogroup', { name })
  await expect(group).toHaveCSS('border-top-width', '1px')
  await expect(group.getByRole('radio').first()).toHaveCSS('border-top-width', '0px')
}

test('the gauge says the cache hit rate on hover, and its dropdown breaks it down and opens the session that wrote most', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const cached = await newSession(page, 'alpha', 'the cached one', { tool: 'claude' })
  const other = await newSession(page, 'alpha', 'another one', { tool: 'claude' })
  expect(other).not.toBe(cached)
  await answer(page, figures(cached))

  await test.step('hover: one short line', async () => {
    await page.getByTestId('usage-donut-claude').hover()
    await expect(page.getByTestId('usage-donut-cache-claude')).toHaveText('Cache hit 94.1% · last 5 h')
  })

  await test.step('click: the breakdown for the last 5 hours', async () => {
    await page.getByTestId('usage-donut-claude').click()
    const cache = page.getByTestId('usage-cache')
    await expect(cache).toHaveAttribute('data-window', '5h')
    await isOneFrame(page, 'Cache window')
    await expect(page.getByTestId('usage-cache-rate')).toHaveText('94.1%')
    await expect(page.getByTestId('usage-cache-read')).toContainText('31.2M')
    await expect(page.getByTestId('usage-cache-written')).toContainText('1.9M')
    await expect(page.getByTestId('usage-cache-uncached')).toContainText('18.4k')
    await expect(page.getByTestId('usage-cache-rebuilds')).toContainText('6 of 412 requests')
    await expect(page.getByTestId('usage-cache-causes')).toHaveText(
      '6 rebuilds · 1M written: 3 cache expired (idle 64 min) · 1 model change · 1 compaction · 1 launch settings changed',
    )
    await expect(page.getByTestId('usage-cache-write-share')).toHaveText('writes: 43.3% of cache cost')
    await expect(page.getByTestId('usage-cache-sessions')).toContainText('1.1M · 3 rebuilds (600k)')
    await expect(page.getByTestId(`usage-cache-session-causes-${cached}`)).toHaveText('2 cache expired · 1 model change')
    await expect(page.getByTestId('usage-cache-sessions')).toContainText('Most cache writes')
    await expect(page.getByTestId('usage-cache-reads-only')).toHaveCount(0)
  })

  await test.step('the switch shows today', async () => {
    await page.getByTestId('usage-cache-window-today').click()
    await expect(page.getByTestId('usage-cache')).toHaveAttribute('data-window', 'today')
    await expect(page.getByTestId('usage-cache-rate')).toHaveText('71.9%')
    await expect(page.getByTestId('usage-cache-rebuilds')).toContainText('9 of 412 requests')
    await expect(page.getByTestId('usage-cache-causes')).toHaveText('9 rebuilds · 1.5M written: 6 cache expired (idle 64 min) · 3 model change')
    await expect(page.getByTestId('usage-cache-write-share')).toHaveText('writes: 82.6% of cache cost')
  })

  await test.step('the keyboard reaches each window and picks it', async () => {
    const [last5h, today] = [page.getByTestId('usage-cache-window-5h'), page.getByTestId('usage-cache-window-today')]
    await last5h.focus()
    await page.keyboard.press('Enter')
    await expect(last5h).toHaveAttribute('aria-checked', 'true')
    await expect(page.getByTestId('usage-cache')).toHaveAttribute('data-window', '5h')
    await page.keyboard.press('ArrowRight')
    await expect(today).toBeFocused()
    await expect(today).toHaveAttribute('aria-checked', 'true')
    await expect(last5h).toHaveAttribute('aria-checked', 'false')
    await expect(page.getByTestId('usage-cache')).toHaveAttribute('data-window', 'today')
  })

  await test.step('a session that is gone is named, not a button', async () => {
    await expect(page.getByTestId('usage-cache-session-gone')).toContainText('Deleted session')
    await expect(page.locator('button[data-testid="usage-cache-session-gone"]')).toHaveCount(0)
  })

  await test.step('a session row opens that session and closes the dropdown', async () => {
    await page.getByTestId(`usage-cache-session-${cached}`).click()
    await expect(page.getByTestId('usage-drop')).toHaveCount(0)
    await expect.poll(() => page.evaluate(() => (window as unknown as MockWindow).__store.getState().focusedSessionId)).toBe(cached)
  })
})

test('Codex is said to report cache reads only', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await answer(page, figures('none'))
  await page.getByTestId('usage-donut-codex').hover()
  await expect(page.getByTestId('usage-donut-cache-codex')).toHaveText('Cache hit 90.5% · last 5 h')
  await page.getByTestId('usage-donut-codex').click()
  await expect(page.getByTestId('usage-cache-rate')).toHaveText('90.5%')
  await expect(page.getByTestId('usage-cache-written')).toContainText('not reported')
  await expect(page.getByTestId('usage-cache-reads-only')).toHaveText(
    'Codex reports cache reads only, not writes: the hit rate is cached input over all input.',
  )
  await expect(page.getByTestId('usage-cache-rebuilds')).toContainText('0 of 96 requests')
  await expect(page.getByTestId('usage-cache-causes')).toHaveCount(0)
})

test("a linked machine's donut shows that machine's own cache figures", async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => (window as unknown as MockWindow).__mock.machines.add({ shell: 'posix', name: 'Box', sshTarget: 'me@box' }))
  await answer(page, figures('none'))
  await expect(page.getByTestId('usage-donut-box.claude')).toBeVisible()
  await page.getByTestId('usage-donut-box.claude').hover()
  await expect(page.getByTestId('usage-donut-cache-box.claude')).toHaveText('Cache hit 71.0% · last 5 h')
  await page.getByTestId('usage-donut-box.claude').click()
  await expect(page.getByRole('dialog', { name: 'Claude Code usage on Box' })).toBeVisible()
  await expect(page.getByTestId('usage-cache-rate')).toHaveText('71.0%')
  await expect(page.getByTestId('usage-cache-session-box.s9')).toContainText('Remote work')
})

test('a host that predates the figures leaves the tooltip and the dropdown as they were', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await answer(page, {})
  await page.getByTestId('usage-donut-claude').hover()
  await expect(page.getByTestId('usage-donut-tip-claude')).toContainText('Weekly')
  await expect(page.getByTestId('usage-donut-cache-claude')).toHaveCount(0)
  await page.getByTestId('usage-donut-claude').click()
  await expect(page.getByTestId('usage-panel')).toBeVisible()
  await expect(page.getByTestId('usage-cache')).toHaveCount(0)
})


test('a near-perfect cache rate stays distinct in the tooltip and dropdown (#587)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const cache = figures('none')
  Object.assign(cache.codex.windows[0]!, { inputTokens: 70_689, cacheReadTokens: 35_617_437 })
  await answer(page, cache)
  await page.getByTestId('usage-donut-codex').hover()
  await expect(page.getByTestId('usage-donut-cache-codex')).toHaveText('Cache hit 99.8% · last 5 h')
  await page.getByTestId('usage-donut-codex').click()
  await expect(page.getByTestId('usage-cache-rate')).toHaveText('99.8%')
})

test('a usage history that could not be read says so, and Retry reads it again (#1143)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'work', { tool: 'claude' })
  await page.evaluate(() => {
    const m = (window as unknown as MockWindow).__mock
    m.usageState = { supported: true, usage: { plan: 'max', windows: [{ id: 'weekly_all', label: 'Weekly', percent: 41, resetsAt: null, scope: null }], daily: [] } }
    m.usageHistoryError = 'the host did not answer'
  })
  await page.evaluate(() => (window as unknown as MockWindow).__mock.setConnectionState('disconnected'))
  await page.evaluate(() => (window as unknown as MockWindow).__mock.setConnectionState('connected'))
  await page.getByTestId('usage-donut-claude').click()

  await expect(page.getByTestId('usage-history-failed')).toContainText('Could not read the usage history: the host did not answer')
  await expect(page.getByTestId('usage-history')).toHaveCount(0)

  await page.evaluate(() => ((window as unknown as MockWindow).__mock.usageHistoryError = null))
  await page.getByTestId('usage-history-failed-retry').click()
  await expect(page.getByTestId('usage-history')).toBeVisible()
  await expect(page.getByTestId('usage-history-failed')).toHaveCount(0)
})

test('the dropdown shows the last 7 days: the weekly window over time and the sessions that used most, regrouped by project', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const here = await newSession(page, 'alpha', 'the expensive one', { tool: 'claude' })
  await page.evaluate(
    ({ here, now }) => {
      const m = (window as unknown as MockWindow).__mock
      m.usageState = {
        supported: true,
        usage: { plan: 'max', windows: [{ id: 'weekly_all', label: 'Weekly', percent: 41, resetsAt: null, scope: null }], daily: [] },
      }
      const row = (key: string, name: string, tokens: number, read: number) => ({
        period: new Date(now - 2 * 24 * 3600_000).toISOString(), key, name, requests: 40, inputTokens: tokens - read, cacheReadTokens: read, cacheCreationTokens: 0,
        cacheCreation5mTokens: 0, cacheCreation1hTokens: 0, outputTokens: 0, rebuilds: 1, rebuildCauses: { expired: 1 },
      })
      const at = (days: number, percent: number) => ({ at: new Date(now - days * 24 * 3600_000).toISOString(), percent, resetsAt: null })
      m.usageHistoryState = {
        by: 'session',
        readings: [{ tool: 'claude', account: 'a', window: 'weekly_all', label: 'Weekly', scope: null, points: [at(6, 5), at(3, 22), at(0.1, 41)] }],
        rows: [row(here, 'The expensive one', 4_000_000, 3_760_000), row('gone', 'Older work', 100_000, 50_000)],
      }
    },
    { here, now: Date.now() },
  )
  await page.evaluate(() => (window as unknown as MockWindow).__mock.setConnectionState('disconnected'))
  await page.evaluate(() => (window as unknown as MockWindow).__mock.setConnectionState('connected'))
  await page.getByTestId('usage-donut-claude').click()

  const section = page.getByTestId('usage-history')
  await expect(section).toContainText('Last 7 days')
  await isOneFrame(page, 'Group by')
  await expect(page.getByTestId('usage-history-line')).toContainText('41% now')
  await expect(page.getByTestId(`usage-history-row-${here}`)).toContainText('94.0% hit')
  await expect(page.getByTestId('usage-history-row-gone')).toContainText('Older work')
  expect(await page.evaluate(() => (window as unknown as MockWindow).__mock.usageHistoryCalls.map((c: { by: string }) => c.by))).toEqual(['session'])

  await page.getByTestId('usage-history-by-project').click()
  await expect(page.getByTestId('usage-history-by-project')).toHaveAttribute('aria-checked', 'true')
  await expect.poll(() => page.evaluate(() => (window as unknown as MockWindow).__mock.usageHistoryCalls.map((c: { by: string }) => c.by))).toEqual(['session', 'project'])

  await page.getByTestId('usage-history-by-project').focus()
  await page.keyboard.press('ArrowLeft')
  await expect(page.getByTestId('usage-history-by-session')).toBeFocused()
  await expect(page.getByTestId('usage-history-by-session')).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByTestId('usage-history-by-project')).toHaveAttribute('aria-checked', 'false')
})
