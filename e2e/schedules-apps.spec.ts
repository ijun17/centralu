import { expect, test, type Page } from '@playwright/test'
import { newSession, setup } from './fixtures/project-screen.js'

test.use({ timezoneId: 'UTC' })

type Tool = { name: string; title: string | null; description: string | null }
const tool = (name: string, title: string | null = null): Tool => ({ name, title, description: null })
const reads = (page: Page) => page.evaluate(() => [...(window as any).__mock.appToolReads] as string[])
const all = (page: Page) => page.evaluate(() => [...(window as any).__mock.mockSchedules.kept.values()] as { id: string; text: string; every?: string; to: object }[])
const seed = (page: Page, spec: object): Promise<string> => page.evaluate((s) => (window as any).__mock.mockSchedules.seed(s) as string, spec)
const tools = (page: Page) => page.getByTestId('schedule-tool').locator('option')

async function withApps(page: Page, apps: Record<string, Tool[]>, over: object = {}): Promise<string> {
  await setup(page, ['/tmp/alpha'])
  const project = await page.evaluate(() => Object.keys((window as any).__store.getState().projects)[0]!)
  await page.evaluate(
    ([projectId, listed, more]) => {
      const m = (window as any).__mock
      m.setExternalApps(
        Object.keys(listed).map((appId) => ({ appId, projectId, dir: `/tmp/alpha/.centralu/apps/${appId}`, name: `The ${appId}`, version: '0.1.0', description: null, home: null, trusted: true, status: 'stopped', error: null, warnings: [], ...more })),
      )
      for (const [appId, list] of Object.entries(listed)) m.appTools.set(`${projectId}/${appId}`, list)
    },
    [project, apps, over] as const,
  )
  await expect.poll(() => page.evaluate(() => (window as any).__store.getState().externalApps.length)).toBe(Object.keys(apps).length)
  return project
}

async function newForm(page: Page) {
  await page.getByTestId('clock').click()
  await page.getByTestId('schedule-new').click()
  await page.getByTestId('schedule-to-miniapp').click()
}

async function edit(page: Page, id: string) {
  await page.getByTestId('clock').click()
  await page.getByTestId(`schedule-${id}`).click()
  await page.getByTestId(`schedule-edit-${id}`).click()
}

test("a mini app's tool is scheduled, and its tools are read only once a mini app is picked", async ({ page }) => {
  const project = await withApps(page, { board: [tool('sweep', 'Sweep the board'), tool('count')], notes: [] })
  await newForm(page)
  await expect(page.getByTestId('schedule-text')).toHaveCount(0)
  await expect(page.getByTestId('schedule-tool')).toHaveCount(0)
  await expect(page.getByTestId('schedule-save')).toBeDisabled()
  expect(await reads(page)).toEqual([])
  await page.getByTestId('schedule-target').selectOption({ label: 'The board' })
  await expect(tools(page)).toHaveText(['Choose a tool', 'Sweep the board', 'count'])
  expect(await reads(page)).toEqual(['board'])
  await expect(page.getByTestId('schedule-save')).toBeDisabled()
  await page.getByTestId('schedule-tool').selectOption('sweep')
  await expect(tools(page)).toHaveText(['Sweep the board', 'count'])
  await page.getByTestId('schedule-save').click()
  await expect(page.getByTestId('schedules-list')).toContainText('The board: Sweep the board')
  expect(await all(page)).toMatchObject([{ text: 'The board: Sweep the board', every: '0 9 * * *', to: { kind: 'miniapp', projectId: project, appId: 'board', tool: 'sweep' } }])
})

test('the list of tools says that it is read, why it could not be, and when there is none', async ({ page }) => {
  await withApps(page, { board: [], notes: [] })
  await page.evaluate(() => {
    const w = window as any
    w.__answers = []
    w.__mock.miniapps.tools = () => new Promise((done, fail) => w.__answers.push({ done, fail }))
  })
  await newForm(page)
  await page.getByTestId('schedule-target').selectOption({ label: 'The board' })
  await expect(tools(page)).toHaveText(['Reading the tools…'])
  await page.evaluate(() => (window as any).__answers[0].fail(new Error('The mini app did not start.')))
  await expect(page.getByTestId('schedule-tools-trouble')).toContainText('The mini app did not start.')
  await page.getByTestId('schedule-tools-trouble-retry').focus()
  await page.keyboard.press('Enter')
  await page.evaluate(() => (window as any).__answers[1].done({ tools: [] }))
  await expect(page.getByTestId('schedule-tools-empty')).toHaveText('The board has no tool you can schedule here')
  await expect(tools(page)).toHaveText(['None'])
  await expect(page.getByTestId('schedule-tools-trouble')).toHaveCount(0)
  expect(await page.getByTestId('schedule-form').evaluate((el) => el.contains(document.activeElement))).toBe(true)
  await expect(page.getByTestId('schedule-save')).toBeDisabled()
})

test('a picked tool stays in sight when the form is shown again and its tools cannot be read, or no longer hold it', async ({ page }) => {
  await withApps(page, { board: [tool('sweep', 'Sweep the board'), tool('count')] })
  await newForm(page)
  await page.getByTestId('schedule-target').selectOption({ label: 'The board' })
  await page.getByTestId('schedule-tool').selectOption('sweep')
  await page.evaluate(() => {
    const w = window as any
    w.__answers = []
    w.__mock.miniapps.tools = () => new Promise((done, fail) => w.__answers.push({ done, fail }))
  })
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('schedule-form')).toHaveCount(0)
  await page.getByTestId('clock').click()
  await expect(page.getByTestId('schedule-tool').locator('option:checked')).toHaveText('Sweep the board')
  await page.evaluate(() => (window as any).__answers[0].fail(new Error('The mini app did not start.')))
  await expect(page.getByTestId('schedule-tools-trouble')).toBeVisible()
  await expect(tools(page)).toHaveText(['Sweep the board'])
  await page.getByTestId('schedule-tools-trouble-retry').click()
  await page.evaluate(() => (window as any).__answers[1].done({ tools: [{ name: 'count', title: null, description: null }] }))
  await expect(tools(page)).toHaveText(['Sweep the board', 'count'])
  await expect(page.getByTestId('schedule-tool').locator('option:checked')).toHaveText('Sweep the board')
})

test('tools that arrive late do not fill the mini app picked since', async ({ page }) => {
  await withApps(page, { board: [], notes: [] })
  await page.evaluate(() => {
    const w = window as any
    w.__answers = {}
    w.__mock.miniapps.tools = ({ appId }: { appId: string }) => new Promise((done) => (w.__answers[appId] = done))
  })
  const answer = (appId: string, list: Tool[]) => page.evaluate(([a, l]) => (window as any).__answers[a]({ tools: l }), [appId, list] as const)
  await newForm(page)
  await page.getByTestId('schedule-target').selectOption({ label: 'The board' })
  await expect(tools(page)).toHaveText(['Reading the tools…'])
  await page.getByTestId('schedule-target').selectOption({ label: 'The notes' })
  await answer('notes', [tool('tidy', 'Tidy the notes')])
  await expect(tools(page)).toHaveText(['Choose a tool', 'Tidy the notes'])
  await answer('board', [tool('sweep')])
  await page.getByTestId('schedule-tool').selectOption('tidy')
  await expect(tools(page)).toHaveText(['Tidy the notes'])
})

test('an edit shows the tool it has, reads nothing until asked, and leaves it alone when only the time changes', async ({ page }) => {
  const project = await withApps(page, { board: [tool('sweep', 'Sweep the board')] })
  const to = { kind: 'miniapp', sessionId: null, projectId: project, name: 'The board', appId: 'board', tool: 'for_agents', input: 'kept' }
  const id = await seed(page, { text: 'The board: Look at it', to })
  await edit(page, id)
  await expect(page.getByTestId('schedule-target')).toBeFocused()
  await expect(page.getByTestId('schedule-target').locator('option:checked')).toHaveText('The board')
  await expect(tools(page)).toHaveText(['Look at it'])
  await page.getByTestId('schedule-time').fill('07:30')
  await page.getByTestId('schedule-save').click()
  await expect.poll(() => all(page)).toMatchObject([{ text: 'The board: Look at it', every: '30 7 * * *', to }])
  expect(await reads(page)).toEqual([])

  await page.getByTestId(`schedule-${id}`).click()
  await page.getByTestId(`schedule-edit-${id}`).click()
  await page.getByTestId('schedule-tool-change').press('Enter')
  await expect(page.getByTestId('schedule-tool')).toBeFocused()
  await expect(page.getByTestId('schedule-tool-change')).toHaveCount(0)
  await expect(tools(page)).toHaveText(['Look at it', 'Sweep the board'])
  expect(await reads(page)).toEqual(['board'])
  await page.getByTestId('schedule-tool').selectOption('sweep')
  await expect(tools(page)).toHaveText(['Look at it', 'Sweep the board'])
  await page.getByTestId('schedule-tool').selectOption('for_agents')
  await page.getByTestId('schedule-tool').selectOption('sweep')
  await page.getByTestId('schedule-save').click()
  await expect.poll(() => all(page)).toMatchObject([{ text: 'The board: Sweep the board', to: { kind: 'miniapp', appId: 'board', tool: 'sweep' } }])
})

test("a mini app's schedule given to a session starts with no words, and a change of mind leaves the tool as it was", async ({ page }) => {
  const project = await withApps(page, { board: [tool('sweep', 'Sweep the board')] })
  await newSession(page, 'alpha')
  const id = await seed(page, { text: 'The board: Sweep the board', to: { kind: 'miniapp', sessionId: null, projectId: project, name: 'The board', appId: 'board', tool: 'sweep' } })
  await edit(page, id)
  await page.getByTestId('schedule-to-session').click()
  await expect(page.getByTestId('schedule-text')).toHaveValue('')
  await expect(page.getByTestId('schedule-save')).toBeDisabled()
  await page.getByTestId('schedule-to-miniapp').click()
  await expect(page.getByTestId('schedule-text')).toHaveCount(0)
  await expect(tools(page)).toHaveText(['Sweep the board'])
  expect(await reads(page)).toEqual([])
  await page.getByTestId('schedule-to-session').click()
  await page.getByTestId('schedule-text').fill('Look at the board')
  await page.getByTestId('schedule-save').click()
  await expect.poll(() => all(page)).toMatchObject([{ text: 'Look at the board', to: { kind: 'session' } }])
})

test('a mini app whose manifest broke keeps its name in the form, and the tool it had can be picked again', async ({ page }) => {
  const project = await withApps(page, { notes: [], board: [] })
  await page.evaluate(() => {
    const m = (window as any).__mock
    m.setExternalApps(m.externalAppList.map((a: { appId: string }) => (a.appId === 'board' ? { ...a, name: null, status: 'invalid' } : a)))
  })
  const id = await seed(page, { text: 'The board: Look at it', to: { kind: 'miniapp', sessionId: null, projectId: project, name: 'The board', appId: 'board', tool: 'look' } })
  await edit(page, id)
  await expect(page.getByTestId('schedule-target').locator('option')).toHaveText(['The board', 'The notes'])
  await page.getByTestId('schedule-target').selectOption({ label: 'The notes' })
  await expect(tools(page)).toHaveText(['None'])
  await page.getByTestId('schedule-target').selectOption({ label: 'The board' })
  await expect(tools(page)).toHaveText(['Choose a tool', 'Look at it'])
})

test('a mini app that is gone or cannot run keeps its name in the row and the form, and is not offered', async ({ page }) => {
  const project = await withApps(page, { board: [tool('sweep')] }, { status: 'failed', error: 'It did not start.' })
  const id = await seed(page, { text: 'The wiki: Tidy', to: { kind: 'miniapp', sessionId: null, projectId: project, name: 'The wiki', appId: 'wiki', tool: 'tidy' } })
  await page.getByTestId('clock').click()
  await expect(page.getByTestId(`schedule-${id}`)).toContainText('The wiki in alpha')
  await page.getByTestId(`schedule-${id}`).click()
  await page.getByTestId(`schedule-edit-${id}`).click()
  await expect(page.getByTestId('schedule-target').locator('option')).toHaveText(['The wiki'])
  await expect(tools(page)).toHaveText(['Tidy'])
  await expect(page.getByTestId('schedule-save')).toBeEnabled()
})

test('a mini app that fails while its tools are read stays picked, with the reason', async ({ page }) => {
  await withApps(page, { board: [], notes: [] })
  await page.evaluate(() => {
    const m = (window as any).__mock
    m.miniapps.tools = async () => {
      m.setExternalApps(m.externalAppList.map((a: { appId: string }) => (a.appId === 'board' ? { ...a, status: 'failed', error: 'It did not start.' } : a)))
      throw new Error('The mini app did not start.')
    }
  })
  await newForm(page)
  await page.getByTestId('schedule-target').selectOption({ label: 'The board' })
  await expect(page.getByTestId('schedule-tools-trouble')).toContainText('The mini app did not start.')
  await expect.poll(() => page.evaluate(() => (window as any).__store.getState().externalApps.find((a: { appId: string }) => a.appId === 'board').status)).toBe('failed')
  await expect(page.getByTestId('schedule-target').locator('option:checked')).toHaveText('The board')
  await expect(page.getByTestId('schedule-tools-trouble')).toBeVisible()
  await page.getByTestId('schedule-target').selectOption({ label: 'The notes' })
  await expect(page.getByTestId('schedule-target').locator('option')).toHaveText(['The notes'])
})

test('a tool looked at here goes with its own mini app, also when the schedule was given another elsewhere', async ({ page }) => {
  const project = await withApps(page, { board: [tool('sweep')], notes: [tool('tidy')] })
  const to = { kind: 'miniapp', sessionId: null, projectId: project, name: 'The board', appId: 'board', tool: 'sweep' }
  const id = await seed(page, { text: 'The board: sweep', to })
  await edit(page, id)
  await page.getByTestId('schedule-tool-change').click()
  await expect(page.getByTestId('schedule-tool-change')).toHaveCount(0)
  await seed(page, { id, text: 'The notes: tidy', every: '30 18 * * *', to: { ...to, name: 'The notes', appId: 'notes', tool: 'tidy' } })
  await expect(page.getByTestId('schedule-time')).toHaveValue('18:30')
  await page.getByTestId('schedule-save').click()
  await expect.poll(() => all(page)).toMatchObject([{ text: 'The board: sweep', every: '30 18 * * *', to: { appId: 'board', tool: 'sweep' } }])
  expect(await reads(page)).toEqual(['board'])
})

test('while a call runs, only Run now waits for it', async ({ page }) => {
  const project = await withApps(page, { board: [tool('sweep')] })
  const run = { at: Date.now() - 60_000, result: 'sent', sessionId: null, mailId: null }
  const id = await seed(page, { text: 'The board: sweep', to: { kind: 'miniapp', sessionId: null, projectId: project, name: 'The board', appId: 'board', tool: 'sweep' }, runs: [run, { ...run, at: run.at - 60_000, runId: 'run_1' }] })
  await page.evaluate(() => {
    const m = (window as any).__mock
    const act = m.schedules.act
    m.schedules.act = (p: { act: string }) => (p.act === 'run' ? new Promise(() => {}) : act(p))
  })
  await page.getByTestId('clock').click()
  await page.getByTestId(`schedule-${id}`).click()
  const details = page.getByTestId(`schedule-details-${id}`)
  await expect(details.getByRole('listitem')).toHaveText([/Started$/, /Ran$/])
  await page.getByTestId(`schedule-run-${id}`).press('Enter')
  await expect(page.getByTestId(`schedule-run-${id}`)).toHaveAttribute('aria-disabled', 'true')
  await page.getByTestId(`schedule-pause-${id}`).click()
  await expect(page.getByTestId(`schedule-${id}`)).toContainText('Paused')
  await page.getByTestId(`schedule-delete-${id}`).click()
  await page.getByTestId(`schedule-confirm-${id}-yes`).click()
  await expect(page.getByTestId('schedules-empty')).toBeVisible()
})
