import { test, expect, type Page } from '@playwright/test'
import { setup, newSession } from './fixtures/control.js'
import { openSessionDialog } from './fixtures/new-session.js'

const trustCalls = (page: Page) => page.evaluate(() => (window as any).__mock.trustCalls as { projectId: string; trusted: boolean }[])

const takeTrustBack = (page: Page) =>
  page.evaluate(async () => {
    const m = (window as any).__mock
    for (const p of m.projectsList) await m.projects.setTrusted({ projectId: p.id, trusted: false })
  })

async function sessionThatLostTrust(page: Page): Promise<void> {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha')
  await takeTrustBack(page)
}

test("a session of an untrusted project says its sessions can't start, and trusting is one card away", async ({ page }) => {
  await sessionThatLostTrust(page)

  const notice = page.getByTestId('untrusted-notice')
  await expect(notice).toContainText("alpha is not trusted: its sessions can't start")
  await expect(notice.locator('span').first()).toHaveAttribute('title', /its sessions can't start, its mini apps don't run, and its branch and changes are not read/)

  const before = (await trustCalls(page)).length
  await page.getByTestId('untrusted-notice-trust').click()
  expect(await trustCalls(page)).toHaveLength(before)
  await page.getByTestId('untrusted-notice-trust-card-yes').click()
  await expect.poll(async () => (await trustCalls(page)).at(-1)).toMatchObject({ trusted: true })
  await expect(notice).toHaveCount(0)
})

test('the Changes and History tabs of an untrusted project say what trusting shows, and show it once trusted', async ({ page }) => {
  await sessionThatLostTrust(page)
  await page.evaluate(() => {
    ;(window as any).__mock.gitState.files = [{ path: 'src/a.ts', staged: false, status: 'M' }]
  })
  const line = page.getByTestId('evidence-untrusted')

  await page.getByTestId('evidence-tab-history').click()
  await expect(line).toContainText('Trust this project to see its history')
  await page.getByTestId('evidence-tab-git').click()
  await expect(line).toContainText('Trust this project to see its changes')
  await expect(page.getByTestId('evidence-branch')).toHaveCount(0)

  await page.getByTestId('evidence-trust').click()
  await page.getByTestId('evidence-trust-card-yes').click()
  await expect(page.getByTestId('evidence-file-src/a.ts')).toBeVisible()
  await expect(page.getByTestId('evidence-branch')).toBeVisible()
})

test('Open Git in an untrusted project says what trusting shows, and shows it once trusted', async ({ page }) => {
  await sessionThatLostTrust(page)
  await page.keyboard.press('ControlOrMeta+k')
  await page.getByTestId('palette-input').fill('Open Git')
  await page.keyboard.press('Enter')
  const overlay = page.getByTestId('overlay')
  await expect(overlay).toContainText('Trust this project to see its changes')
  await overlay.getByTestId('evidence-trust').click()
  await page.getByTestId('evidence-trust-card-yes').click()
  await expect(overlay.getByTestId('git-panel')).toBeVisible()
})

test('an open diff goes when trust is taken back', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => {
    const { gitState } = (window as any).__mock
    gitState.files = [{ path: 'src/a.ts', staged: false, status: 'M' }]
    gitState.diffs = { 'src/a.ts': '+a line of the diff' }
  })
  await newSession(page, 'alpha')
  await page.getByTestId('evidence-tab-git').click()
  await page.getByTestId('evidence-file-src/a.ts').click()
  const overlay = page.getByTestId('overlay')
  await expect(overlay).toContainText('a line of the diff')
  await takeTrustBack(page)
  await expect(overlay).toContainText('Trust this project to see its changes')
  await expect(overlay).not.toContainText('a line of the diff')
})

test('an open file tree is read again once the project is trusted', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const lists = (ignored: boolean) =>
    page.evaluate((ignored) => {
      ;(window as any).__mock.fsState.entries[''] = [{ name: 'made.log', path: 'made.log', isDir: false, ignored }]
    }, ignored)
  await lists(false)
  await newSession(page, 'alpha')
  await page.getByTestId('evidence-tab-files').click()
  await page.getByTestId('toggle-ignored').uncheck()
  await takeTrustBack(page)
  await expect(page.getByTestId('untrusted-notice-trust')).toBeVisible()
  await expect(page.getByTestId('file-made.log')).toBeVisible()
  await lists(true)
  await page.getByTestId('untrusted-notice-trust').click()
  await page.getByTestId('untrusted-notice-trust-card-yes').click()
  await expect(page.getByTestId('file-made.log')).toHaveCount(0)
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
  await expect(page.getByTestId('trust-ask-alpha')).toContainText("its sessions can't start, its mini apps don't run, and its branch and changes are not read")
})

test('a session in an untrusted project is refused before the press, with Trust beside it', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'], trusted: false })
  await openSessionDialog(page, 'alpha')
  await expect(page.getByTestId('session-untrusted')).toContainText(`Project "alpha" is not trusted: its sessions can't start`)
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
