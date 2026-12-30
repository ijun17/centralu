import { test, expect } from '@playwright/test'
import { setup } from './fixtures/control.js'
import { openSessionDialog } from './fixtures/new-session.js'
import { openMock } from './fixtures/mock-page.js'

test('Registering a project shows it in the sidebar', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await expect(page.getByTestId('project-alpha')).toBeVisible()
  await page.getByTestId('project-header-alpha').hover()
  await expect(page.getByTestId('project-tip-alpha')).toContainText('main')
})

test('Canceling the folder picker registers nothing', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => {
    ;(window as any).__mock.nextPickedDirectory = null
  })
  await page.getByTestId('add-project').click()
  await expect(page.getByTestId('toast')).toHaveCount(0)
  const count = await page.evaluate(() => Object.keys((window as any).__store.getState().projects).length)
  expect(count).toBe(1)
})

test('First run: intro screen -> pick a card -> empty assistant conversation (no session yet)', async ({
  page,
}) => {
  await openMock(page)
  await expect(page.getByTestId('intro')).toBeVisible()
  await expect(page.getByTestId('intro-role')).toContainText('Assistant')
  await expect(page.getByTestId('add-project')).toBeVisible()
  await expect(page.getByTestId('assistant-button')).toBeVisible()
  await expect(page.getByTestId('grid-button')).toBeVisible()
  await expect(page.getByTestId('intro')).toContainText('You can change this later')

  await page.getByTestId('intro-card-claude').click()

  await expect(page.getByTestId('assistant-suggestions')).toBeVisible()
  await expect(page.getByTestId('suggest-create-project')).toBeVisible()
  await expect(page.getByTestId('assistant-pick-folder')).toBeVisible()
  const sessionCount = await page.evaluate(() => (window as any).__mock.heldSessions.size)
  expect(sessionCount).toBe(0)
})

test('Clicking a suggested question sends it immediately — only then is the Assistant born (#63 lazy startup)', async ({
  page,
}) => {
  await openMock(page)
  await expect(page.getByTestId('intro')).toBeVisible()
  await page.getByTestId('intro-card-codex').click()
  await expect(page.getByTestId('assistant-suggestions')).toBeVisible()

  await page.getByTestId('suggest-capabilities').click()

  await expect(page.getByTestId('msg-user').first()).toContainText('What can you do as the Assistant?')
  await expect(page.getByTestId('assistant-suggestions')).toHaveCount(0)
  const tool = await page.evaluate(() => {
    const m = (window as any).__mock
    return [...m.heldSessions.values()].find((s: any) => s.projectId === null)?.tool
  })
  expect(tool).toBe('codex')
})

test('A project can be created from the intro screen too — the sidebar appears alongside it (#63)', async ({
  page,
}) => {
  await openMock(page)
  await expect(page.getByTestId('intro')).toBeVisible()

  await page.evaluate(() => {
    ;(window as any).__mock.nextPickedDirectory = '/tmp/alpha'
  })
  await page.getByTestId('add-project').click()

  await expect(page.getByTestId('project-alpha')).toBeVisible()
  await expect(page.getByTestId('intro')).toHaveCount(0)
  await expect(page.getByTestId('assistant-button')).toBeVisible()
})

test('The intro can be skipped — the grid button actually works (#63)', async ({ page }) => {
  await openMock(page)
  await expect(page.getByTestId('intro')).toBeVisible()

  await page.getByTestId('grid-button').click()

  await expect(page.getByTestId('grid')).toBeVisible()
  await expect(page.getByTestId('intro')).toHaveCount(0)

  await page.reload()
  await expect(page.getByTestId('intro')).toHaveCount(0)
})

test('First-run escape hatch: does not force a conversation — picking a folder leads into creating a session', async ({
  page,
}) => {
  await openMock(page)
  await page.getByTestId('intro-card-claude').click()
  await page.evaluate(() => {
    ;(window as any).__mock.nextPickedDirectory = '/tmp/alpha'
  })
  await page.getByTestId('assistant-pick-folder').click()

  await expect(page.getByTestId('new-session-dialog')).toBeVisible()
  await expect(page.getByTestId('create-session-confirm')).toBeDisabled()
  await page.getByTestId('session-untrusted-trust').click()
  await page.getByTestId('session-untrusted-trust-card-yes').click()
  await page.getByTestId('create-session-confirm').click()
  await expect(page.getByTestId('prompt-input')).toBeVisible()
})

test('Intro screen: the card doubles as the tool-detection display — "not installed" and "not logged in" get different remedies', async ({
  page,
}) => {
  await openMock(page)
  await page.evaluate(() => {
    const m = (window as any).__mock
    const as = (name: string, s: object) => ({ ...m.detected.find((t: any) => t.name === name), ...s })
    const list = [
      as('claude', { installed: false, loggedIn: false, detail: 'Claude Code is not installed. Run in a terminal:\nnpm i -g @anthropic-ai/claude-code' }),
      as('codex', { installed: true, loggedIn: false, detail: 'codex-cli 0.147' }),
    ]
    m.agents.detect = async () => list
  })
  await page.getByTestId('redetect').click()
  await expect(page.getByTestId('intro-card-claude-setup')).toHaveText('Claude Code is not installed. Run in a terminal: npm i -g @anthropic-ai/claude-code')
  await expect(page.getByTestId('intro-card-claude')).toHaveJSProperty('tagName', 'DIV')
  await expect(page.getByTestId('intro-card-codex')).toContainText('codex login')
  await expect(page.getByTestId('intro-card-codex')).not.toContainText('npm i -g')
  await expect(page.getByTestId('intro-blocked')).toBeVisible()
})

test('Intro screen: does not block when only one tool is ready — proceed through that card (#11)', async ({
  page,
}) => {
  await openMock(page)
  await page.evaluate(() => {
    const m = (window as any).__mock
    const as = (name: string, s: object) => ({ ...m.detected.find((t: any) => t.name === name), ...s })
    const list = [
      as('claude', { installed: true, loggedIn: false, detail: '2.1.223 · login required' }),
      as('codex', { installed: true, loggedIn: true, detail: 'codex-cli 0.147' }),
    ]
    m.agents.detect = async () => list
  })
  await page.getByTestId('redetect').click()
  await expect(page.getByTestId('intro-card-claude')).toContainText('claude auth login')
  await expect(page.getByTestId('intro-card-claude')).not.toContainText('npm i -g')
  await expect(page.getByTestId('intro-card-claude')).toHaveJSProperty('tagName', 'DIV')
  await expect(page.getByTestId('intro-blocked')).toHaveCount(0)
  await page.getByTestId('intro-card-codex').click()
  await expect(page.getByTestId('assistant-suggestions')).toBeVisible()
})

test('When a tool cannot be used, the reason is shown (M2.5: the start button used to do nothing)', async ({
  page,
}) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => {
    const m = (window as any).__mock
    const as = (name: string, s: object) => ({ ...m.detected.find((t: any) => t.name === name), ...s })
    const list = [
      as('claude', { installed: false, loggedIn: false, detail: 'claude CLI not found' }),
      as('codex', { installed: true, loggedIn: true, detail: 'codex 0.147' }),
    ]
    m.agents.detect = async () => list
  })
  await openSessionDialog(page, 'alpha')
  await expect(page.getByTestId('create-session-confirm')).toBeEnabled()
  await expect(page.getByTestId('tool-blocked')).toHaveCount(0)

  await page.getByTestId('tool-option-claude').click()
  await expect(page.getByTestId('tool-blocked')).toHaveText('claude CLI not found')
  await expect(page.getByTestId('create-session-confirm')).toBeDisabled()
  await page.getByTestId('tool-option-codex').click()
  await expect(page.getByTestId('create-session-confirm')).toBeEnabled()
})

test('An unauthenticated tool is described differently from an uninstalled one (#11)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => {
    const m = (window as any).__mock
    const as = (name: string, s: object) => ({ ...m.detected.find((t: any) => t.name === name), ...s })
    const list = [
      as('claude', { installed: true, loggedIn: false, detail: 'claude 2.1.223 · login required' }),
      as('codex', { installed: false, loggedIn: false, detail: 'codex CLI not found' }),
    ]
    m.agents.detect = async () => list
  })
  await openSessionDialog(page, 'alpha')
  await expect(page.getByTestId('tool-blocked')).toContainText('needs a login')
  await expect(page.getByTestId('tool-blocked')).toContainText('claude auth login')
  await expect(page.getByTestId('create-session-confirm')).toBeDisabled()
})
