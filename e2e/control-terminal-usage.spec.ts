import { test, expect, type Page } from '@playwright/test'
import { setup, newSession, emitEvent } from './fixtures/control.js'
import { link } from './fixtures/sidebar-machines.js'

test('Context gauge and limit display', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'x')

  await expect(page.getByTestId('context-gauge')).toContainText('—')
  await emitEvent(page, 0, { type: 'context_update', used: 0, window: 200000, exactness: 'exact' })
  await expect(page.getByTestId('context-gauge')).toContainText('0%')

  await emitEvent(page, 0, { type: 'context_update', used: 168000, window: 200000, exactness: 'exact' })
  await expect(page.getByTestId('context-gauge')).toContainText('84%')

  await emitEvent(page, 0, { type: 'limit_reached', usedPercent: 21, windowMins: 10080 })
  await expect(page.getByTestId('limit-badge')).toContainText('21%')
})

test('The context gauge stays filled in after restarting the app (#48)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task')

  await emitEvent(page, 0, { type: 'context_update', used: 168000, window: 200000, exactness: 'exact' })
  await expect(page.getByTestId('context-gauge')).toContainText('84%')

  await page.evaluate(async () => {
    const w = window as any
    await w.__store.getState().attach(w.__mock)
  })

  await expect(page.getByTestId('context-gauge')).toContainText('84%')
  await expect(page.getByTestId('context-gauge')).toHaveText('Context 84%')
})

test('A compaction leaves the context gauge until the next reading, which it then shows (#3183)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task')

  await emitEvent(page, 0, { type: 'context_update', used: 964000, window: 1000000, exactness: 'exact' })
  await expect(page.getByTestId('context-gauge')).toHaveText('Context 96%')
  await emitEvent(page, 0, { type: 'compaction', failed: false, before: 964000, after: 8800 })
  await expect(page.getByText('Earlier messages were compacted here', { exact: true })).toBeVisible()
  await expect(page.getByTestId('context-gauge')).toHaveText('Context 96%')

  await emitEvent(page, 0, { type: 'context_update', used: 118000, window: 1000000, exactness: 'exact' })
  await expect(page.getByTestId('context-gauge')).toHaveText('Context 12%')
})

test('The context gauge reads against the model’s full window and names where the tool compacts in the tooltip (#1553)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task')

  await emitEvent(page, 0, { type: 'context_update', used: 304000, window: 1000000, exactness: 'exact', compactAt: 600000 })
  await expect(page.getByTestId('context-gauge')).toHaveText('Context 30%')
  await expect(page.getByTestId('context-gauge')).toHaveAttribute('title', /Context 304k \/ 1M tokens · compacts at 600k tokens \(60%\)/)
  await expect(page.getByTestId('context-gauge-compact-mark')).toHaveCount(0)

  await emitEvent(page, 0, { type: 'context_update', used: 520000, window: 1000000, exactness: 'exact', compactAt: 600000 })
  await expect(page.getByTestId('context-gauge')).toHaveText('Context 52%')

  await emitEvent(page, 0, { type: 'context_update', used: 100000, window: 153000, exactness: 'exact', compactAt: 120000 })
  await expect(page.getByTestId('context-gauge')).toHaveText('Context 65%')
  await emitEvent(page, 0, { type: 'context_update', used: 21000, window: 153000, exactness: 'estimate' })
  await expect(page.getByTestId('context-gauge')).toHaveText('Context 14%')
  await expect(page.getByTestId('context-gauge')).toHaveAttribute('title', /estimated until the next turn ends/)
  await expect(page.getByTestId('context-gauge-compact-mark')).toHaveCount(0)

  await emitEvent(page, 0, { type: 'context_update', used: 304000, window: 1000000, exactness: 'exact' })
  await expect(page.getByTestId('context-gauge')).toHaveText('Context 30%')
  await expect(page.getByTestId('context-gauge-compact-mark')).toHaveCount(0)
})

test('A terminal belongs to the project, so it persists across switching sessions', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'first session')
  await newSession(page, 'alpha', 'second session')

  await page.getByTestId('evidence-tab-terminal').click()
  await expect(page.getByTestId('evidence-terminal')).toBeVisible()

  const termId = await page.evaluate(() => {
    const m = (window as any).__mock
    const t = [...m.terminalState.byCwd.values()][0][0]
    m.emitTerminal(t.id, 'hello from alpha\r\n')
    return t.id
  })

  const first = await page.evaluate(() => [...(window as any).__mock.heldSessions.keys()][0])
  await page.getByTestId(`session-row-${first}`).click()
  await page.getByTestId('evidence-tab-terminal').click()
  await expect(page.getByTestId('evidence-terminal')).toBeVisible()

  const sameTerminal = await page.evaluate(() => {
    const lists = [...(window as any).__mock.terminalState.byCwd.values()]
    return lists.length === 1 && lists[0].length === 1 && lists[0][0].id
  })
  expect(sameTerminal).toBe(termId)

  await expect(page.getByTestId(`terminal-surface-${termId}`)).toContainText('hello from alpha')
})

test('Keyboard input goes to the shell', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task')
  await page.getByTestId('evidence-tab-terminal').click()
  await expect(page.getByTestId('evidence-terminal')).toBeVisible()

  const id = await page.evaluate(() => [...(window as any).__mock.terminalState.byCwd.values()][0][0].id)
  await page.getByTestId(`terminal-surface-${id}`).click()
  await page.keyboard.type('ls')
  await page.keyboard.press('Enter')

  const sent = await page.evaluate(() =>
    (window as any).__mock.terminalState.input.map((i: { data: string }) => i.data).join(''),
  )
  expect(sent).toContain('ls')
  expect(sent).toContain('\r')
})

test('A terminal that could not be opened says so until the next one opens', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task')
  await page.getByTestId('evidence-tab-terminal').click()
  const surfaces = page.getByTestId('terminal-stack').locator('[data-testid^="terminal-surface-"]')
  await expect(surfaces).toHaveCount(1)

  await page.evaluate(() => ((window as any).__mock.terminalCreateError = 'no more ptys'))
  await page.getByTestId('terminal-add').click()
  await expect(page.getByTestId('terminal-error')).toContainText('Could not read the terminal: no more ptys')

  await page.evaluate(() => ((window as any).__mock.terminalCreateError = null))
  await page.getByTestId('terminal-add').click()
  await expect(surfaces).toHaveCount(2)
  await expect(page.getByTestId('terminal-error')).toBeHidden()
})

test('Opening and closing multiple terminals', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task')
  await page.getByTestId('evidence-tab-terminal').click()

  await expect(page.getByTestId('terminal-stack').locator('[data-testid^="terminal-surface-"]')).toHaveCount(
    1,
  )

  await page.getByTestId('terminal-add').click()
  await page.getByTestId('terminal-add').click()
  const surfaces = page.getByTestId('terminal-stack').locator('[data-testid^="terminal-surface-"]')
  await expect(surfaces).toHaveCount(3)

  const ids = await page.evaluate(() =>
    [...(window as any).__mock.terminalState.byCwd.values()][0].map((t: { id: string }) => t.id),
  )
  await page.getByTestId(`terminal-close-${ids[1]}`).click()
  await expect(surfaces).toHaveCount(2)
  const titles = await page.evaluate(() =>
    [...(window as any).__mock.terminalState.byCwd.values()][0].map((t: { title: string }) => t.title),
  )
  expect(titles).toEqual(['Terminal 1', 'Terminal 2'])
})

test('Closing one terminal does not recreate the remaining ones', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task')
  await page.getByTestId('evidence-tab-terminal').click()
  await page.getByTestId('terminal-add').click()

  const ids = await page.evaluate(() =>
    [...(window as any).__mock.terminalState.byCwd.values()][0].map((t: { id: string }) => t.id),
  )
  await expect(page.getByTestId(`terminal-surface-${ids[0]}`)).toBeVisible()

  await page.evaluate((id) => (window as any).__mock.emitTerminal(id, 'dev server running\r\n'), ids[0])

  await page.evaluate((id) => {
    const el = document.querySelector(`[data-testid="terminal-surface-${id}"] .xterm`) as HTMLElement & {
      __kept?: boolean
    }
    el.__kept = true
  }, ids[0])

  await page.getByTestId(`terminal-close-${ids[1]}`).click()
  await expect(page.getByTestId(`terminal-surface-${ids[1]}`)).toHaveCount(0)

  const kept = await page.evaluate((id) => {
    const el = document.querySelector(`[data-testid="terminal-surface-${id}"] .xterm`) as
      (HTMLElement & { __kept?: boolean }) | null
    return el?.__kept === true
  }, ids[0])
  expect(kept).toBe(true)
})

async function openTerminal(page: Page): Promise<string> {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task')
  await page.getByTestId('evidence-tab-terminal').click()
  await expect(page.getByTestId('terminal-stack').locator('[data-testid^="terminal-surface-"]')).toHaveCount(1)
  return page.evaluate(() => [...(window as any).__mock.terminalState.byCwd.values()][0][0].id)
}

test('a resync redraws a terminal from the host: output from the gap, and Restart for a shell that died meanwhile', async ({ page }) => {
  const id = await openTerminal(page)
  await page.evaluate((tid) => {
    const t = [...(window as any).__mock.terminalState.byCwd.values()][0][0]
    if (t.id !== tid) throw new Error('another terminal')
    t.history += 'printed while away\r\n'
    t.alive = false
  }, id)
  await expect(page.getByTestId(`terminal-restart-${id}`)).toHaveCount(0)

  await page.evaluate(() => (window as any).__mock.setConnectionState('resync_required'))

  await expect(page.getByTestId(`terminal-surface-${id}`)).toContainText('printed while away')
  await expect(page.getByTestId(`terminal-restart-${id}`)).toBeVisible()
})

test('output that arrives between the terminal list and the view mounting is not lost', async ({ page }) => {
  const id = await openTerminal(page)
  await page.getByTestId('evidence-tab-files').click()
  await expect(page.getByTestId('evidence-terminal')).toHaveCount(0)
  await page.evaluate((tid) => {
    const m = (window as any).__mock
    const real = m.terminal.list
    m.terminal.list = ({ projectId }: { projectId: string }) => {
      const answer = real({ projectId })
      void answer
        .then(() => Promise.resolve())
        .then(() => Promise.resolve())
        .then(() => m.emitTerminal(tid, 'printed in the gap\r\n'))
      return answer
    }
  }, id)

  await page.evaluate(() => (window as any).__store.getState().setPanelTab('terminal'))

  await expect(page.getByTestId(`terminal-surface-${id}`)).toContainText('printed in the gap')
})

test('a double click on Restart restarts the shell once', async ({ page }) => {
  const id = await openTerminal(page)
  await page.evaluate((tid) => {
    const m = (window as any).__mock
    ;(window as any).__restarts = 0
    const real = m.terminal.restart
    m.terminal.restart = async (...args: unknown[]) => {
      ;(window as any).__restarts++
      await new Promise((r) => setTimeout(r, 300))
      return real(...args)
    }
    m.emitTerminalExit(tid, 1)
  }, id)
  await expect(page.getByTestId(`terminal-restart-${id}`)).toBeVisible()

  await page.getByTestId(`terminal-restart-${id}`).dblclick()

  await expect(page.getByTestId(`terminal-restart-${id}`)).toHaveCount(0)
  expect(await page.evaluate(() => (window as any).__restarts)).toBe(1)
})

test('Usage modal: a donut per window, and hovering shows the reset time', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.getByTestId('project-header-alpha').click()
  await page.evaluate(() => {
    ;(window as any).__mock.usageState = {
      supported: true,
      usage: {
        plan: 'max',
        windows: [
          {
            id: 'session',
            label: '5 hours',
            percent: 8,
            resetsAt: new Date(Date.now() + 7_800_000).toISOString(),
            scope: null,
          },
          {
            id: 'weekly_all',
            label: 'Weekly',
            percent: 93,
            resetsAt: new Date(Date.now() + 3 * 86400_000).toISOString(),
            scope: null,
          },
        ],
        daily: [],
      },
    }
  })

  await page.getByTestId('usage-donut-claude').click()
  await expect(page.getByTestId('usage-plan')).toContainText('max')
  await expect(page.getByTestId('usage-window-session')).toContainText('8%')
  await expect(page.getByTestId('usage-window-weekly_all')).toContainText('93%')

  await page.getByTestId('usage-window-weekly_all').hover()
  await expect(page.getByTestId('usage-tip-weekly_all')).toContainText('reset')
  const tip = page.getByTestId('usage-tip-weekly_all')
  expect(await tip.evaluate((el) => getComputedStyle(el).position)).toBe('fixed')
  const tb = (await tip.boundingBox())!
  expect(tb.y + tb.height).toBeLessThanOrEqual(page.viewportSize()!.height)

  await expect(page.getByTestId('usage-daily')).toHaveCount(0)

  await page.keyboard.press('Escape')
  await expect(page.getByTestId('usage-drop')).toBeHidden()
})

test.describe('in a time zone that is not UTC', () => {
  test.use({ timezoneId: 'Asia/Tokyo' })

  test('A tool that provides daily tokens shows them alongside, and says Today only until that day ends (UTC)', async ({ page }) => {
    await page.clock.install({ time: new Date('2026-08-16T23:50:00Z') })
    await setup(page, { projects: ['/tmp/alpha'] })
    await page.getByTestId('project-header-alpha').click()
    await page.evaluate(() => {
      ;(window as any).__mock.usageState = {
        supported: true,
        usage: {
          plan: 'pro',
          windows: [{ id: 'primary', label: '1 week', percent: 22, resetsAt: null, scope: null }],
          daily: [
            { date: '2026-08-15', tokens: 115640 },
            { date: '2026-08-16', tokens: 9005155 },
          ],
        },
      }
    })
    await page.getByTestId('usage-donut-claude').click()
    await expect(page.getByTestId('usage-daily')).toContainText('Daily tokensToday 9M')
    await page.clock.fastForward('11:00')
    await expect(page.getByTestId('usage-daily')).toContainText('Daily tokens08-16 9M')
  })
})

test('The panel says how many limit resets are left, or links the page that does, for a linked machine too (#3478)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => {
    const w = window as any
    const usage = (limitResets?: object) => ({ supported: true, usage: { plan: 'pro', windows: [{ id: 'weekly_all', label: 'Weekly', percent: 40, resetsAt: null, scope: null }], daily: [], limitResets } })
    w.__mock.usageState = usage()
    w.__mock.toolUsage = { codex: usage({ left: 0, nextExpiresAt: null }), 'box.codex': usage({ left: 2, nextExpiresAt: null }) }
  })
  await link(page, 'Box')
  const line = page.getByTestId('usage-limit-resets')
  const shows = async (donut: string, text: string) => {
    await page.getByTestId(`usage-donut-${donut}`).click()
    await expect(line).toHaveText(text)
  }

  await shows('codex', 'No limit resets left')
  await page.keyboard.press('Escape')
  await shows('box.codex', '2 limit resets left')
  await page.keyboard.press('Escape')
  await shows('claude', 'See limit resets on claude.ai')
  await line.getByRole('link').click()
  expect(await page.evaluate(() => (window as any).__mock.openedUrls)).toEqual(['https://claude.ai/settings/usage'])

  await page.keyboard.press('Escape')
  await page.evaluate(() => void ((window as any).__mock.toolUsage = {}))
  await page.getByTestId('usage-donut-codex').click()
  await expect(page.getByTestId('usage-window-weekly_all')).toBeVisible()
  await expect(line).toHaveCount(0)
})

test('When usage cannot be read, the reason is stated (never left as a blank screen)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.getByTestId('project-header-alpha').click()
  await page.evaluate(() => {
    ;(window as any).__mock.usageState = {
      supported: false,
      reason: 'The installed Claude Code SDK does not support usage queries',
      usage: null,
    }
  })
  await page.getByTestId('usage-donut-claude').click()
  await expect(page.getByTestId('usage-unavailable')).toContainText('does not support usage queries')
})

test('Pressing Enter on /usage opens the usage screen instead of sending it — with an argument it becomes a message', async ({
  page,
}) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task')
  const id = await page.evaluate(() => (window as any).__store.getState().focusedSessionId)

  await page.getByTestId('prompt-input').fill('/usa')
  await expect(page.getByTestId('autocomplete')).toContainText('/usage')
  await expect(page.getByTestId('autocomplete')).toContainText('opens in Centralu')

  const userCount = (sid: string) =>
    ((window as any).__store.getState().chat[sid] ?? []).filter((i: any) => i.kind === 'user').length
  const before = await page.evaluate(userCount, id)

  await page.getByTestId('prompt-input').fill('/usage')
  await page.getByTestId('prompt-input').press('Enter')
  await expect(page.getByTestId('usage-drop')).toBeVisible()
  expect(await page.evaluate(userCount, id)).toBe(before)
  await expect(page.getByTestId('prompt-input')).toHaveValue('')
  await expect(page.getByTestId('usage-drop')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('usage-drop')).toBeHidden()
  await expect(page.getByTestId('prompt-input')).toBeFocused()

  await page.getByTestId('prompt-input').fill('/usage summarize last week')
  await page.getByTestId('prompt-input').press('Enter')
  await expect(page.getByTestId('usage-drop')).toBeHidden()
  await expect.poll(() => page.evaluate(userCount, id)).toBe(before + 1)

  await page.getByTestId('prompt-input').fill('/model')
  await page.getByTestId('prompt-input').press('Enter')
  await expect(page.getByTestId('settings-menu')).toBeVisible()
  expect(await page.evaluate(userCount, id)).toBe(before + 1)
})
