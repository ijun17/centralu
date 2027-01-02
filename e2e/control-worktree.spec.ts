import { test, expect } from '@playwright/test'
import { setup, newSession, unstar } from './fixtures/control.js'
import { openSessionDialog } from './fixtures/new-session.js'

test('The worktree defaults to off, and turning it on shows the branch on the session', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'], trusted: true })

  await openSessionDialog(page, 'alpha')
  const toggle = page.getByTestId('worktree-toggle').locator('input')
  await expect(toggle).not.toBeChecked()

  await toggle.check()
  await page.getByTestId('create-session-confirm').click()
  await expect(page.getByTestId('new-session-dialog')).toBeHidden()
  await page.getByTestId('prompt-input').fill('fix it in isolation')
  await page.getByTestId('prompt-input').press('Enter')

  await expect(page.getByTestId('worktree-badge')).toBeVisible()
  await expect(page.getByTestId('worktree-badge')).toContainText('centralu/')
})

test('A session with the worktree off has no badge', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'], trusted: true })
  await newSession(page, 'alpha', 'just do it here')

  await expect(page.getByTestId('worktree-badge')).toHaveCount(0)
})

test('Deleting a worktree session asks first, and deleting unsaved work requires opting in', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'], trusted: true })

  await openSessionDialog(page, 'alpha')
  await page.getByTestId('worktree-toggle').locator('input').check()
  await page.getByTestId('create-session-confirm').click()
  await expect(page.getByTestId('new-session-dialog')).toBeHidden()
  await page.getByTestId('prompt-input').fill('isolated session')
  await page.getByTestId('prompt-input').press('Enter')

  await page.evaluate(() => {
    ;(window as any).__mock.mockWorktreeDirty = true
  })

  await unstar(page, await page.evaluate(() => (window as any).__store.getState().focusedSessionId as string))
  await page.getByTestId('sidebar').getByTestId(/^session-menu-/).first().click()
  await page.getByTestId(/^delete-session-/).click()

  const panel = page.getByTestId('delete-worktree')
  await expect(panel).toBeVisible()
  await expect(page.getByTestId('worktree-lost')).toContainText('2')

  await expect(page.getByTestId('delete-worktree-toggle')).not.toBeChecked()
})

test('Deleting a non-worktree session never mentions worktrees', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'], trusted: true })
  await unstar(page, await newSession(page, 'alpha', 'regular session'))

  await page
    .getByTestId(/^session-menu-/)
    .first()
    .click()
  await page
    .getByTestId(/^delete-session-/)
    .first()
    .click()

  await expect(page.getByTestId('confirm-delete')).toBeVisible()
  await expect(page.getByTestId('delete-worktree')).toHaveCount(0)
})

test('A worktree session the person makes stands on its own; one a session started sits under that session', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'], trusted: true })

  await openSessionDialog(page, 'alpha')
  await page.getByTestId('worktree-toggle').locator('input').check()
  await page.getByTestId('create-session-confirm').click()
  await expect(page.getByTestId('new-session-dialog')).toBeHidden()

  const sidebar = page.getByTestId('sidebar')
  await expect(sidebar.getByText('Worktree manager', { exact: true })).toHaveCount(0)
  await expect(page.locator('session-row[data-nested]')).toHaveCount(0)

  await page.evaluate(() => {
    const m = (window as any).__mock
    const parent = [...m.heldSessions.values()][0]
    m.emit({
      type: 'session_created',
      sessionId: 'child-1',
      session: {
        ...parent,
        id: 'child-1',
        name: 'centralu/write-the-parser-1a2b',
        worktree: { path: '/tmp/wt/child-1', branch: 'centralu/write-the-parser-1a2b' },
        parentSessionId: parent.id,
        askedBy: parent.id,
      },
    })
  })
  await expect(page.locator('session-row[data-nested]')).toHaveCount(1)
  await expect(page.locator('session-row[data-nested]').getByText('centralu/write-the-parser-1a2b')).toBeVisible()

  await page.evaluate(() => {
    const m = (window as any).__mock
    const parent = [...m.heldSessions.values()][0]
    m.emit({
      type: 'session_created',
      sessionId: 'child-2',
      session: { ...parent, id: 'child-2', name: 'review the parser', worktree: null, parentSessionId: null, askedBy: parent.id },
    })
  })
  await expect(page.locator('session-row[data-nested]')).toHaveCount(2)
  await expect(page.locator('session-row[data-nested]').getByText('review the parser')).toBeVisible()
})

test('A new worktree session forks from the project trunk, and the project menu no longer sets it (#733)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'], trusted: true })
  await page.evaluate(() => {
    const st = (window as any).__store.getState()
    return st.setWorktreeTrunk(Object.keys(st.projects)[0], 'develop')
  })

  await page.getByTestId('project-menu-alpha').click()
  await expect(page.getByTestId('project-menu-open-alpha')).toBeVisible()
  await expect(page.locator('[data-testid^="worktree-trunk-"]')).toHaveCount(0)
  await expect(page.getByTestId('project-menu-open-alpha')).not.toContainText(/trunk/i)
  await page.keyboard.press('Escape')
  await openSessionDialog(page, 'alpha')
  await page.getByTestId('worktree-toggle').locator('input').check()
  await expect(page.getByTestId('worktree-base-input')).toHaveValue('develop')
})

test('Naming the worktree branch becomes the session name', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'], trusted: true })

  await openSessionDialog(page, 'alpha')
  await expect(page.getByTestId('worktree-branch-input')).toHaveCount(0)
  await page.getByTestId('worktree-toggle').locator('input').check()
  await page.getByRole('textbox', { name: 'Branch' }).fill('feat/login-fix')
  await page.getByTestId('create-session-confirm').click()
  await expect(page.getByTestId('new-session-dialog')).toBeHidden()

  await expect(page.getByTestId('sidebar').getByText('feat/login-fix')).toBeVisible()
})

test('Turning on the worktree shows where it branches from, and it can be changed before sending', async ({
  page,
}) => {
  await setup(page, { projects: ['/tmp/alpha'], trusted: true })
  await page.evaluate(() => {
    const m = (window as never as { __mock: any }).__mock
    m.gitState.branches = [
      { name: 'main', current: true, remote: false },
      { name: 'release', current: false, remote: false },
    ]
  })

  await openSessionDialog(page, 'alpha')
  await expect(page.getByTestId('worktree-base-input')).toHaveCount(0)
  await page.getByTestId('worktree-toggle').locator('input').check()

  await expect(page.getByTestId('worktree-base-input')).toHaveValue('main')

  await page.getByTestId('worktree-base-input').fill('release')
  await page.getByTestId('create-session-confirm').click()
  await expect(page.getByTestId('new-session-dialog')).toBeHidden()

  await expect
    .poll(async () =>
      page.evaluate(() => (window as never as { __mock: any }).__mock.lastCreateParams?.worktreeBase),
    )
    .toBe('release')
})

test('Worktree proposal: a line stays in the conversation, + lights up, and the dialog comes pre-filled with the name', async ({
  page,
}) => {
  await setup(page, { projects: ['/tmp/alpha'], trusted: true })

  await openSessionDialog(page, 'alpha')
  await page.getByTestId('worktree-toggle').locator('input').check()
  await page.getByTestId('create-session-confirm').click()
  await expect(page.getByTestId('new-session-dialog')).toBeHidden()

  await page.evaluate(() => {
    const m = (window as any).__mock
    const manager = [...m.heldSessions.values()][0]
    ;(window as any).__store.getState().focusSession(manager.id)
    m.emit({
      type: 'tool_call',
      sessionId: manager.id,
      callId: 'c-prop',
      summary: {
        tool: 'mcp__centralu__propose_worktree_session',
        title: 'feat/proposed-work',
        paths: [],
      },
    })
  })

  await expect(page.getByTestId('worktree-proposal')).toContainText('feat/proposed-work')
  await expect(page.locator('[data-worktree-proposal]')).toHaveCount(1)

  await openSessionDialog(page, 'alpha')
  await expect(page.getByTestId('worktree-toggle').locator('input')).toBeChecked()
  await expect(page.getByTestId('worktree-branch-input')).toHaveValue('feat/proposed-work')

  await page.keyboard.press('Escape')
  await expect(page.locator('[data-worktree-proposal]')).toHaveCount(0)
  await openSessionDialog(page, 'alpha')
  await expect(page.getByTestId('worktree-toggle').locator('input')).not.toBeChecked()
})

test('Worktree setup: input fields at first, collapsing into a summary once saved', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'], trusted: true })

  await openSessionDialog(page, 'alpha')
  await page.getByTestId('worktree-toggle').locator('input').check()
  await expect(page.getByTestId('worktree-setup-edit')).toBeVisible()
  await page.getByTestId('worktree-setup-command').fill('pnpm install')
  await page.getByTestId('worktree-copy-files').fill('.env.local, .env')
  await page.getByTestId('create-session-confirm').click()
  await expect(page.getByTestId('new-session-dialog')).toBeHidden()

  const saved = await page.evaluate(() => {
    const m = (window as any).__mock
    return m.projectsList?.[0]?.worktreeSetup ?? [...(m.projectsList ?? [])][0]?.worktreeSetup
  })
  expect(saved).toEqual({ command: 'pnpm install', copyFiles: ['.env.local', '.env'] })

  await openSessionDialog(page, 'alpha')
  await page.getByTestId('worktree-toggle').locator('input').check()
  await expect(page.getByTestId('worktree-setup-summary')).toContainText('setup: pnpm install')
  await expect(page.getByTestId('worktree-setup-summary')).toContainText('copies: .env.local, .env')
  await page.getByTestId('worktree-setup-summary').click()
  await expect(page.getByTestId('worktree-setup-command')).toHaveValue('pnpm install')
})

test('Worktree setup: gitignored candidates are pointed out, and clicking adds or removes them', async ({
  page,
}) => {
  await setup(page, { projects: ['/tmp/alpha'], trusted: true })
  await page.evaluate(() => {
    ;(window as any).__mock.gitState.ignored = [
      { path: 'node_modules/', bytes: 668213248 },
      { path: '.env.local', bytes: 24 },
      { path: 'weird/', bytes: null },
    ]
  })

  await openSessionDialog(page, 'alpha')
  await page.getByTestId('worktree-toggle').locator('input').check()

  await expect(page.getByTestId('ignored-node_modules/')).toContainText('637 MB')
  await expect(page.getByTestId('ignored-weird/')).toBeVisible()

  await page.getByTestId('ignored-.env.local').click()
  await expect(page.getByTestId('worktree-copy-files')).toHaveValue('.env.local')
  await page.getByTestId('ignored-node_modules/').click()
  await expect(page.getByTestId('worktree-copy-files')).toHaveValue('.env.local, node_modules/')
  await page.getByTestId('ignored-.env.local').click()
  await expect(page.getByTestId('worktree-copy-files')).toHaveValue('node_modules/')

  await page.getByTestId('create-session-confirm').click()
  await expect(page.getByTestId('new-session-dialog')).toBeHidden()
  const saved = await page.evaluate(() => (window as any).__mock.projectsList[0].worktreeSetup)
  expect(saved).toEqual({ command: '', copyFiles: ['node_modules/'] })
})

test('Merging a branch shows a merged badge on the sidebar row', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'], trusted: true })

  await openSessionDialog(page, 'alpha')
  await page.getByTestId('worktree-toggle').locator('input').check()
  await page.getByTestId('worktree-branch-input').fill('feat/badge')
  await page.getByTestId('create-session-confirm').click()
  await expect(page.getByTestId('new-session-dialog')).toBeHidden()
  await expect(page.locator('[data-testid^="merged-badge-"]')).toHaveCount(0)

  await page.evaluate(() => {
    const m = (window as any).__mock
    const child = [...m.heldSessions.values()].find((s: any) => s.worktree)
    m.emit({ type: 'worktree_merged', sessionId: child.id })
  })

  await expect(page.locator('[data-testid^="merged-badge-"]')).toHaveCount(1)
  await expect(page.locator('[data-testid^="merged-badge-"]')).toHaveText('merged')
})

test('Opening a PR shows a PR chip, and merging replaces it with the merged badge', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'], trusted: true })

  await openSessionDialog(page, 'alpha')
  await page.getByTestId('worktree-toggle').locator('input').check()
  await page.getByTestId('worktree-branch-input').fill('feat/pr-chip')
  await page.getByTestId('create-session-confirm').click()
  await expect(page.getByTestId('new-session-dialog')).toBeHidden()
  await expect(page.locator('[data-testid^="pr-badge-"]')).toHaveCount(0)

  await page.evaluate(() => {
    const m = (window as any).__mock
    const child = [...m.heldSessions.values()].find((s: any) => s.worktree)
    m.emit({
      type: 'worktree_pr',
      sessionId: child.id,
      pr: { number: 12, state: 'open', url: 'https://github.com/x/y/pull/12' },
    })
  })
  await expect(page.locator('[data-testid^="pr-badge-"]')).toHaveText('#12')

  await page.evaluate(() => {
    const m = (window as any).__mock
    const child = [...m.heldSessions.values()].find((s: any) => s.worktree)
    m.emit({ type: 'worktree_merged', sessionId: child.id })
  })
  await expect(page.locator('[data-testid^="merged-badge-"]')).toHaveCount(1)
  await expect(page.locator('[data-testid^="pr-badge-"]')).toHaveCount(0)
})

test('Two worktree proposals fill in order across two dialog openings', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'], trusted: true })
  await openSessionDialog(page, 'alpha')
  await page.getByTestId('worktree-toggle').locator('input').check()
  await page.getByTestId('create-session-confirm').click()
  await expect(page.getByTestId('new-session-dialog')).toBeHidden()

  await page.evaluate(() => {
    const m = (window as any).__mock
    const manager = [...m.heldSessions.values()][0]
    for (const branch of ['feat/first', 'feat/second']) {
      m.emit({
        type: 'tool_call',
        sessionId: manager.id,
        callId: 'c-' + branch,
        summary: {
          tool: 'mcp__centralu__propose_worktree_session',
          title: branch,
          paths: [],
        },
      })
    }
  })

  await openSessionDialog(page, 'alpha')
  await expect(page.getByTestId('worktree-branch-input')).toHaveValue('feat/first')
  await page.keyboard.press('Escape')
  await openSessionDialog(page, 'alpha')
  await expect(page.getByTestId('worktree-branch-input')).toHaveValue('feat/second')
  await page.keyboard.press('Escape')
  await expect(page.locator('[data-worktree-proposal]')).toHaveCount(0)
})
