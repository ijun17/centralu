import { test, expect, type Page } from '@playwright/test'
import { setup } from './fixtures/control.js'
import { openSessionDialog } from './fixtures/new-session.js'

/**
 * A tool that declares what it cannot keep (docs/plans/acp-adapter.md §7: Cursor through ACP takes no role text, and cannot
 * be kept from a project's own files) stays in the pickers, greyed, with the host's own reason
 * (`launchRefusal`), instead of failing after the person picked it. The mock's Codex plays such a tool here.
 */
const limitCodex = (page: Page) =>
  page.evaluate(() => {
    const m = (window as any).__mock
    m.capabilityLimits.codex = { keepsRepoFilesOut: false, roleText: false }
  })

test('in an untrusted project the tool is shown greyed with the reason, and nothing starts with it', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'], trusted: false })
  await limitCodex(page)
  await openSessionDialog(page, 'alpha')
  await expect(page.getByTestId('tool-option-codex')).toHaveAttribute('title', /runs only in trusted projects/)
  await page.getByTestId('tool-option-codex').click()
  await expect(page.getByTestId('tool-blocked')).toContainText('Codex cannot be kept from reading a project')
  await expect(page.getByTestId('create-session-confirm')).toBeDisabled()
})

test('in a trusted project it starts', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'], trusted: true })
  await limitCodex(page)
  await openSessionDialog(page, 'alpha')
  await page.getByTestId('tool-option-codex').click()
  await expect(page.getByTestId('tool-blocked')).toHaveCount(0)
  await page.getByTestId('create-session-confirm').click()
  await expect(page.getByTestId('new-session-dialog')).toBeHidden()
})

test('a tool that takes no role text cannot be picked for the Assistant, and says why', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await limitCodex(page)
  await page.getByTestId('open-settings').click()
  await page.getByTestId('settings-tab-assistant').click()
  await expect(page.getByTestId('assistant-tool-codex')).toBeDisabled()
  await expect(page.getByTestId('assistant-tool-codex')).toHaveAttribute('title', /cannot run the Assistant/)
  await expect(page.getByTestId('assistant-tool-claude')).toBeEnabled()
})
