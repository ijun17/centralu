import { expect, test, type Page } from '@playwright/test'
import { openMock } from './fixtures/mock-page.js'

/**
 * Sharing (M4 E) — real UI on a mock platform. Secret fields, an older host's imported app not turned on,
 * reverting to a previous version.
 *
 * Discovery on the mock is `__mock.setExternalApps` (it changes the list and broadcasts
 * `external_apps_changed` the way the host would). Anything that reaches the host (a secret that
 * was entered, reverting) is checked against what the mock recorded. The core of the verdict
 * (whether the value leaks, the snapshot logic) is covered with a real app by agent-host's tests.
 * Here what is checked is what a person sees and clicks.
 */

type AppInfo = {
  appId: string
  projectId: string | null
  dir: string
  name: string | null
  version: string | null
  description: string | null
  home: string | null
  trusted: boolean
  status: string
  error: string | null
  warnings: string[]
  secrets?: { name: string; set: boolean }[]
  secretsUnreadable?: { movedTo: string | null; at: number; reason?: string }
  imported?: { source: string; at: number; confirmedAt: number | null }
}

function app(appId: string, projectId: string | null, over: Partial<AppInfo> = {}): AppInfo {
  return {
    appId,
    projectId,
    dir: projectId ? `/tmp/${projectId}/.centralu/apps/${appId}` : `/mock/data/apps/${appId}`,
    name: `App ${appId}`,
    version: '0.1.0',
    description: null,
    home: 'home',
    trusted: true,
    status: 'stopped',
    error: null,
    warnings: [],
    ...over,
  }
}

async function setApps(page: Page, list: AppInfo[]) {
  await page.evaluate((l) => (window as any).__mock.setExternalApps(l), list)
}

const secretWrites = (page: Page) =>
  page.evaluate(() => (window as any).__mock.secretWrites as { appId: string; projectId: string | null; name: string; value: string | null }[])

/** Every character left on screen — the DOM plus the value of input fields, which attributes alone would not show */
const everythingOnScreen = (page: Page) =>
  page.evaluate(() => document.documentElement.outerHTML + [...document.querySelectorAll('input, textarea')].map((i) => (i as HTMLInputElement).value).join('\n'))

test.describe('secret fields (E)', () => {
  const VALUE = 'sk-live-e2e-0123456789'

  test('a missing secret is counted in the pinned view\'s header, and entering it in the panel makes it "Set" — the entered value never stays anywhere on screen', async ({ page }) => {
    await openMock(page)
    await setApps(page, [
      app('keys', null, { name: 'Keys', secrets: [{ name: 'API_KEY', set: false }, { name: 'OTHER_TOKEN', set: true }] }),
      app('plain', null, { name: 'Plain' }),
    ])
    // An app that declares no secrets gets no button
    await page.getByTestId('app-row-_user/plain').click()
    await expect(page.getByTestId('pinned-app-_user/plain').getByTestId('pinned-title')).toHaveText('Plain')
    await expect(page.getByTestId('pinned-app-_user/plain').getByTestId('pinned-secrets-toggle')).toHaveCount(0)

    await page.getByTestId('app-row-_user/keys').click()
    const pinned = page.getByTestId('pinned-app-_user/keys')
    const toggle = pinned.getByTestId('pinned-secrets-toggle')
    await expect(toggle).toHaveText('Secrets · 1 missing')
    await toggle.click()
    const panel = pinned.getByTestId('secrets-panel')
    const apiKey = panel.getByTestId('secret-API_KEY')
    await expect(apiKey.getByTestId('secret-state')).toHaveText('Missing')
    await expect(panel.getByTestId('secret-OTHER_TOKEN').getByTestId('secret-state')).toHaveText('Set')
    // A secret that is already set does not permanently show a field masking its value — Replace has to be clicked to open an empty field
    await expect(panel.getByTestId('secret-OTHER_TOKEN').getByTestId('secret-input')).toHaveCount(0)

    // The field is a password field — the characters stay hidden while being entered too
    await expect(apiKey.getByTestId('secret-input')).toHaveAttribute('type', 'password')
    await expect(apiKey.getByTestId('secret-save')).toBeDisabled()
    await apiKey.getByTestId('secret-input').fill(VALUE)
    await apiKey.getByTestId('secret-save').click()

    await expect(apiKey.getByTestId('secret-state')).toHaveText('Set')
    await expect(toggle).toHaveText('Secrets')
    expect(await secretWrites(page)).toEqual([{ appId: 'keys', projectId: null, name: 'API_KEY', value: VALUE }])
    // The sent value is forgotten — it stays neither in the DOM nor in the input field
    expect(await everythingOnScreen(page)).not.toContain(VALUE)

    // Replace is an empty field waiting for a new value (it never shows the old one)
    await apiKey.getByTestId('secret-replace').click()
    await expect(apiKey.getByTestId('secret-input')).toHaveValue('')
    await apiKey.getByTestId('secret-input').fill('sk-live-e2e-replaced')
    await apiKey.getByTestId('secret-save').click()
    await expect(apiKey.getByTestId('secret-input')).toHaveCount(0)
    // Clear
    await apiKey.getByTestId('secret-clear').click()
    await expect(apiKey.getByTestId('secret-state')).toHaveText('Missing')
    await expect(toggle).toHaveText('Secrets · 1 missing')
    expect((await secretWrites(page)).map((w) => w.value)).toEqual([VALUE, 'sk-live-e2e-replaced', null])
    expect(await everythingOnScreen(page)).not.toContain('sk-live-e2e-replaced')
  })

  test('the app row in settings also counts missing secrets, and expanding it shows the same fields — a host refusal is shown verbatim', async ({ page }) => {
    await openMock(page)
    await setApps(page, [app('keys', null, { name: 'Keys', secrets: [{ name: 'API_KEY', set: false }] })])
    await page.getByTestId('open-settings').click()
    await page.getByTestId('settings-tab-apps').click()
    const row = page.getByTestId('external-app-_user/keys')
    const toggle = row.getByTestId('external-app-secrets-toggle')
    await expect(toggle).toHaveText('Secrets · 1 of 1 missing')
    await toggle.click()
    const slot = row.getByTestId('secret-API_KEY')
    // The mock refuses a name whose declaration is gone, the way the host would — as when the name is dropped from the manifest in the meantime
    await page.evaluate(() => {
      const m = (window as any).__mock
      m.externalAppList[0].secrets = []
    })
    await slot.getByTestId('secret-input').fill(VALUE)
    await slot.getByTestId('secret-save').click()
    await expect(slot.getByTestId('secret-error')).toHaveText('This app does not declare a secret named API_KEY')
    expect(await secretWrites(page)).toEqual([])
    // Restoring the name lets it be entered
    await page.evaluate(() => {
      const m = (window as any).__mock
      m.externalAppList[0].secrets = [{ name: 'API_KEY', set: false }]
    })
    await slot.getByTestId('secret-save').click()
    await expect(toggle).toHaveText('Secrets · 1 set')
    expect(await everythingOnScreen(page)).not.toContain(VALUE)
  })

  // #944: the saved secrets file cannot be read, and the panel says which file and why, with Save held and saying why
  test('a saved secrets file that cannot be read is named in the panel with the reason, and Save stays off saying why', async ({ page }) => {
    await openMock(page)
    const reason = 'Centralu may not read it (EACCES)'
    await setApps(page, [app('keys', null, { name: 'Keys', secrets: [{ name: 'API_KEY', set: false }], secretsUnreadable: { movedTo: null, at: 1, reason } })])
    const pinned = page.getByTestId('pinned-app-_user/keys')
    await page.getByTestId('app-row-_user/keys').click()
    await pinned.getByTestId('pinned-secrets-toggle').click()
    const panel = pinned.getByTestId('secrets-panel')
    await expect(panel.getByTestId('secrets-unreadable')).toHaveText(
      `The saved secrets file (app-secrets.json in Centralu’s data folder) cannot be read: ${reason}. Nothing can be saved until it is fixed or removed.`,
    )
    const slot = panel.getByTestId('secret-API_KEY')
    await slot.getByTestId('secret-input').fill(VALUE)
    await expect(slot.getByTestId('secret-save')).toBeDisabled()
    await expect(slot.getByTestId('secret-save')).toHaveAttribute('title', `The saved secrets file cannot be read: ${reason}. Nothing is saved until it is fixed or removed`)
    expect(await secretWrites(page)).toEqual([])
  })
})

test.describe('an app an earlier build imported (E-3)', () => {
  test("an older host's app not turned on yet shows its status and the host's reason, with no way to review it here", async ({ page }) => {
    await openMock(page)
    const reason = 'This app was imported and is not enabled yet. Review what it runs, then enable it'
    await setApps(page, [
      app('notes', null, { name: 'Notes', status: 'unconfirmed', error: reason, imported: { source: '/tmp/notes.zip', at: 1, confirmedAt: null } } as Partial<AppInfo>),
    ])
    await page.getByTestId('app-row-_user/notes').click()
    const blocked = page.getByTestId('pinned-app-_user/notes').getByTestId('pinned-blocked')
    await expect(blocked).toContainText('Not enabled')
    await expect(blocked.getByTestId('pinned-reason')).toHaveText(reason)
    await expect(blocked.getByRole('button')).toHaveCount(0)
    await page.getByTestId('open-settings').click()
    await page.getByTestId('settings-tab-apps').click()
    const row = page.getByTestId('external-app-_user/notes')
    await expect(row.getByTestId('external-app-status')).toHaveText('Not enabled')
    await expect(row.getByRole('button', { name: /review/i })).toHaveCount(0)
  })
})

test.describe('versions (E-1)', () => {
  const snap = (id: string, at: number, reason: string, current = false) => ({ id, at, files: 4, bytes: 2048, reason, current })

  test('user-folder app: saved versions show, and "Restore previous version" reverts at once to the version right before the current one, with Undo', async ({ page }) => {
    await openMock(page)
    await page.evaluate(
      (v) => (window as any).__mock.appVersions.set('_user/notes', v),
      { kind: 'snapshots', snapshots: [snap('s3', 3_000_000, 'started', true), snap('s2', 2_000_000, 'started'), snap('s1', 1_000_000, 'imported')] },
    )
    await setApps(page, [app('notes', null, { name: 'Notes' })])
    await page.getByTestId('app-row-_user/notes').click()
    const pinned = page.getByTestId('pinned-app-_user/notes')
    await pinned.getByTestId('pinned-versions-toggle').click()
    const panel = pinned.getByTestId('versions-panel')
    await expect(panel.getByTestId('version-row')).toHaveCount(3)
    await expect(panel.getByTestId('version-row').first().getByTestId('version-current')).toHaveText('current')
    await expect(panel.getByTestId('version-row').nth(2)).toContainText('As imported')

    const restored = () => page.evaluate(() => (window as any).__mock.restoredVersions as { appId: string; id: string }[])
    // No question first (#1512): the host keeps the current files as a version, and the toast's Undo restores the one that was current
    await panel.getByTestId('versions-restore-previous').click()
    await expect(panel.getByTestId('versions-confirm')).toHaveCount(0)
    await expect.poll(restored).toEqual([{ appId: 'notes', id: 's2' }])
    // The restored version becomes the current one
    await expect(panel.getByTestId('version-row').nth(1).getByTestId('version-current')).toHaveText('current')
    await expect(page.getByTestId('toast')).toContainText('Restored Notes')
    await page.getByTestId('toast-action').click()
    await expect.poll(restored).toEqual([
      { appId: 'notes', id: 's2' },
      { appId: 'notes', id: 's3' },
    ])
    await expect(panel.getByTestId('version-row').first().getByTestId('version-current')).toHaveText('current')
    // An older version can also be restored, row by row
    await panel.getByTestId('version-row').nth(2).getByTestId('version-restore').click()
    await expect.poll(restored).toEqual([
      { appId: 'notes', id: 's2' },
      { appId: 'notes', id: 's3' },
      { appId: 'notes', id: 's1' },
    ])
  })

  test('project app: since git is the versioning, only the commits that touched that app show, read-only, with no restore button', async ({ page }) => {
    await openMock(page)
    await page.evaluate(() => ((window as any).__mock.nextPickedDirectory = '/tmp/alpha'))
    await page.getByTestId('add-project').click()
    const pid = await page.evaluate(() => (Object.values((window as any).__store.getState().projects) as { id: string }[])[0]!.id)
    await page.getByTestId('trust-ask-yes-alpha').click()
    await page.evaluate(
      ([p, v]) => (window as any).__mock.appVersions.set(`${p}/notes`, v),
      [
        pid,
        {
          kind: 'git',
          repo: true,
          commits: [{ sha: 'b'.repeat(40), shortSha: 'bbbbbbb', subject: 'Tweak the notes app', author: 'Ann', when: 2_000_000, parents: ['a'.repeat(40)] }],
        },
      ] as const,
    )
    await setApps(page, [app('notes', pid, { name: 'Notes' })])
    await page.getByTestId(`app-row-${pid}/notes`).click()
    const pinned = page.getByTestId(`pinned-app-${pid}/notes`)
    await pinned.getByTestId('pinned-versions-toggle').click()
    const history = pinned.getByTestId('versions-git')
    await expect(history).toContainText('git keeps its versions')
    await expect(history.getByTestId('version-commit')).toHaveCount(1)
    await expect(history.getByTestId('version-commit')).toContainText('Tweak the notes app')
    await expect(pinned.getByTestId('versions-restore-previous')).toHaveCount(0)
    await expect(pinned.getByTestId('version-restore')).toHaveCount(0)
  })

  // Pressing Undo or Dismiss removes the element under the pointer or the focus, which never says it left: the toast after it must still go by itself
  test.describe('a toast goes by itself after Undo or Dismiss took the previous one away', () => {
    async function restoredPrevious(page: Page) {
      await openMock(page)
      await page.evaluate(
        (v) => (window as any).__mock.appVersions.set('_user/notes', v),
        { kind: 'snapshots', snapshots: [snap('s2', 2_000_000, 'started', true), snap('s1', 1_000_000, 'started')] },
      )
      await setApps(page, [app('notes', null, { name: 'Notes' })])
      await page.getByTestId('app-row-_user/notes').click()
      const pinned = page.getByTestId('pinned-app-_user/notes')
      await pinned.getByTestId('pinned-versions-toggle').click()
      await pinned.getByTestId('versions-restore-previous').click()
      await expect(page.getByTestId('toast-action')).toHaveText('Undo')
    }

    test('Undo clicked', async ({ page }) => {
      await restoredPrevious(page)
      await page.getByTestId('toast-action').click()
      await page.mouse.move(5, 5)
      // The undo's own toast offers nothing, so a toast with no action is the next one
      await expect(page.getByTestId('toast')).toContainText('Restored Notes')
      await expect(page.getByTestId('toast-action')).toHaveCount(0)
      await expect(page.getByTestId('toast')).toHaveCount(0, { timeout: 6000 })
    })

    test('Undo pressed with the keyboard', async ({ page }) => {
      await restoredPrevious(page)
      await page.mouse.move(5, 5)
      await page.getByTestId('toast-action').focus()
      await page.keyboard.press('Enter')
      await expect(page.getByTestId('toast')).toContainText('Restored Notes')
      await expect(page.getByTestId('toast-action')).toHaveCount(0)
      await expect(page.getByTestId('toast')).toHaveCount(0, { timeout: 6000 })
    })

    test('Dismiss clicked, then a toast that only says something', async ({ page }) => {
      await restoredPrevious(page)
      await page.getByTestId('toast-dismiss').click()
      await expect(page.getByTestId('toast')).toHaveCount(0)
      await page.mouse.move(5, 5)
      await page.evaluate(() => (window as any).__store.getState().setToast('Something else happened'))
      await expect(page.getByTestId('toast')).toContainText('Something else happened')
      await expect(page.getByTestId('toast')).toHaveCount(0, { timeout: 6000 })
    })

    test('while the pointer rests on a toast with an Undo, it stays past its time', async ({ page }) => {
      // The 8 s are the page's clock, run forward here: waiting them out took 20 s on a CI runner, which is the test's own limit
      await page.clock.install()
      await restoredPrevious(page)
      await page.getByTestId('toast').hover()
      await page.clock.runFor(9000)
      await expect(page.getByTestId('toast-action')).toBeVisible()
      await page.mouse.move(5, 5)
      await page.clock.runFor(9000)
      await expect(page.getByTestId('toast')).toHaveCount(0)
    })
  })
})
