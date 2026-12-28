import { expect, test, type Page } from '@playwright/test'
import { projectIdOf } from './fixtures/control.js'
import { screenshots } from './fixtures/screenshots.js'

async function demo(page: Page): Promise<void> {
  await page.goto('/?demo')
  await expect(page.getByTestId('session-name')).toHaveText('Finish the collapsed composer')
}

test('the Search button opens the palette and says its key', async ({ page }) => {
  await demo(page)
  const search = page.getByTestId('search-button')
  await expect(search).toBeVisible()
  await expect(search).toContainText('⌘K')
  await search.click()
  await expect(page.getByTestId('palette-input')).toBeFocused()
  await expect(page.getByTestId('palette-input')).toHaveAttribute('placeholder', /mini apps/)
})

test("a project row carries no +, and its menu holds the one New session", async ({ page }) => {
  await demo(page)
  const actions = page.getByTestId('project-actions-centralu')
  await page.mouse.move(900, 500)
  const away = await actions.boundingBox()
  await page.getByTestId('project-header-centralu').hover()
  expect(await actions.boundingBox()).toEqual(away)
  await expect(page.getByTestId('project-new-session-centralu')).toHaveCount(0)
  await expect(page.getByTestId('project-new-session-landing-site')).toHaveCount(0)
  await expect(page.getByTestId('project-new-session-options-centralu')).toHaveCount(0)

  await page.getByTestId('project-menu-centralu').click()
  const menu = page.getByTestId('project-menu-open-centralu')
  await expect(menu.getByText('New session', { exact: true })).toHaveCount(1)
  await expect(page.getByTestId('new-session-with-centralu')).toHaveCount(0)
})

test("the menu's New session starts a session at once with the project's tool, model and effort, and the caret is in its message box (#543)", async ({ page }) => {
  await demo(page)
  await page.evaluate(() => {
    const s = (window as any).__store
    const p = s.getState().projects
    const id = Object.keys(p).find((k) => p[k].name === 'centralu')!
    s.setState({ projects: { ...p, [id]: { ...p[id], defaultTool: 'codex', defaultModels: { codex: { model: 'gpt-5.6-terra', effort: 'high' } } } } })
  })
  const before = await page.evaluate(() => Object.keys((window as any).__store.getState().sessions).length)

  await newSessionFromMenu(page)

  await expect.poll(() => page.evaluate(() => Object.keys((window as any).__store.getState().sessions).length)).toBe(before + 1)
  await expect(page.getByTestId('new-session-dialog')).toHaveCount(0)
  const made = await page.evaluate(() => {
    const st = (window as any).__store.getState()
    return st.sessions[st.focusedSessionId]
  })
  expect(made).toMatchObject({ tool: 'codex', model: 'gpt-5.6-terra', effort: 'high' })
  await expect(page.getByTestId('prompt-input')).toBeFocused()
  await page.keyboard.type('Fix the login bug')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('msg-user').last()).toContainText('Fix the login bug')
})

async function logOut(page: Page, tools: string[], remembered: string): Promise<void> {
  await page.evaluate(
    ([out, tool]) => {
      const mock = (window as any).__mock
      for (const t of mock.detected) if (out!.includes(t.name)) t.loggedIn = false
      const s = (window as any).__store
      const p = s.getState().projects
      const id = Object.keys(p).find((k) => p[k].name === 'centralu')!
      s.setState({ projects: { ...p, [id]: { ...p[id], defaultTool: tool } } })
    },
    [tools, remembered] as [string[], string],
  )
}

async function newSessionFromMenu(page: Page): Promise<void> {
  await page.getByTestId('project-menu-centralu').click()
  await page.getByTestId('new-session-centralu').click()
}

const sessionCount = (page: Page) => page.evaluate(() => Object.keys((window as any).__store.getState().sessions).length)

test("New session asks before it takes the other tool when the project's is logged out: the dialog marks it (#3388)", async ({ page }) => {
  await demo(page)
  await logOut(page, ['claude'], 'claude')
  const before = await sessionCount(page)

  await newSessionFromMenu(page)

  await expect(page.getByTestId('tool-option-codex')).toHaveAttribute('aria-checked', 'true')
  expect(await sessionCount(page)).toBe(before)
  await page.getByTestId('create-session-confirm').click()
  await expect.poll(() => sessionCount(page)).toBe(before + 1)
  await expect(page.getByTestId('new-session-dialog')).toHaveCount(0)
  const made = await page.evaluate(() => {
    const st = (window as any).__store.getState()
    return st.sessions[st.focusedSessionId]
  })
  expect(made.tool).toBe('codex')
  await expect(page.getByTestId('prompt-input')).toBeFocused()
})

test("New session opens the dialog instead when no tool can run, and the dialog says why (#543)", async ({ page }) => {
  await demo(page)
  await logOut(page, ['claude', 'codex'], 'claude')
  const before = await sessionCount(page)

  await newSessionFromMenu(page)

  await expect(page.getByTestId('new-session-dialog')).toBeVisible()
  await expect(page.getByTestId('tool-blocked')).toContainText('needs a login')
  expect(await sessionCount(page)).toBe(before)
})

test('New session asks once where nobody has picked an agent, and the next project starts on that pick (#3388)', async ({ page }) => {
  await demo(page)
  const loggedIn = (on: boolean) =>
    page.evaluate((yes) => {
      const mock = (window as any).__mock
      mock.detected = mock.detected.map((t: any) => ({ ...t, loggedIn: yes }))
    }, on)
  await page.evaluate(async () => {
    const mock = (window as any).__mock
    mock.lastPicked = null
    for (const p of mock.projectsList) p.defaultTool = null
    await (window as any).__store.getState().refreshProjects()
  })
  await loggedIn(false)
  const before = await sessionCount(page)
  const dialog = page.getByTestId('new-session-dialog')
  const marked = dialog.getByRole('radio', { checked: true })
  const start = page.getByTestId('create-session-confirm')

  await newSessionFromMenu(page)
  await expect(page.getByTestId('no-agent-ready')).toHaveText('No agent is ready on this computer. Pick one to see how to set it up.')
  await expect(marked).toHaveCount(0)
  await expect(start).toBeDisabled()
  await screenshots(page, 'no-agent-ready')
  await page.getByTestId('tool-option-codex').click()
  await expect(page.getByTestId('tool-blocked')).toContainText('needs a login')
  await expect(page.getByTestId('no-agent-ready')).toHaveCount(0)
  await expect(start).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)

  await loggedIn(true)
  await newSessionFromMenu(page)
  await expect(dialog).toBeVisible()
  await expect(marked).toHaveCount(0)
  await expect(page.getByTestId('past-sessions')).toHaveCount(0)
  await expect(page.getByTestId('no-agent-ready')).toHaveCount(0)
  await expect(start).toBeDisabled()
  expect(await sessionCount(page)).toBe(before)
  await screenshots(page, 'no-agent-picked')
  await page.getByTestId('tool-option-codex').click()
  await expect(page.getByTestId('past-sessions')).toBeVisible()
  await screenshots(page, 'agent-picked')
  await start.click()
  await expect(dialog).toHaveCount(0)
  await expect.poll(() => sessionCount(page)).toBe(before + 1)

  await page.getByTestId('project-menu-landing-site').click()
  await page.getByTestId('new-session-landing-site').click()
  await expect.poll(() => sessionCount(page)).toBe(before + 2)
  await expect(dialog).toHaveCount(0)
  expect(
    await page.evaluate(() => {
      const st = (window as any).__store.getState()
      return st.sessions[st.focusedSessionId].tool
    }),
  ).toBe('codex')
})

test('the agent the dialog marked stays marked when another one becomes ready (#3388)', async ({ page }) => {
  await demo(page)
  await logOut(page, ['claude'], 'claude')
  const id = await projectIdOf(page, 'centralu')
  await page.evaluate((projectId) => (window as any).__store.getState().openNewSession(projectId), id)
  await expect(page.getByTestId('tool-option-codex')).toHaveAttribute('aria-checked', 'true')
  await page.evaluate(() => (window as any).__mock.emit({ type: 'tool_setup', tool: 'claude', setup: { state: 'ready', install: 'terminal', signIn: 'terminal' } }))
  await expect(page.getByTestId('tool-option-claude')).not.toHaveClass(/(^| )opacity-50/)
  await expect(page.getByTestId('tool-option-codex')).toHaveAttribute('aria-checked', 'true')
})

test("the palette's New session names the project it starts in and opens its dialog", async ({ page }) => {
  await demo(page)
  await page.getByTestId('search-button').click()
  await page.getByTestId('palette-input').fill('new session')
  const item = page.getByTestId('palette-item-action').filter({ hasText: 'New session' })
  await expect(item).toContainText('in centralu')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('new-session-dialog')).toContainText('centralu')
  await expect(page.getByTestId('create-session-confirm')).toBeFocused()
})

test('the palette lists apps by name, only once something is typed, and opens one', async ({ page }) => {
  await demo(page)
  const pid = await projectIdOf(page, 'centralu')
  await page.evaluate((projectId) => {
    const mock = (window as any).__mock
    mock.setExternalApps([
      ...mock.externalAppList,
      {
        appId: 'ledger',
        projectId,
        dir: '/Users/you/centralu/.centralu/apps/ledger',
        name: 'Ledger',
        version: '0.1.0',
        description: null,
        home: 'home',
        trusted: true,
        status: 'stopped',
        error: null,
        warnings: [],
      },
    ])
  }, pid)
  await expect(page.getByTestId(`app-row-${pid}/ledger`)).toBeVisible()

  await page.getByTestId('search-button').click()
  await expect(page.getByTestId('palette-item-session').first()).toBeVisible()
  await expect(page.getByTestId('palette-item-app')).toHaveCount(0)
  await page.getByTestId('palette-input').fill('ledg')
  await expect(page.getByTestId('palette-item-app')).toHaveText(/Ledger.*centralu/)
  await page.keyboard.press('Enter')
  await expect(page.getByTestId(`pinned-app-${pid}/ledger`)).toBeVisible()
})
