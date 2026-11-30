import { test, expect, type Page } from '@playwright/test'
import { setup, newSession } from './fixtures/control.js'
import { openSessionDialog } from './fixtures/new-session.js'

/**
 * A project the person has not trusted (#1512, #2643): what is off is said where they meet it, with the way to trust it
 * there, and the first worktree offers what a new worktree lacks.
 */

const trustCalls = (page: Page) => page.evaluate(() => (window as any).__mock.trustCalls as { projectId: string; trusted: boolean }[])

/** A session whose project the person then stopped trusting: no session starts in an untrusted one (#2643) */
async function sessionThatLostTrust(page: Page): Promise<void> {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha')
  await page.evaluate(async () => {
    const m = (window as any).__mock
    for (const p of m.projectsList) await m.projects.setTrusted(p.id, false)
  })
}

test("a session of an untrusted project says its sessions can't start, and trusting is one card away", async ({ page }) => {
  await sessionThatLostTrust(page)

  const notice = page.getByTestId('untrusted-notice')
  await expect(notice).toContainText("alpha is not trusted: its sessions can't start")
  // The rest of what is off stands in the hover text, so a narrow panel keeps one line
  await expect(notice.locator('span').first()).toHaveAttribute('title', /its sessions can't start and its apps don't run/)

  // The decision stays the person's: the card with the project's apps opens in place, and Trust is its answer
  const before = (await trustCalls(page)).length
  await page.getByTestId('untrusted-notice-trust').click()
  expect(await trustCalls(page)).toHaveLength(before)
  await page.getByTestId('untrusted-notice-trust-card-yes').click()
  await expect.poll(async () => (await trustCalls(page)).at(-1)).toMatchObject({ trusted: true })
  await expect(notice).toHaveCount(0)
})

test('the notice can be put away', async ({ page }) => {
  await sessionThatLostTrust(page)
  await expect(page.getByTestId('untrusted-notice')).toBeVisible()
  await page.getByTestId('untrusted-notice-dismiss').click()
  await expect(page.getByTestId('untrusted-notice')).toHaveCount(0)
})

test('a trusted project shows no notice', async ({ page }) => {
  await setup(page, { projects: ['/tmp/beta'] })
  await newSession(page, 'beta')
  await expect(page.getByTestId('prompt-input')).toBeVisible()
  await expect(page.getByTestId('untrusted-notice')).toHaveCount(0)
})

test("the project row says its sessions can't start while it is not trusted", async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'], trusted: false })
  await expect(page.getByTestId('trust-ask-alpha')).toContainText("its sessions can't start and its apps don't run")
})

test('a session in an untrusted project is refused before the press, with Trust beside it', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'], trusted: false })
  await openSessionDialog(page, 'alpha')
  await expect(page.getByTestId('session-untrusted')).toContainText(`Project "alpha" is not trusted: its sessions can't start`)
  // Nothing is saved or refused by pressing: Start waits until the project is trusted
  await expect(page.getByTestId('create-session-confirm')).toBeDisabled()
  await page.getByTestId('session-untrusted-trust').click()
  await page.getByTestId('session-untrusted-trust-card-yes').click()
  await expect(page.getByTestId('session-untrusted')).toHaveCount(0)
  await expect(page.getByTestId('create-session-confirm')).toBeEnabled()
})

test('the first worktree offers the install command and the .env files as chips that fill their fields', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => {
    const m = (window as any).__mock
    m.fsState.entries[''] = [{ name: 'pnpm-lock.yaml', path: 'pnpm-lock.yaml', isDir: false, ignored: false }]
    m.gitState.ignored = [
      { path: '.env', bytes: 120 },
      { path: '.env.local', bytes: 80 },
      { path: 'node_modules', bytes: 5000 },
    ]
  })
  await openSessionDialog(page, 'alpha')
  await page.getByTestId('worktree-toggle').locator('input').check()

  const install = page.getByTestId('suggest-install')
  await expect(install).toHaveText('run pnpm install')
  await install.click()
  await expect(page.getByTestId('worktree-setup-command')).toHaveValue('pnpm install')

  const env = page.getByTestId('suggest-env')
  await expect(env).toHaveText('copy .env, .env.local')
  await env.click()
  await expect(page.getByTestId('worktree-copy-files')).toHaveValue('.env, .env.local')
  // Pressed again, it takes them out; node_modules was never offered by it
  await env.click()
  await expect(page.getByTestId('worktree-copy-files')).toHaveValue('')
})

test('once a setup is saved the chips are gone', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => {
    const m = (window as any).__mock
    m.fsState.entries[''] = [{ name: 'pnpm-lock.yaml', path: 'pnpm-lock.yaml', isDir: false, ignored: false }]
    m.gitState.ignored = [{ path: '.env', bytes: 120 }]
  })
  await openSessionDialog(page, 'alpha')
  await page.getByTestId('worktree-toggle').locator('input').check()
  await page.getByTestId('suggest-install').click()
  await page.getByTestId('create-session-confirm').click()
  await expect(page.getByTestId('new-session-dialog')).toBeHidden()

  await openSessionDialog(page, 'alpha')
  await page.getByTestId('worktree-toggle').locator('input').check()
  await expect(page.getByTestId('worktree-setup-summary')).toContainText('setup: pnpm install')
  await expect(page.getByTestId('worktree-first-suggestions')).toHaveCount(0)
})
