import { expect, test, type Page } from '@playwright/test'
import { openMock } from './fixtures/mock-page.js'

/**
 * The answers an app's capabilities remembered (M4 D-4) — real UI on a mock platform. No card asks any more (owner 12-06
 * Q4): a remembered deny refuses until the person forgets it here, which `apps/external/capabilities.test.ts` checks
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
  status: 'invalid' | 'untrusted' | 'stopped' | 'starting' | 'running' | 'crashed' | 'failed'
  error: string | null
  warnings: string[]
}

const app = (appId: string, projectId: string | null, name: string): AppInfo => ({
  appId,
  projectId,
  dir: `/tmp/${projectId ?? 'user'}/.centralu/apps/${appId}`,
  name,
  version: '0.1.0',
  description: null,
  home: 'home',
  trusted: true,
  status: 'running',
  error: null,
  warnings: [],
})

const trustCalls = (page: Page) => page.evaluate(() => (window as any).__mock.trustCalls as { projectId: string; trusted: boolean }[])

async function trustedProject(page: Page, path: string): Promise<string> {
  await page.evaluate((p) => ((window as any).__mock.nextPickedDirectory = p), path)
  await page.getByTestId('add-project').click()
  const name = path.split('/').pop()!
  await expect(page.getByTestId(`project-${name}`)).toBeVisible()
  const pid = await page.evaluate(
    (p) => (Object.values((window as any).__store.getState().projects) as { id: string; path: string }[]).find((x) => x.path === p)!.id,
    path,
  )
  await page.getByTestId(`trust-ask-yes-${name}`).click()
  await expect.poll(() => trustCalls(page)).toContainEqual({ projectId: pid, trusted: true })
  return pid
}

test.beforeEach(async ({ page }) => {
  await openMock(page)
})

test('a remembered answer shows on the Permissions tab of the record panel, and forgetting it drops it from the list', async ({ page }) => {
  const pid = await trustedProject(page, '/tmp/alpha')
  await page.evaluate(
    ({ l, key }) => {
      const w = window as any
      w.__mock.appPermissions.set(key, [
        { capability: 'agent:claude', text: 'run an agent (Claude Code) in a new session', decision: 'allow', decidedAt: 2, current: true },
        { capability: 'host:git.status', text: "read this project's git branch and changed files", decision: 'allow', decidedAt: 1, current: false },
      ])
      w.__mock.setExternalApps(l)
    },
    { l: [app('slider', pid, 'Slider')], key: `${pid}/slider` },
  )
  await page.getByTestId(`app-row-${pid}/slider`).click()
  const pinned = page.getByTestId(`pinned-app-${pid}/slider`)
  await pinned.getByTestId('pinned-runs-toggle').click()
  const rows = pinned.getByTestId('runs-permissions').getByTestId('permission-row')
  await expect(rows).toHaveCount(2)
  await expect(rows.nth(0).getByTestId('permission-decision')).toHaveText('denied')
  // A remembered allow decides nothing now (owner 12-06 Q4); a deny refuses until forgotten
  await expect(rows.nth(1).getByTestId('permission-decision')).toHaveText('outdated')

  await rows.nth(0).getByTestId('permission-forget').click()
  await expect
    .poll(() => page.evaluate(() => (window as any).__mock.forgottenPermissions))
    .toEqual([{ appId: 'slider', projectId: pid, capability: 'agent:claude' }])
  await expect(rows).toHaveCount(1)
})
