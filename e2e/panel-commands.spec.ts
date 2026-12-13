import { expect, test, type Page } from '@playwright/test'
import { setup, newSession, openGrid } from './fixtures/panel.js'

async function commandRuns(page: Page): Promise<{ key: string; running: boolean; history: string }[]> {
  return page.evaluate(() => {
    const m = (window as never as { __mock: any }).__mock
    return [...m.commandRuns.entries()].map(([key, r]: [string, any]) => ({
      key,
      running: r.running,
      history: r.history,
    }))
  })
}

test('the run dialog: register → run streams the log in the row, and finishing leaves the exit code', async ({ page }) => {
  await setup(page)
  await newSession(page, 'alpha', 'claude', 'task')

  await page.getByTestId('run-open').click()
  await page.getByTestId('run-add-input').fill('pnpm test')
  await page.getByTestId('run-add').click()
  await expect(page.getByTestId('run-command-0')).toContainText('pnpm test')

  await page.getByTestId('run-command-0').click()
  expect(await commandRuns(page)).toEqual([])
  await page.getByTestId('run-exec-0').click()

  await expect(page.getByTestId('run-running-0')).toBeVisible()
  await page.evaluate(() => {
    const w = window as never as { __mock: any; __store: any }
    const pid = Object.keys(w.__store.getState().projects)[0]
    w.__mock.emitCommandOutput(pid, 'pnpm test', '3 tests passed\r\n')
  })
  await expect(page.getByTestId('run-log')).toContainText('3 tests passed')

  await page.evaluate(() => {
    const w = window as never as { __mock: any; __store: any }
    const pid = Object.keys(w.__store.getState().projects)[0]
    w.__mock.exitCommand(pid, 'pnpm test', 0)
  })
  await expect(page.getByTestId('run-exit-0')).toContainText('exit 0')

  await page.keyboard.press('Escape')
  await expect(page.getByTestId('run-menu')).toBeHidden()
  await page.getByTestId('run-open').click()
  await page.getByTestId('run-command-0').click()
  await expect(page.getByTestId('run-log')).toContainText('3 tests passed')

  await page.getByTestId('run-exec-0').click()
  await expect(page.getByTestId('run-log')).not.toContainText('3 tests passed')
  await expect(page.getByTestId('run-running-0')).toBeVisible()
})

test('the run dialog: a dev server is stopped with Stop, and its log is kept', async ({ page }) => {
  await setup(page)
  await newSession(page, 'alpha', 'claude', 'task')

  await page.getByTestId('run-open').click()
  await page.getByTestId('run-add-input').fill('pnpm dev')
  await page.getByTestId('run-add').click()
  await page.getByTestId('run-command-0').click()
  await page.getByTestId('run-exec-0').click()
  await page.evaluate(() => {
    const w = window as never as { __mock: any; __store: any }
    const pid = Object.keys(w.__store.getState().projects)[0]
    w.__mock.emitCommandOutput(pid, 'pnpm dev', 'Server listening on 5173\r\n')
  })
  await expect(page.getByTestId('run-log')).toContainText('5173')

  await page.getByTestId('run-stop-0').click()
  await expect(page.getByTestId('run-exit-0')).toBeVisible()
  await expect(page.getByTestId('run-log')).toContainText('5173')
})

async function holdLogReads(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as never as { __mock: any; __logReads: ((e: Error) => void)[] }
    w.__logReads = []
    w.__mock.commands.log = () => new Promise((_resolve, reject) => w.__logReads.push(reject))
  })
}

async function failLogReads(page: Page): Promise<void> {
  await expect.poll(() => page.evaluate(() => (window as never as { __logReads: unknown[] }).__logReads.length)).toBeGreaterThan(0)
  await page.evaluate(() => {
    for (const reject of (window as never as { __logReads: ((e: Error) => void)[] }).__logReads) reject(new Error('timed out'))
  })
}

async function emitDevOutput(page: Page, data: string): Promise<void> {
  await page.evaluate((d: string) => {
    const w = window as never as { __mock: any; __store: any }
    const pid = Object.keys(w.__store.getState().projects)[0]
    w.__mock.emitCommandOutput(pid, 'pnpm dev', d)
  }, data)
}

test('the run dialog: output still shows when the stored log cannot be read, under a line saying so', async ({ page }) => {
  await setup(page)
  await newSession(page, 'alpha', 'claude', 'task')

  await page.getByTestId('run-open').click()
  await page.getByTestId('run-add-input').fill('pnpm dev')
  await page.getByTestId('run-add').click()
  await page.getByTestId('run-command-0').click()
  await holdLogReads(page)
  await page.getByTestId('run-exec-0').click()

  await emitDevOutput(page, 'Server listening on 5173\r\n')
  await failLogReads(page)
  await expect(page.getByTestId('run-log')).toContainText('5173')
  await expect(page.getByTestId('run-log')).toContainText('earlier output could not be read')
  await emitDevOutput(page, 'GET / 200\r\n')
  await expect(page.getByTestId('run-log')).toContainText('GET / 200')
})

test('the terminal panel: a running command\'s output still shows when its stored log cannot be read, under a line saying so', async ({ page }) => {
  await setup(page)
  await newSession(page, 'alpha', 'claude', 'task')

  await page.getByTestId('run-open').click()
  await page.getByTestId('run-add-input').fill('pnpm dev')
  await page.getByTestId('run-add').click()
  await page.getByTestId('run-exec-0').click()
  await expect(page.getByTestId('run-running-0')).toBeVisible()
  await page.keyboard.press('Escape')

  await holdLogReads(page)
  await page.getByTestId('evidence-tab-terminal').click()
  await expect(page.getByTestId('cmd-term-pnpm dev')).toBeVisible()
  await emitDevOutput(page, 'Server listening on 5173\r\n')
  await failLogReads(page)
  await expect(page.getByTestId('cmd-term-pnpm dev')).toContainText('5173')
  await expect(page.getByTestId('cmd-term-pnpm dev')).toContainText('earlier output could not be read')
  await emitDevOutput(page, 'GET / 200\r\n')
  await expect(page.getByTestId('cmd-term-pnpm dev')).toContainText('GET / 200')
})

test('the open button turns white while a command is running', async ({ page }) => {
  await setup(page)
  await newSession(page, 'alpha', 'claude', 'task')

  const open = page.getByTestId('run-open')
  const lit = /(^|\s)text-ink(\s|$)/
  const dim = /(^|\s)text-ink-faint(\s|$)/
  await expect(open).toHaveClass(dim)

  await open.click()
  await page.getByTestId('run-add-input').fill('pnpm dev')
  await page.getByTestId('run-add').click()
  await page.getByTestId('run-exec-0').click()

  await page.keyboard.press('Escape')
  await expect(page.getByTestId('run-menu')).toBeHidden()
  await expect(open).toHaveClass(lit)
  await expect(open).toHaveAttribute('aria-label', /running/)

  await page.evaluate(() => {
    const w = window as never as { __mock: any; __store: any }
    const pid = Object.keys(w.__store.getState().projects)[0]
    w.__mock.exitCommand(pid, 'pnpm dev', 0)
  })
  await expect(open).toHaveClass(dim)
  await expect(open).not.toHaveAttribute('aria-label', /running/)
})

test('the run dialog: a registered command survives closing and reopening the dialog', async ({ page }) => {
  await setup(page)
  await newSession(page, 'alpha', 'claude', 'task')

  await page.getByTestId('run-open').click()
  await page.getByTestId('run-add-input').fill('pnpm lint')
  await page.getByTestId('run-add').click()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('run-menu')).toBeHidden()

  await page.getByTestId('run-open').click()
  await expect(page.getByTestId('run-command-0')).toContainText('pnpm lint')
})

test('the run dialog: removing a command that is not running takes only its row', async ({ page }) => {
  await setup(page)
  await newSession(page, 'alpha', 'claude', 'task')

  await page.getByTestId('run-open').click()
  for (const cmd of ['pnpm test', 'pnpm lint']) {
    await page.getByTestId('run-add-input').fill(cmd)
    await page.getByTestId('run-add').click()
  }
  await expect(page.getByTestId('run-command-1')).toContainText('pnpm lint')

  await page.getByTestId('run-delete-0').click()

  await expect(page.getByTestId('run-command-0')).toContainText('pnpm lint')
  await expect(page.getByTestId('run-command-1')).toBeHidden()
  expect(await commandRuns(page)).toEqual([])
})

async function removeWhileRunning(page: Page): Promise<void> {
  await setup(page)
  await newSession(page, 'alpha', 'claude', 'task')
  await page.getByTestId('run-open').click()
  for (const cmd of ['pnpm dev', 'pnpm lint']) {
    await page.getByTestId('run-add-input').fill(cmd)
    await page.getByTestId('run-add').click()
  }
  await expect(page.getByTestId('run-delete-0')).toHaveAttribute('aria-label', 'Remove pnpm dev')
  await page.getByTestId('run-exec-0').click()
  await expect(page.getByTestId('run-running-0')).toBeVisible()
  await expect(page.getByTestId('run-delete-0')).toHaveAttribute('aria-label', 'Stop and remove pnpm dev')
}

test('the run dialog: removing a running command stops it, and the header light goes out (#2472)', async ({ page }) => {
  await removeWhileRunning(page)
  await page.getByTestId('run-delete-0').click()

  await expect(page.getByTestId('run-command-0')).toContainText('pnpm lint')
  await expect(page.getByTestId('run-command-1')).toBeHidden()
  await expect.poll(() => commandRuns(page)).toEqual([expect.objectContaining({ running: false })])
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('run-open')).not.toHaveAttribute('aria-label', /running/)
})

test('the run dialog: a running command that will not stop stays on the list, saying why (#2472)', async ({ page }) => {
  await removeWhileRunning(page)
  await page.evaluate(() => ((window as never as { __mock: any }).__mock.stopDoesNotEnd = true))
  await page.getByTestId('run-delete-0').click()

  await expect(page.getByTestId('toast')).toContainText('pnpm dev did not stop, so it stays on the list')
  await expect(page.getByTestId('run-command-0')).toContainText('pnpm dev')
  await expect(page.getByTestId('run-running-0')).toBeVisible()
  await expect(page.getByTestId('run-delete-0')).toHaveAttribute('aria-label', 'Stop and remove pnpm dev')
})

test('the run dialog: a command goes to the clicked panel\'s project — not whichever project was viewed last', async ({ page }) => {
  await setup(page)
  await page.evaluate(async () => {
    await (window as never as { __store: any }).__store.getState().addProject('/tmp/beta')
  })
  const alpha = await newSession(page, 'alpha', 'claude', 'alpha task')
  const beta = await newSession(page, 'beta', 'claude', 'beta task')

  await page.getByTestId('run-open').click()
  await page.getByTestId('run-add-input').fill('pnpm build')
  await page.getByTestId('run-add').click()
  await page.keyboard.press('Escape')

  await page.evaluate(
    (id: string) => (window as never as { __store: any }).__store.getState().focusSession(id),
    alpha,
  )
  await openGrid(page, [alpha, beta])
  await expect(page.getByTestId(`grid-panel-${beta}`)).toBeVisible()

  await page.getByTestId(`grid-panel-${beta}`).getByTestId('run-open').click()
  await page.getByTestId('run-exec-0').click()

  await expect.poll(async () => (await commandRuns(page)).length).toBe(1)
  const runs = await commandRuns(page)
  const betaProjectId = await page.evaluate(() => {
    const s = (window as never as { __store: any }).__store.getState()
    return (Object.values(s.projects) as { id: string; path: string }[]).find((p) => p.path === '/tmp/beta')!
      .id
  })
  expect(runs[0]!.key.startsWith(betaProjectId)).toBe(true)
})

test('the run dialog: absent from the Assistant — with no project there is no directory to run in', async ({ page }) => {
  await setup(page)
  await newSession(page, 'alpha', 'claude', 'task')
  await expect(page.getByTestId('run-open')).toBeVisible()
  await expect(page.getByTestId('dot-idle')).toHaveCount(0)

  await page.evaluate(async () => {
    const st = (window as never as { __store: any }).__store.getState()
    await st.openAssistant()
    await st.askAssistant('hello')
  })
  await expect(page.getByTestId('session-name')).toContainText('Assistant')
  await expect(page.getByTestId('session-header-crown')).toBeVisible()
  await expect(page.getByTestId('run-open')).toBeHidden()
})

test('command aliases: the name leads and the command backs it up — in the list, its running row, and the terminal panel (2026-09-06)', async ({ page }) => {
  await setup(page)
  await newSession(page, 'alpha', 'claude', 'task')

  await page.getByTestId('run-open').click()
  await page.getByTestId('run-add-input').fill('pnpm dev')
  await page.getByTestId('run-add-name').fill('Dev server')
  await page.getByTestId('run-add').click()
  await expect(page.getByTestId('run-command-0')).toContainText('Dev server')
  await expect(page.getByTestId('run-command-0')).toContainText('pnpm dev')

  await page.getByTestId('run-exec-0').click()
  await expect(page.getByTestId('run-running-0')).toBeVisible()
  await expect(page.getByTestId('run-command-0')).toContainText('Dev server')
  await expect(page.getByTestId('run-command-0')).toContainText('pnpm dev')
  await page.keyboard.press('Escape')

  await page.getByTestId('evidence-tab-terminal').click()
  await expect(page.getByTestId('cmd-term-pnpm dev')).toContainText('Dev server')
  await expect(page.getByTestId('cmd-term-pnpm dev')).toContainText('pnpm dev')

  await page.getByTestId('run-open').click()
  await page.getByTestId('run-command-0').hover()
  await page.getByTestId('run-rename-0').click()
  await page.getByTestId('run-rename-input-0').fill('Local server')
  await page.getByTestId('run-rename-input-0').press('Enter')
  await expect(page.getByTestId('run-command-0')).toContainText('Local server')
  await expect(page.getByTestId('run-command-0')).toContainText('pnpm dev')
})

test('Renaming a command saves once, and the name it already has saves nothing (#1143)', async ({ page }) => {
  await setup(page)
  await newSession(page, 'alpha', 'claude', 'task')
  await page.getByTestId('run-open').click()
  await page.getByTestId('run-add-input').fill('pnpm dev')
  await page.getByTestId('run-add-name').fill('Dev server')
  await page.getByTestId('run-add').click()
  await expect(page.getByTestId('run-command-0')).toContainText('Dev server')
  await page.evaluate(() => {
    const w = window as any
    const saved = w.__mock.projects.setCommands
    w.__saves = 0
    w.__mock.projects.setCommands = (...args: unknown[]) => {
      w.__saves++
      return saved(...args)
    }
  })
  const saves = () => page.evaluate(() => (window as any).__saves as number)

  await page.getByTestId('run-command-0').hover()
  await page.getByTestId('run-rename-0').click()
  await page.getByTestId('run-rename-input-0').fill('Local server')
  await page.getByTestId('run-rename-input-0').press('Enter')
  await expect(page.getByTestId('run-command-0')).toContainText('Local server')
  await page.waitForTimeout(200)
  expect(await saves()).toBe(1)

  await page.getByTestId('run-command-0').hover()
  await page.getByTestId('run-rename-0').click()
  await page.getByTestId('run-rename-input-0').press('Enter')
  await expect(page.getByTestId('run-rename-input-0')).toHaveCount(0)
  await page.waitForTimeout(200)
  expect(await saves()).toBe(1)

  await page.getByTestId('run-command-0').hover()
  await page.getByTestId('run-rename-0').click()
  await page.getByTestId('run-rename-input-0').fill('Typed then abandoned')
  await page.getByTestId('run-rename-input-0').press('Escape')
  await expect(page.getByTestId('run-rename-input-0')).toHaveCount(0)
  await page.waitForTimeout(200)
  expect(await saves()).toBe(1)
  await expect(page.getByTestId('run-command-0')).toContainText('Local server')
})

test('a running command shows as a terminal in the terminal panel — and goes down for any reason it finishes', async ({ page }) => {
  await setup(page)
  await newSession(page, 'alpha', 'claude', 'task')

  await page.getByTestId('run-open').click()
  await page.getByTestId('run-add-input').fill('pnpm dev')
  await page.getByTestId('run-add').click()
  await page.getByTestId('run-exec-0').click()
  await expect(page.getByTestId('run-running-0')).toBeVisible()
  await page.keyboard.press('Escape')

  await page.getByTestId('evidence-tab-terminal').click()
  await expect(page.getByTestId('cmd-term-pnpm dev')).toBeVisible()
  await expect(page.getByTestId('terminal-tab-running')).toBeVisible()
  await page.evaluate(() => {
    const w = window as never as { __mock: any; __store: any }
    const pid = Object.keys(w.__store.getState().projects)[0]
    w.__mock.emitCommandOutput(pid, 'pnpm dev', 'Server listening on 5173\r\n')
  })
  await expect(page.getByTestId('cmd-term-pnpm dev')).toContainText('5173')

  await page.getByTestId('evidence-close').click()
  await expect(page.getByTestId('evidence-rail').locator('button')).toHaveCount(1)
  await expect(page.getByTestId('evidence-rail-running')).toHaveCount(0)
  await page.getByTestId('evidence-open').click()
  await expect(page.getByTestId('cmd-term-pnpm dev')).toBeVisible()
  await expect(page.getByTestId('terminal-tab-running')).toBeVisible()

  await page.evaluate(() => {
    const w = window as never as { __mock: any; __store: any }
    const pid = Object.keys(w.__store.getState().projects)[0]
    w.__mock.exitCommand(pid, 'pnpm dev', 1)
  })
  await expect(page.getByTestId('cmd-term-pnpm dev')).toBeHidden()
  await expect(page.getByTestId('terminal-tab-running')).toBeHidden()

  await page.getByTestId('run-open').click()
  await page.getByTestId('run-command-0').click()
  await expect(page.getByTestId('run-exit-0')).toContainText('exit 1')
  await expect(page.getByTestId('run-log')).toContainText('5173')
})

test('the × on a command terminal means stop — the resulting exit takes the terminal down and the shell survives', async ({ page }) => {
  await setup(page)
  await newSession(page, 'alpha', 'claude', 'task')

  await page.getByTestId('run-open').click()
  await page.getByTestId('run-add-input').fill('pnpm dev')
  await page.getByTestId('run-add').click()
  await page.getByTestId('run-exec-0').click()
  await page.keyboard.press('Escape')

  await page.getByTestId('evidence-tab-terminal').click()
  await expect(page.getByTestId('cmd-term-pnpm dev')).toBeVisible()
  await page.getByTestId('cmd-term-stop-pnpm dev').click()
  await expect(page.getByTestId('cmd-term-pnpm dev')).toBeHidden()

  const shells = page.getByTestId('terminal-stack').locator('[data-testid^="terminal-mock-term-"]')
  await expect(shells.first()).toBeVisible()
})
